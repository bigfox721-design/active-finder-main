-- Apply after 20261229000001. Historical unlinked orders cannot safely be matched by material.
BEGIN;

ALTER TABLE public.purchase_order_items
  ADD COLUMN received_qty integer NOT NULL DEFAULT 0 CHECK (received_qty BETWEEN 0 AND quantity),
  ADD COLUMN purchase_request_id uuid REFERENCES public.purchase_requests(id) ON DELETE RESTRICT;
UPDATE public.purchase_order_items i SET received_qty=i.quantity
FROM public.purchase_orders p WHERE p.id=i.purchase_order_id AND p.raw_material_id IS NULL
AND (p.stock_posted_at IS NOT NULL OR p.status='fully_received');

ALTER TABLE public.purchase_requests ADD COLUMN committed_qty bigint NOT NULL DEFAULT 0;
UPDATE public.purchase_requests r SET committed_qty=(
  SELECT coalesce(sum(greatest(p.quantity-p.received_qty,0)),0)
  FROM public.purchase_orders p WHERE p.purchase_request_id=r.id
    AND p.status NOT IN ('cancelled','fully_received')
);

-- One source request per order. On item-based orders only the matching line's
-- ordered/received quantities are mirrored on the header for legacy PR sums.
CREATE FUNCTION public.purchase_sync_commitments() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.purchase_requests%ROWTYPE;
  outstanding bigint;
  delivered integer;
BEGIN
  IF NEW.purchase_request_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO STRICT r FROM public.purchase_requests WHERE id=NEW.purchase_request_id FOR UPDATE;
  IF r.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'Request branch mismatch'; END IF;
  SELECT coalesce(sum(greatest(quantity-received_qty,0)),0) INTO outstanding
    FROM public.purchase_orders WHERE purchase_request_id=r.id AND status NOT IN ('cancelled','fully_received');
  delivered := coalesce(r.received_qty,0);
  IF NEW.raw_material_id IS NULL AND TG_OP='UPDATE' THEN
    delivered := delivered + NEW.received_qty - coalesce(OLD.received_qty,0);
  END IF;
  IF NEW.status <> 'cancelled' AND (r.status='cancelled' OR outstanding+delivered>r.quantity) THEN
    RAISE EXCEPTION 'Purchase request balance changed. Refresh the request before continuing.';
  END IF;
  UPDATE public.purchase_requests SET committed_qty=outstanding, received_qty=delivered,
    status=CASE WHEN r.status='cancelled' THEN r.status WHEN delivered>=r.quantity THEN 'received'
      WHEN outstanding>0 OR delivered>0 THEN 'purchased'
      WHEN r.approved_at IS NOT NULL THEN 'approved' ELSE 'pending' END,
    purchased_at=CASE WHEN outstanding+delivered>0 THEN coalesce(r.purchased_at,now()) END,
    received_at=CASE WHEN delivered>=r.quantity THEN coalesce(r.received_at,now()) END,
    updated_at=now()
  WHERE id=r.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.purchase_sync_commitments() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER purchase_sync_commitments AFTER INSERT OR UPDATE OF purchase_request_id,quantity,received_qty,status
ON public.purchase_orders FOR EACH ROW EXECUTE FUNCTION public.purchase_sync_commitments();

-- Direct standalone receipts must not consume quantities reserved by open orders.
CREATE FUNCTION public.purchase_guard_request_balance() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.received_qty>OLD.received_qty AND NEW.received_qty+NEW.committed_qty>NEW.quantity THEN
    RAISE EXCEPTION 'Receipt exceeds the uncommitted request balance';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_guard_request_balance BEFORE UPDATE OF received_qty ON public.purchase_requests
FOR EACH ROW EXECUTE FUNCTION public.purchase_guard_request_balance();

