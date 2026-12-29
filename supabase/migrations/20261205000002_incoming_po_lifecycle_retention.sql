-- ============================================================================
-- Phase M2 - Incoming Customer Production Order: backend lifecycle implementation
-- ============================================================================
-- Module : Incoming Production Order (customer PO PDF lifecycle)
-- Phase  : M2 - actual backend lifecycle behaviour (SQL layer)
--
-- Purpose:
--   * replace_incoming_production_order_document: retain the previously
--     registered document as superseded and register the replacement as the
--     single active document (retention). No document or Storage deletion.
--   * create_incoming_production_order_revision: capture the immutable baseline
--     snapshot from the immediately previous confirmed revision.
--
-- Out of scope for M2 (later phases): server-side delete orchestration in the
--   trusted server function layer, generated types regeneration (M8).
--
-- Safety: local migration file only. NOT executed. No BEGIN/COMMIT.

-- ----------------------------------------------------------------------------
-- 7.1 Replace the PDF registered against a DRAFT order, retaining the previous
--     document as superseded and registering the replacement as the active one.
--     Ordinary replacement deletes nothing.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.replace_incoming_production_order_document(
  p_order_id     UUID,
  p_storage_path TEXT,
  p_file_name    TEXT,
  p_sha256       TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role       TEXT := public.get_current_user_role();
  v_order      public.incoming_production_orders%ROWTYPE;
  v_target_id  UUID;
  v_doc_id     UUID;
  v_parts      TEXT[];
  v_sha        TEXT := lower(btrim(COALESCE(p_sha256, '')));
  v_object_id  UUID;
  v_meta       JSONB;
  v_size       BIGINT;
  v_mime       TEXT;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only manager or user can replace incoming production order documents';
  END IF;

  SELECT * INTO v_order
  FROM public.incoming_production_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Incoming production order % not found', p_order_id;
  END IF;

  IF NOT public.user_can_access_incoming_po_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this order';
  END IF;

  IF v_order.status <> 'draft' THEN
    RAISE EXCEPTION 'Only a draft order PDF can be replaced; create a revision of this % order first', v_order.status;
  END IF;

  v_target_id := v_order.id;

  v_parts := string_to_array(COALESCE(p_storage_path, ''), '/');
  IF array_length(v_parts, 1) <> 3
     OR v_parts[1] <> v_order.branch_id::TEXT
     OR v_parts[2] <> v_order.id::TEXT
     OR lower(v_parts[3]) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$' THEN
    RAISE EXCEPTION 'Storage path must be {branch_id}/{order_id}/{uuid}.pdf';
  END IF;

  IF v_sha !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A valid sha256 is required';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.incoming_production_order_documents d
    WHERE d.order_id = v_order.id
  ) THEN
    RAISE EXCEPTION 'This order already has a registered PDF; create a revision to replace it';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.incoming_production_order_documents d
    WHERE d.storage_bucket = 'incoming-production-orders'
      AND d.storage_path = p_storage_path
  ) THEN
    RAISE EXCEPTION 'DOCUMENT_ALREADY_REGISTERED:%', p_storage_path USING ERRCODE = 'unique_violation';
  END IF;

  SELECT o.id, o.metadata INTO v_object_id, v_meta
    FROM storage.objects o
   WHERE o.bucket_id = 'incoming-production-orders'
     AND o.name = p_storage_path;

  IF v_object_id IS NULL THEN
    RAISE EXCEPTION 'Uploaded document not found in storage: %', p_storage_path;
  END IF;

  v_meta := COALESCE(v_meta, '{}'::JSONB);
  v_size := COALESCE(public.safe_bigint(v_meta->>'size'), 0);
  v_mime := lower(NULLIF(btrim(COALESCE(v_meta->>'mimetype', '')), ''));

  IF v_mime IS NULL THEN
    RAISE EXCEPTION 'Storage metadata is missing the MIME type; cannot verify the upload';
  END IF;

  IF v_mime <> 'application/pdf' THEN
    RAISE EXCEPTION 'Only application/pdf documents are accepted (declared: %)', v_mime;
  END IF;

  IF v_size <= 0 OR v_size > 26214400 THEN
    RAISE EXCEPTION 'Document size must be between 1 byte and 25 MB';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.incoming_production_order_documents d
    WHERE d.branch_id = v_order.branch_id
      AND d.sha256 = v_sha
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_DOCUMENT:%', p_order_id USING ERRCODE = 'unique_violation';
  END IF;

  -- Phase M2: register the replacement as the single active document and retain
  -- the previously registered document as superseded. Ordinary replacement deletes
  -- nothing.
  INSERT INTO public.incoming_production_order_documents (
    order_id, branch_id, storage_bucket, storage_path, file_name,
    mime_type, size_bytes, sha256, is_primary, status,
    superseded_at, superseded_by_document_id, uploaded_by
  ) VALUES (
    v_order.id, v_order.branch_id, 'incoming-production-orders', p_storage_path,
    COALESCE(NULLIF(btrim(p_file_name), ''), 'document.pdf'),
    v_mime, v_size, v_sha, true, 'active', NULL, NULL, auth.uid()
  )
  RETURNING id INTO v_doc_id;

  UPDATE public.incoming_production_order_documents
     SET is_primary = false,
         status = 'superseded',
         superseded_at = now(),
         superseded_by_document_id = v_doc_id
   WHERE order_id = v_order.id
     AND id <> v_doc_id;

  PERFORM public.record_incoming_po_audit(
    v_target_id,
    'incoming_po_document_replaced',
    'document',
    v_doc_id,
    NULL,
    jsonb_build_object(
      'storage_path', p_storage_path,
      'file_name', p_file_name,
      'sha256', p_sha256,
      'replaced_order_id', v_order.id
    ),
    NULL,
    jsonb_build_object('replacement', true, 'source_order_id', v_order.id)
  );

  RETURN v_doc_id;