CREATE FUNCTION public.create_requested_purchase_order(
  p_supplier_id uuid, p_items jsonb, p_branch_id uuid, p_request_id uuid DEFAULT NULL,
  p_expected_delivery_date date DEFAULT NULL, p_po_number text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.purchase_requests%ROWTYPE;
  line public.purchase_order_items%ROWTYPE;
  result jsonb;
  po uuid;
BEGIN
  IF NOT public.purchase_user_can_access_branch(p_branch_id)
      OR coalesce(public.get_current_user_role(),'') NOT IN ('purchase','manager') THEN
    RAISE EXCEPTION 'Select an authorized purchase branch';
  END IF;
  IF p_request_id IS NOT NULL THEN
    SELECT * INTO r FROM public.purchase_requests WHERE id=p_request_id AND branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND OR r.status NOT IN ('pending','approved','purchased') THEN
      RAISE EXCEPTION 'Select an open request in this branch';
    END IF;
  END IF;
  result:=public.create_purchase_order_with_items(p_supplier_id,p_items,p_expected_delivery_date,NULL,p_po_number);
  po:=(result->>'po_id')::uuid;
  IF NOT EXISTS (SELECT FROM public.purchase_orders WHERE id=po AND branch_id=p_branch_id) THEN
    RAISE EXCEPTION 'Active branch changed during order creation';
  END IF;
  IF p_request_id IS NOT NULL THEN
    SELECT * INTO line FROM public.purchase_order_items WHERE purchase_order_id=po AND raw_material_id=r.raw_material_id;
    IF NOT FOUND OR line.quantity>r.quantity-coalesce(r.received_qty,0)-r.committed_qty THEN
      RAISE EXCEPTION 'Requested material is missing or exceeds the remaining request quantity';
    END IF;
    IF nullif(btrim(r.unit),'') IS NOT NULL AND lower(btrim(r.unit))<>lower(btrim(line.unit)) THEN
      RAISE EXCEPTION 'The request unit differs from the current material unit. Review the request before ordering.';
    END IF;
    UPDATE public.purchase_order_items SET purchase_request_id=r.id WHERE id=line.id;
    UPDATE public.purchase_orders SET purchase_request_id=r.id,quantity=line.quantity,unit=line.unit WHERE id=po;
  END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.create_requested_purchase_order(uuid,jsonb,uuid,uuid,date,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.create_requested_purchase_order(uuid,jsonb,uuid,uuid,date,text) TO authenticated;

-- A distinct running quantity identifies each posting. The UI supplies the
-- observed starting quantity so retries and concurrent stale forms fail closed.
ALTER TABLE public.inventory_logs ADD COLUMN purchase_line_received integer;
UPDATE public.inventory_logs l SET purchase_line_received=i.quantity FROM public.purchase_order_items i
WHERE l.purchase_order_item_id=i.id AND l.change_type='PURCHASE_RECEIPT';
DROP INDEX public.uq_inventory_logs_purchase_order_item;
CREATE UNIQUE INDEX uq_purchase_item_progress ON public.inventory_logs(purchase_order_item_id,purchase_line_received)
  WHERE purchase_order_item_id IS NOT NULL AND change_type='PURCHASE_RECEIPT';

-- Keep the supplier document and original number for audit after explicit voiding.
ALTER TABLE public.purchase_bills ADD COLUMN voided_at timestamptz, ADD COLUMN voided_by uuid REFERENCES auth.users(id);
DROP INDEX public.idx_purchase_bills_supplier_invoice;
CREATE UNIQUE INDEX idx_purchase_bills_supplier_invoice ON public.purchase_bills(supplier_id,supplier_invoice_number)
  WHERE voided_at IS NULL;

CREATE FUNCTION public.void_cancelled_purchase_bill(p_po_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  po public.purchase_orders%ROWTYPE;
  bill uuid;
BEGIN
  PERFORM public.assert_not_maintenance();
  SELECT * INTO STRICT po FROM public.purchase_orders WHERE id=p_po_id FOR UPDATE;
  IF coalesce(public.get_current_user_role(),'') NOT IN ('manager','purchase')
      OR NOT public.purchase_user_can_access_branch(po.branch_id)
      OR po.raw_material_id IS NOT NULL OR po.status<>'cancelled' OR po.stock_posted_at IS NOT NULL
      OR EXISTS(SELECT FROM public.purchase_order_items WHERE purchase_order_id=po.id AND received_qty>0) THEN
    RAISE EXCEPTION 'Only a cancelled order without receipts can have its draft bill voided';
  END IF;
  UPDATE public.purchase_bills SET voided_at=now(),voided_by=auth.uid()
    WHERE purchase_order_id=po.id AND branch_id=po.branch_id AND raw_material_id IS NULL
      AND status='draft' AND voided_at IS NULL AND nullif(btrim(payment_reference),'') IS NULL
    RETURNING id INTO bill;
  IF NOT FOUND THEN RAISE EXCEPTION 'No eligible draft bill'; END IF;
  INSERT INTO public.activity_logs(branch_id,user_id,action,description,metadata)
  VALUES(po.branch_id,auth.uid(),'PURCHASE_BILL_VOIDED','Voided draft bill for cancelled PO '||po.po_number,
    jsonb_build_object('po_id',po.id,'bill_id',bill));
END;
$$;
REVOKE ALL ON FUNCTION public.void_cancelled_purchase_bill(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.void_cancelled_purchase_bill(uuid) TO authenticated;

-- Do not let the single-material status command move item-based orders into its workflow.
CREATE FUNCTION public.guard_item_order_status() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF NEW.raw_material_id IS NULL AND (NEW.status NOT IN ('draft','partially_received','fully_received','cancelled')
    OR (NEW.status='cancelled' AND OLD.status IN ('partially_received','fully_received'))) THEN
    RAISE EXCEPTION 'Use item receipts for this order. Received stock cannot be cancelled.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_item_order_status BEFORE UPDATE OF status ON public.purchase_orders
FOR EACH ROW EXECUTE FUNCTION public.guard_item_order_status();

-- Retain document checks and ignore explicitly voided invoices when checking duplicates.
CREATE OR REPLACE FUNCTION public.record_multi_item_purchase_order_bill(
  p_po_id UUID,
  p_supplier_bill_number TEXT,
  p_bill_date DATE,
  p_bill_amount NUMERIC,
  p_document_path TEXT,
  p_remarks TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_po RECORD;
  v_bill_id UUID;
  v_bill_number TEXT;
  v_supplier_bill_number TEXT;
  v_document_path TEXT;
  v_remarks TEXT;
  v_item_count INTEGER;
  v_total_quantity BIGINT;
  v_user_name TEXT;
BEGIN
  v_role := public.get_current_user_role();
  IF v_role IS NULL OR v_role NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can record supplier bills for purchase orders';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found (id: %)', p_po_id;
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_po.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_po.raw_material_id IS NOT NULL THEN
    RAISE EXCEPTION 'This purchase order uses the legacy single-material bill workflow';
  END IF;

  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Supplier bills cannot be recorded for a cancelled purchase order';
  END IF;

  IF v_po.stock_posted_at IS NOT NULL OR v_po.status = 'fully_received' THEN
    RAISE EXCEPTION 'Stock has already been updated for this purchase order';
  END IF;

  SELECT COUNT(*), COALESCE(SUM(quantity), 0)
  INTO v_item_count, v_total_quantity
  FROM public.purchase_order_items
  WHERE purchase_order_id = p_po_id;

  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'Purchase order has no material rows';
  END IF;

  v_supplier_bill_number := btrim(COALESCE(p_supplier_bill_number, ''));
  IF v_supplier_bill_number = '' THEN
    RAISE EXCEPTION 'Supplier bill number is required';
  END IF;
  IF length(v_supplier_bill_number) > 120 THEN
    RAISE EXCEPTION 'Supplier bill number must be 120 characters or less';
  END IF;

  IF p_bill_date IS NULL THEN
    RAISE EXCEPTION 'Bill date is required';
  END IF;

  IF p_bill_amount IS NULL OR p_bill_amount <= 0 THEN
    RAISE EXCEPTION 'Bill amount must be greater than 0';
  END IF;
  IF p_bill_amount > 999999999999.99 THEN
    RAISE EXCEPTION 'Bill amount is too large';
  END IF;

  v_document_path := btrim(COALESCE(p_document_path, ''));
  IF v_document_path = '' THEN
    RAISE EXCEPTION 'Bill document is required';
  END IF;
  IF position('..' IN v_document_path) > 0
     OR position('\' IN v_document_path) > 0
     OR left(v_document_path, 1) = '/' THEN
    RAISE EXCEPTION 'Bill document path is invalid';
  END IF;
  IF v_document_path NOT LIKE (v_po.branch_id::TEXT || '/' || v_po.id::TEXT || '/%') THEN
    RAISE EXCEPTION 'Bill document must be stored inside this purchase order folder';
  END IF;
  IF lower(v_document_path) !~ '\.(pdf|jpg|jpeg|png|webp)$' THEN
    RAISE EXCEPTION 'Bill document must be a PDF or image file (PDF, JPG, JPEG, PNG, WEBP)';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_po.supplier_id::text || lower(v_supplier_bill_number)));
  IF EXISTS (
    SELECT 1
    FROM public.purchase_bills b
    WHERE b.supplier_id = v_po.supplier_id AND b.voided_at IS NULL
      AND lower(btrim(b.supplier_invoice_number)) = lower(v_supplier_bill_number)
  ) THEN
    RAISE EXCEPTION 'A supplier bill with number % already exists for this supplier', v_supplier_bill_number;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.purchase_bills b
    WHERE b.purchase_order_id = p_po_id
      AND b.raw_material_id IS NULL
  ) THEN
    RAISE EXCEPTION 'A supplier bill is already recorded for this purchase order';
  END IF;

  v_remarks := NULLIF(btrim(COALESCE(p_remarks, '')), '');
  PERFORM pg_advisory_xact_lock(hashtext('purchase_bills_bill_number'));
  v_bill_number := public.generate_bill_number();

  INSERT INTO public.purchase_bills (
    bill_number,
    branch_id,
    purchase_order_id,
    supplier_id,
    raw_material_id,
    supplier_invoice_number,
    supplier_invoice_date,
    invoice_amount,
    tax_percent,
    total_amount,
    invoice_document_url,
    notes,
    status,
    created_by,
    invoiced_qty
  ) VALUES (
    v_bill_number,
    v_po.branch_id,
    v_po.id,
    v_po.supplier_id,
    NULL,
    v_supplier_bill_number,
    p_bill_date,
    p_bill_amount,
    0,
    p_bill_amount,
    v_document_path,
    v_remarks,
    'draft',
    auth.uid(),
    CASE WHEN v_item_count = 1 THEN v_total_quantity::integer END
  )
  RETURNING id INTO v_bill_id;

  UPDATE public.purchase_orders
  SET total_amount = p_bill_amount,
      updated_at = NOW()
  WHERE id = v_po.id;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id,
    action,
    description,
    user_id,
    user_name,
    metadata
  ) VALUES (
    v_po.branch_id,
    'PURCHASE_BILL_RECORDED',
    'Supplier bill ' || v_supplier_bill_number || ' recorded for PO ' || v_po.po_number,
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'bill_id', v_bill_id,
      'bill_number', v_bill_number,
      'supplier_bill_number', v_supplier_bill_number,
      'bill_date', p_bill_date,
      'bill_amount', p_bill_amount,
      'document_path', v_document_path
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'bill_id', v_bill_id,
    'bill_number', v_bill_number,
    'po_id', v_po.id,
    'supplier_bill_number', v_supplier_bill_number,
    'bill_date', p_bill_date,
    'bill_amount', p_bill_amount,
    'document_path', v_document_path,
    'message', 'Supplier bill recorded. Stock has not been updated.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_multi_item_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_multi_item_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

-- Retire the old unconditional "post everything" command.
DROP FUNCTION public.update_multi_item_purchase_order_stock(uuid);
CREATE OR REPLACE FUNCTION public.update_multi_item_purchase_order_stock(
  p_po_id UUID, p_lines JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_input JSONB;
  v_qty integer;
  v_complete boolean;
  v_role TEXT;
  v_po RECORD;
  v_bill RECORD;
  v_item RECORD;
  v_item_count INTEGER;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_ledger_id UUID;
  v_results JSONB := '[]'::JSONB;
  v_user_name TEXT;
BEGIN
  v_role := public.get_current_user_role();
  IF v_role IS NULL OR v_role NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can update purchase stock';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found (id: %)', p_po_id;
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_po.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_po.raw_material_id IS NOT NULL THEN
    RAISE EXCEPTION 'This purchase order uses the legacy single-material stock workflow';
  END IF;

  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled purchase orders cannot update stock';
  END IF;

  -- Idempotency: an already-posted order never increases stock again.
  IF v_po.stock_posted_at IS NOT NULL OR v_po.status = 'fully_received' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_posted', true,
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'message', 'Stock was already updated for this purchase order'
    );
  END IF;

  IF v_po.status NOT IN ('draft','partially_received') THEN
    RAISE EXCEPTION 'Purchase order cannot update stock in status %', v_po.status;
  END IF;

  SELECT COUNT(*) INTO v_item_count
  FROM public.purchase_order_items
  WHERE purchase_order_id = p_po_id;

  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'Purchase order has no material rows';
  END IF;

  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND v_item_count THEN
    RAISE EXCEPTION 'Enter one or more received quantities';
  END IF;
  IF (SELECT count(DISTINCT x->>'item_id') FROM jsonb_array_elements(p_lines) x) <> jsonb_array_length(p_lines)
    OR EXISTS (SELECT FROM jsonb_array_elements(p_lines) x WHERE NOT EXISTS (
      SELECT FROM public.purchase_order_items i WHERE i.purchase_order_id=p_po_id AND i.id::text=x->>'item_id'
    )) THEN RAISE EXCEPTION 'Unknown or repeated receipt item'; END IF;
  SELECT * INTO v_bill
  FROM public.purchase_bills
  WHERE purchase_order_id = p_po_id
    AND raw_material_id IS NULL AND voided_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload the supplier bill before updating stock';
  END IF;

  IF v_bill.branch_id IS DISTINCT FROM v_po.branch_id
     OR v_bill.supplier_id IS DISTINCT FROM v_po.supplier_id THEN
    RAISE EXCEPTION 'Supplier bill does not match this purchase order';
  END IF;

  IF btrim(COALESCE(v_bill.supplier_invoice_number, '')) = ''
     OR v_bill.supplier_invoice_date IS NULL
     OR COALESCE(v_bill.invoice_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Supplier bill is missing required bill details';
  END IF;

  IF btrim(COALESCE(v_bill.invoice_document_url, '')) = '' THEN
    RAISE EXCEPTION 'Supplier bill document is required before updating stock';
  END IF;

  -- Lock all rows in deterministic material order and update each raw material
  -- exactly once.
  FOR v_item IN
    SELECT
      i.id, i.received_qty,
      i.raw_material_id,
      i.quantity,
      COALESCE(NULLIF(btrim(i.unit), ''), NULLIF(btrim(rm.unit), ''), 'pcs') AS unit,
      rm.name AS material_name
    FROM public.purchase_order_items i
    JOIN public.raw_materials rm ON rm.id = i.raw_material_id
    WHERE i.purchase_order_id = p_po_id
    ORDER BY i.raw_material_id
    FOR UPDATE OF i

  LOOP
    SELECT x INTO v_input FROM jsonb_array_elements(p_lines) x WHERE x->>'item_id'=v_item.id::text;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF (v_input->>'expected_received')::integer IS DISTINCT FROM v_item.received_qty THEN
      RAISE EXCEPTION 'Received quantity changed. Refresh and check the receipt history before retrying.';
    END IF;
    v_qty := (v_input->>'quantity')::integer;
    IF v_qty IS NULL OR v_qty<=0 OR v_qty>v_item.quantity-v_item.received_qty THEN
      RAISE EXCEPTION 'Invalid receipt quantity for %',v_item.material_name;
    END IF;
    INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
    VALUES (v_item.raw_material_id, v_po.branch_id, v_qty)
    ON CONFLICT (raw_material_id, branch_id)
    DO UPDATE SET
      quantity = public.raw_material_stock.quantity + EXCLUDED.quantity,
      updated_at = NOW()
    RETURNING quantity INTO v_stock_after;

    v_stock_before := v_stock_after - v_qty;

    -- Keep legacy raw_inventory in sync.
    INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
    VALUES (v_po.branch_id, v_item.raw_material_id, v_qty)
    ON CONFLICT (branch_id, raw_material_id)
    DO UPDATE SET
      quantity = public.raw_inventory.quantity + EXCLUDED.quantity,
      updated_at = NOW();

    INSERT INTO public.inventory_logs (
      raw_material_id,
      branch_id,
      change_type,
      quantity_change,
      previous_stock,
      new_stock,
      reference_id,
      reference_type,
      notes,
      created_by,
      purchase_order_id,
      purchase_bill_id,
      purchase_order_item_id, purchase_line_received
    ) VALUES (
      v_item.raw_material_id,
      v_po.branch_id,
      'PURCHASE_RECEIPT',
      v_qty,
      v_stock_before::INTEGER,
      v_stock_after::INTEGER,
      v_po.id::TEXT,
      'PURCHASE_ORDER',
      'PO ' || v_po.po_number
        || ' | Bill ' || v_bill.supplier_invoice_number
        || ' | ' || v_item.material_name,
      auth.uid(),
      v_po.id,
      v_bill.id,
      v_item.id, v_item.received_qty + v_qty
    )
    RETURNING id INTO v_ledger_id;


    UPDATE public.purchase_order_items SET received_qty=received_qty+v_qty,
      stock_posted_at=CASE WHEN received_qty+v_qty=quantity THEN now() END,
      stock_posted_by=CASE WHEN received_qty+v_qty=quantity THEN auth.uid() END
    WHERE id=v_item.id;

    v_results := v_results || jsonb_build_array(
      jsonb_build_object(
        'item_id', v_item.id,
        'raw_material_id', v_item.raw_material_id,
        'raw_material_name', v_item.material_name,
        'quantity', v_qty,
        'unit', v_item.unit,
        'stock_before', v_stock_before,
        'stock_after', v_stock_after,
        'ledger_id', v_ledger_id
      )
    );
  END LOOP;


  SELECT bool_and(received_qty=quantity) INTO v_complete FROM public.purchase_order_items WHERE purchase_order_id=p_po_id;
  v_item_count:=jsonb_array_length(v_results);
  IF v_item_count<>jsonb_array_length(p_lines) THEN RAISE EXCEPTION 'Receipt did not match the selected items'; END IF;
  UPDATE public.purchase_orders SET
    status=CASE WHEN v_complete THEN 'fully_received' ELSE 'partially_received' END,
    received_qty=coalesce((SELECT received_qty FROM public.purchase_order_items
      WHERE purchase_order_id=p_po_id AND purchase_request_id=v_po.purchase_request_id),0),
    stock_posted_at=CASE WHEN v_complete THEN now() END,
    stock_posted_by=CASE WHEN v_complete THEN auth.uid() END,updated_at=now()
  WHERE id=p_po_id;
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id,
    action,
    description,
    user_id,
    user_name,
    metadata
  ) VALUES (
    v_po.branch_id,
    'PURCHASE_STOCK_UPDATED',
    'Stock updated for PO ' || v_po.po_number || ' (' || v_item_count || ' material(s))',
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'bill_id', v_bill.id,
      'supplier_bill_number', v_bill.supplier_invoice_number,
      'item_count', v_item_count,
      'items', v_results
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'already_posted', false, 'complete', v_complete,
    'po_id', v_po.id,
    'po_number', v_po.po_number,
    'bill_id', v_bill.id,
    'supplier_bill_number', v_bill.supplier_invoice_number,
    'item_count', v_item_count,
    'items', v_results,
    'message', 'Stock updated for ' || v_item_count || ' material(s)'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_multi_item_purchase_order_stock(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_multi_item_purchase_order_stock(UUID, JSONB) TO authenticated, service_role;

COMMIT;