END;
$$;


-- ----------------------------------------------------------------------------
-- 7.2 Create revision: capture immutable baseline snapshot from the source
--     revision (the immediately previous confirmed revision).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_incoming_production_order_revision(p_order_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role        TEXT := public.get_current_user_role();
  v_source      public.incoming_production_orders%ROWTYPE;
  v_root_id     UUID;
  v_next_no     INTEGER;
  v_new_id      UUID;
  v_item        public.incoming_production_order_items%ROWTYPE;
  v_line        INTEGER := 0;
  v_base_doc_id UUID;
  v_base_storage_path TEXT;
  v_base_file_name TEXT;
  v_base_size_bytes BIGINT;
  v_base_sha256 TEXT;
  v_base_verified_sha256 TEXT;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only manager or user can revise incoming production orders';
  END IF;

  SELECT * INTO v_source
  FROM public.incoming_production_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Incoming production order % not found', p_order_id;
  END IF;

  IF NOT public.user_can_access_incoming_po_branch(v_source.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this order';
  END IF;

  IF v_source.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Only a confirmed order can be revised (current: %)', v_source.status;
  END IF;

  v_root_id := COALESCE(v_source.revision_of, v_source.id);

  IF EXISTS (
    SELECT 1
    FROM public.incoming_production_orders o
    WHERE COALESCE(o.revision_of, o.id) = v_root_id
      AND o.status = 'draft'
  ) THEN
    RAISE EXCEPTION 'A draft revision already exists for this order; finish or reject it first';
  END IF;

  SELECT COALESCE(MAX(o.revision_no), 1) + 1 INTO v_next_no
  FROM public.incoming_production_orders o
  WHERE COALESCE(o.revision_of, o.id) = v_root_id;

  INSERT INTO public.incoming_production_orders (
    branch_id, customer_id, customer_name_raw, po_number, po_date,
    required_delivery_date, status, extraction_status, extraction_source,
    extraction_payload, currency, notes,
    revision_of, revision_no, created_by, uploaded_by, uploaded_at,
    last_edited_by, last_edited_at
  ) VALUES (
    v_source.branch_id, v_source.customer_id, v_source.customer_name_raw,
    v_source.po_number, v_source.po_date, v_source.required_delivery_date,
    'draft', 'manual', 'manual',
    jsonb_build_object(
      'parser', 'revision-copy',
      'created_at', now(),
      'source_order_id', v_source.id,
      'revision_no', v_next_no
    ),
    v_source.currency, v_source.notes,
    v_root_id, v_next_no, auth.uid(), auth.uid(), now(),
    auth.uid(), now()
  )
  RETURNING id INTO v_new_id;

  -- Phase M2: capture the immutable baseline snapshot from the immediately
  -- previous confirmed revision before any later phase writes revision behaviour.
  SELECT d.id, d.storage_path, d.file_name, d.size_bytes, d.sha256, d.verified_sha256
    INTO v_base_doc_id, v_base_storage_path, v_base_file_name, v_base_size_bytes, v_base_sha256, v_base_verified_sha256
  FROM public.incoming_production_order_documents d
  WHERE d.order_id = v_source.id
  ORDER BY d.is_primary DESC, d.created_at DESC
  LIMIT 1;

  UPDATE public.incoming_production_orders
     SET revision_source_id = v_source.id,
         baseline_revision_no = v_source.revision_no,
         baseline_document_id = v_base_doc_id,
         baseline_storage_path = v_base_storage_path,
         baseline_file_name = v_base_file_name,
         baseline_size_bytes = v_base_size_bytes,
         baseline_sha256 = v_base_sha256,
         baseline_verified_sha256 = v_base_verified_sha256,
         baseline_captured_at = v_source.confirmed_at
   WHERE id = v_new_id;

  FOR v_item IN
    SELECT * FROM public.incoming_production_order_items
    WHERE order_id = v_source.id
    ORDER BY line_no
  LOOP
    v_line := v_line + 1;

    INSERT INTO public.incoming_production_order_items (
      order_id, branch_id, line_no,
      raw_code, raw_description, raw_quantity, raw_unit, raw_rate, raw_payload,
      product_id, sub_product_id, match_status, match_confidence,
      quantity, unit, unit_price, notes
    ) VALUES (
      v_new_id, v_source.branch_id, v_line,
      v_item.raw_code, v_item.raw_description, v_item.raw_quantity,
      v_item.raw_unit, v_item.raw_rate, v_item.raw_payload,
      v_item.product_id, v_item.sub_product_id, v_item.match_status,
      v_item.match_confidence, v_item.quantity, v_item.unit,
      v_item.unit_price, v_item.notes
    );
  END LOOP;

  PERFORM public.record_incoming_po_audit(
    v_new_id,
    'incoming_po_revision_created',
    'order',
    v_new_id,
    jsonb_build_object('source_order_id', v_source.id, 'revision_no', v_source.revision_no),
    jsonb_build_object(
      'revision_of', v_root_id,
      'revision_no', v_next_no,
      'copied_items', v_line
    ),
    NULL,
    jsonb_build_object('original_preserved', true, 'document_copied', false)
  );

  PERFORM public.record_incoming_po_audit(
    v_root_id,
    'incoming_po_revision_opened',
    'order',
    v_new_id,
    NULL,
    jsonb_build_object('revision_id', v_new_id, 'revision_no', v_next_no),
    NULL,
    jsonb_build_object('created_from', v_source.id)
  );

  PERFORM public.log_incoming_po_activity(
    v_source.branch_id,
    'incoming_po_revision_created',
    'New draft revision created for an incoming customer production order',
    jsonb_build_object(
      'order_id', v_new_id,
      'root_order_id', v_root_id,
      'revision_no', v_next_no
    )
  );

  RETURN v_new_id;
END;
$$;

