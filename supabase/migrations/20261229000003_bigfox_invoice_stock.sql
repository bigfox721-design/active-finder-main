-- Invoice writes and inventory posting share the caller's transaction.
-- No historical stock changes. Use the reviewed reconciliation procedure separately.
BEGIN;
ALTER TABLE public.bigfox_sales_order_invoice_receipts
  DROP CONSTRAINT bigfox_sales_order_invoice_receipts_invoice_id_key;
CREATE INDEX bfso_receipts_by_invoice ON public.bigfox_sales_order_invoice_receipts(invoice_id);
CREATE UNIQUE INDEX bfso_receipt_per_document ON public.bigfox_sales_order_invoice_receipts(document_id);

ALTER TABLE public.bigfox_sales_order_stock_movements
  ALTER COLUMN receipt_id DROP NOT NULL,
  ALTER COLUMN triplicate_receipt_reference DROP NOT NULL,
  ADD COLUMN movement_kind text NOT NULL DEFAULT 'legacy_receipt'
    CHECK (movement_kind IN ('legacy_receipt','invoice_created','quantity_increased',
      'quantity_decreased','invoice_cancelled','invoice_reconciled')),
  ADD COLUMN quantity_change int GENERATED ALWAYS AS (new_stock - previous_stock) STORED;
-- deducted_qty retains its legacy positive magnitude. Read quantity_change for direction.
ALTER TABLE public.bigfox_sales_order_stock_movements
  ADD CONSTRAINT bfso_movement_magnitude CHECK (deducted_qty = abs(quantity_change)) NOT VALID;

ALTER TABLE public.bigfox_sales_order_audit_events DROP CONSTRAINT bigfox_sales_order_audit_events_action_check;
ALTER TABLE public.bigfox_sales_order_audit_events ADD CONSTRAINT bigfox_sales_order_audit_events_action_check
  CHECK (action IN (
    'created','updated','confirmed','cancelled','cancellation_requested',
    'revision_created','revision_superseded','invoice_recorded','invoice_cancelled',
    'invoice_links_migrated','document_registered','invoice_created','invoice_updated',
    'document_uploaded','document_replaced','eway_bill_uploaded','triplicate_uploaded',
    'triplicate_receipt_confirmed','stock_deducted','stock_restored','sent','reopened','po_reference_set'
  ));

CREATE FUNCTION public.bfso_post_stock(i public.bigfox_sales_order_invoices, delta int, kind text,
  expected_stock int DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inv public.inventory%ROWTYPE;
  so text;
  ref text := 'BFSM-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,16));
  movement uuid;
  log_ref text;
  old_type text := current_setting('app.inventory_change_type',true);
  old_ref text := current_setting('app.inventory_reference_id',true);
BEGIN
  SELECT so_number INTO STRICT so FROM public.bigfox_sales_orders
    WHERE id=i.sales_order_id AND branch_id=i.branch_id;
  IF i.product_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.bigfox_sales_order_lines WHERE id=i.sales_order_line_id
      AND sales_order_id=i.sales_order_id AND product_id=i.product_id
  ) THEN RAISE EXCEPTION 'Invoice product does not match its order line'; END IF;

  BEGIN
    SELECT * INTO STRICT inv FROM public.inventory
      WHERE branch_id=i.branch_id AND product_id=i.product_id FOR UPDATE;
  EXCEPTION
    WHEN no_data_found THEN RAISE EXCEPTION 'No finished stock record for this product in the invoice branch';
    WHEN too_many_rows THEN RAISE EXCEPTION 'Multiple inventory records for this branch and product';
  END;
  IF expected_stock IS NOT NULL AND inv.quantity IS DISTINCT FROM expected_stock THEN
    RAISE EXCEPTION 'Stock changed since preview. Review again';
  END IF;
  IF inv.quantity IS NULL OR inv.quantity + delta < 0 THEN
    RAISE EXCEPTION 'Insufficient stock for % (available %, required %)',inv.product_name,inv.quantity,-delta;
  END IF;

  PERFORM set_config('app.inventory_change_type',CASE WHEN delta<0 THEN 'sale' ELSE 'RETURN' END,true);
  log_ref := 'BFSO '||so||' / '||i.invoice_number||' / '||ref;
  PERFORM set_config('app.inventory_reference_id',log_ref,true);
  UPDATE public.inventory SET quantity=inv.quantity+delta,updated_by=auth.uid(),updated_at=now()
    WHERE id=inv.id;
  PERFORM set_config('app.inventory_change_type',coalesce(old_type,''),true);
  PERFORM set_config('app.inventory_reference_id',coalesce(old_ref,''),true);

  -- Some installations dropped trg_inventory_log_changes in August.
  IF NOT EXISTS (SELECT 1 FROM public.inventory_logs WHERE reference_id=log_ref) THEN
    INSERT INTO public.inventory_logs (branch_id,product_id,product_name,change_type,quantity_change,
      previous_stock,new_stock,reference_id,created_by)
    VALUES (i.branch_id,i.product_id,inv.product_name,CASE WHEN delta<0 THEN 'sale' ELSE 'RETURN' END,
      delta,inv.quantity,inv.quantity+delta,log_ref,auth.uid());
  ELSE
    UPDATE public.inventory_logs SET branch_id=i.branch_id WHERE reference_id=log_ref AND branch_id IS NULL;
  END IF;

  INSERT INTO public.bigfox_sales_order_stock_movements (
    movement_id,invoice_id,sales_order_id,branch_id,product_id,product_name,inventory_id,
    so_number,invoice_number,previous_stock,deducted_qty,new_stock,confirmed_by,movement_kind
  ) VALUES (ref,i.id,i.sales_order_id,i.branch_id,i.product_id,inv.product_name,inv.id,
    so,i.invoice_number,inv.quantity,abs(delta),inv.quantity+delta,auth.uid(),kind)
  RETURNING id INTO movement;
  INSERT INTO public.bigfox_sales_order_audit_events (
    sales_order_id,branch_id,entity_type,entity_id,action,actor_id,reason,metadata
  ) VALUES (i.sales_order_id,i.branch_id,'stock_movement',movement,
    CASE WHEN delta<0 THEN 'stock_deducted' ELSE 'stock_restored' END,auth.uid(),i.cancel_reason,
    jsonb_build_object('movement_id',ref,'movement_kind',kind,'invoice_number',i.invoice_number,
      'product_id',i.product_id,'previous_stock',inv.quantity,'quantity_change',delta,'new_stock',inv.quantity+delta));
END;
$$;
REVOKE ALL ON FUNCTION public.bfso_post_stock(public.bigfox_sales_order_invoices,int,text,int) FROM PUBLIC,anon,authenticated;

-- The manual Zoho sync uses inventory too. Serialize matching numbers in both directions.
CREATE FUNCTION public.bfso_check_source(i public.bigfox_sales_order_invoices) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(lower(btrim(i.invoice_number)),0));
  IF EXISTS (
    SELECT 1 FROM public.processed_invoices p JOIN public.inventory_logs l ON l.reference_id='zoho-'||p.invoice_id
    WHERE lower(btrim(p.invoice_number))=lower(btrim(i.invoice_number)) AND l.product_id=i.product_id
      AND l.quantity_change<0
  ) THEN RAISE EXCEPTION 'Zoho already deducted this invoice product. Review inventory before proceeding'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.bfso_check_source(public.bigfox_sales_order_invoices) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.bfso_invoice_stock_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE posted int;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status='active' THEN
      PERFORM public.bfso_check_source(NEW);
      PERFORM public.bfso_post_stock(NEW,-NEW.invoiced_qty,'invoice_created');
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status<>'active' OR EXISTS (
    SELECT 1 FROM public.bigfox_sales_order_invoice_receipts WHERE invoice_id=NEW.id
  ) THEN RAISE EXCEPTION 'Cancelled or receipted invoices are locked'; END IF;
  SELECT coalesce(-sum(quantity_change),0) INTO posted
    FROM public.bigfox_sales_order_stock_movements WHERE invoice_id=NEW.id;
  IF NEW.status='cancelled' THEN
    IF nullif(btrim(NEW.cancel_reason),'') IS NULL THEN RAISE EXCEPTION 'Cancellation reason required'; END IF;
    IF posted=OLD.invoiced_qty THEN
      PERFORM public.bfso_post_stock(NEW,posted,'invoice_cancelled');
    ELSIF posted<>0 THEN RAISE EXCEPTION 'Review inconsistent stock movements before cancellation';
    END IF;
  ELSE
    IF posted<>OLD.invoiced_qty THEN RAISE EXCEPTION 'Reconcile historical invoice stock before editing'; END IF;
    IF NEW.invoice_number<>OLD.invoice_number THEN PERFORM public.bfso_check_source(NEW); END IF;
    IF NEW.invoiced_qty<>OLD.invoiced_qty THEN
      PERFORM public.bfso_post_stock(NEW,OLD.invoiced_qty-NEW.invoiced_qty,
        CASE WHEN NEW.invoiced_qty>OLD.invoiced_qty THEN 'quantity_increased' ELSE 'quantity_decreased' END);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bfso_invoice_stock AFTER INSERT OR UPDATE OF status,invoiced_qty,invoice_number
  ON public.bigfox_sales_order_invoices FOR EACH ROW EXECUTE FUNCTION public.bfso_invoice_stock_trigger();

-- Prevent the older link-only cancellation RPC from bypassing the invoice.
CREATE FUNCTION public.bfso_guard_invoice_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status='cancelled' AND EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoices
    WHERE invoice_link_id=NEW.id AND status='active') THEN
    RAISE EXCEPTION 'Cancel the linked invoice first';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bfso_guard_link BEFORE UPDATE OF status ON public.bigfox_sales_order_invoice_links
  FOR EACH ROW EXECUTE FUNCTION public.bfso_guard_invoice_link();

-- Operator only. Pin the reviewed invoice, product, branch, quantity and opening stock.
CREATE FUNCTION public.bfso_reconcile_invoice(invoice uuid, number text, branch uuid, product uuid,
  qty int, opening int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE i public.bigfox_sales_order_invoices%ROWTYPE;
BEGIN
  PERFORM public.assert_not_maintenance();
  SELECT * INTO STRICT i FROM public.bigfox_sales_order_invoices WHERE id=invoice FOR UPDATE;
  IF (i.invoice_number,i.branch_id,i.product_id,i.invoiced_qty,i.status) IS DISTINCT FROM
    (number,branch,product,qty,'active'::text) OR opening IS NULL THEN
    RAISE EXCEPTION 'Invoice changed since preview';
  END IF;
  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_stock_movements WHERE invoice_id=i.id)
    OR EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoice_receipts WHERE invoice_id=i.id)
    OR EXISTS (SELECT 1 FROM public.inventory_logs WHERE product_id=i.product_id
      AND quantity_change<0 AND position(lower(i.invoice_number) in lower(reference_id))>0)
    THEN RETURN false; END IF;
  PERFORM public.bfso_check_source(i);
  PERFORM public.bfso_post_stock(i,-qty,'invoice_reconciled',opening);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.bfso_reconcile_invoice(uuid,text,uuid,uuid,int,int) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.bfso_triplicates_complete(p_order_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT coalesce(bool_and(i.invoiced_qty=coalesce((SELECT sum(confirmed_qty)
    FROM public.bigfox_sales_order_invoice_receipts WHERE invoice_id=i.id),0)),false)
  FROM public.bigfox_sales_order_invoices i WHERE sales_order_id=p_order_id AND status='active';
$$;
CREATE OR REPLACE FUNCTION public.bfso_triplicate_progress(p_order_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT jsonb_build_object('invoices',count(*),'received',count(*) FILTER (WHERE done),
    'pending',count(*) FILTER (WHERE NOT done),'complete',coalesce(bool_and(done),false))
  FROM (SELECT i.invoiced_qty=coalesce((SELECT sum(confirmed_qty)
    FROM public.bigfox_sales_order_invoice_receipts WHERE invoice_id=i.id),0) AS done
    FROM public.bigfox_sales_order_invoices i WHERE sales_order_id=p_order_id AND status='active') totals;
$$;

CREATE OR REPLACE FUNCTION public.confirm_bigfox_invoice_triplicate_receipt(
  p_invoice_id UUID,
  p_document_id UUID,
  p_received_date DATE,
  p_confirmed_qty INT,
  p_idempotency_key UUID,
  p_received_by TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_invoice public.bigfox_sales_order_invoices%ROWTYPE;
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_document public.bigfox_sales_order_invoice_documents%ROWTYPE;
  v_receipt public.bigfox_sales_order_invoice_receipts%ROWTYPE;
  v_confirmed int;
  v_reference text;
  v_receipt_id uuid;
BEGIN
  PERFORM public.assert_not_maintenance();

  IF v_role IS NULL OR v_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can confirm triplicate receipt';
  END IF;
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required';
  END IF;
  IF p_confirmed_qty IS NULL OR p_confirmed_qty <= 0 THEN
    RAISE EXCEPTION 'Confirmed quantity must be positive';
  END IF;

  -- Match the invoice edit, cancellation and document registration lock order.
  SELECT * INTO v_invoice FROM public.bigfox_sales_order_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = v_invoice.sales_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;

  IF v_invoice.status <> 'active' THEN
    RAISE EXCEPTION 'Cancelled invoices cannot be receipted';
  END IF;

  SELECT * INTO v_receipt FROM public.bigfox_sales_order_invoice_receipts
    WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_receipt.invoice_id<>p_invoice_id OR v_receipt.document_id IS DISTINCT FROM p_document_id
      OR v_receipt.confirmed_qty<>p_confirmed_qty THEN RAISE EXCEPTION 'Receipt key already used'; END IF;
    SELECT * INTO v_document FROM public.bigfox_sales_order_invoice_documents WHERE id = v_receipt.document_id;
    RETURN jsonb_build_object(
      'success', true,
      'idempotent', true,
      'receipt_id', v_receipt.id,
      'receipt_reference', v_receipt.receipt_reference,
      'confirmed_qty', v_receipt.confirmed_qty,
      'document_id', v_receipt.document_id,
      'received_date', v_receipt.received_date,
      'received_by_name', v_receipt.received_by_name
    );
  END IF;

  IF p_received_by IS NULL OR btrim(p_received_by) = '' THEN
    RAISE EXCEPTION 'Received By is required when confirming a triplicate receipt';
  END IF;

  SELECT coalesce(sum(confirmed_qty),0) INTO v_confirmed
    FROM public.bigfox_sales_order_invoice_receipts WHERE invoice_id=p_invoice_id;
  IF p_confirmed_qty > v_invoice.invoiced_qty-v_confirmed THEN
    RAISE EXCEPTION 'Only % units remain to confirm', v_invoice.invoiced_qty-v_confirmed;
  END IF;
  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoice_receipts WHERE document_id=p_document_id) THEN
    RAISE EXCEPTION 'Upload the next sealed triplicate for the remaining delivery';
  END IF;
  IF (SELECT coalesce(-sum(quantity_change),0) FROM public.bigfox_sales_order_stock_movements
      WHERE invoice_id=p_invoice_id) <> v_invoice.invoiced_qty THEN
    RAISE EXCEPTION 'Review historical invoice stock before confirming delivery';
  END IF;

  SELECT * INTO v_document
  FROM public.bigfox_sales_order_invoice_documents
  WHERE id = p_document_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Returned triplicate document not found'; END IF;
  IF v_document.invoice_id IS DISTINCT FROM p_invoice_id THEN
    RAISE EXCEPTION 'Returned triplicate document does not belong to this invoice';
  END IF;
  IF v_document.document_type <> 'triplicate_sealed' THEN
    RAISE EXCEPTION 'The returned document must be the customer-sealed triplicate PDF';
  END IF;
  IF NOT v_document.is_current THEN
    RAISE EXCEPTION 'This returned triplicate version is superseded; upload or select the current version';
  END IF;

  v_reference := 'TR-' || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 12));
  INSERT INTO public.bigfox_sales_order_invoice_receipts (
    receipt_reference, invoice_id, sales_order_id, branch_id, document_id,
    received_date, received_by_name, confirmed_qty, confirmed_by, idempotency_key, notes
  ) VALUES (
    v_reference, p_invoice_id, v_order.id, v_order.branch_id, p_document_id,
    COALESCE(p_received_date, CURRENT_DATE), btrim(p_received_by), p_confirmed_qty,
    auth.uid(), p_idempotency_key,
    NULLIF(btrim(COALESCE(p_notes, '')), '')
  )
  RETURNING id INTO v_receipt_id;

  INSERT INTO public.bigfox_sales_order_audit_events (
    sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata
  ) VALUES
    (v_order.id, v_order.branch_id, 'invoice', p_invoice_id, 'triplicate_receipt_confirmed', auth.uid(),
     jsonb_build_object(
       'receipt_reference', v_reference,
       'invoice_number', v_invoice.invoice_number,
       'confirmed_qty', p_confirmed_qty,
       'received_date', COALESCE(p_received_date, CURRENT_DATE),
       'received_by', btrim(p_received_by),
       'document_id', p_document_id
     ));

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_reference', v_reference,
    'confirmed_qty', p_confirmed_qty,
    'received_date', COALESCE(p_received_date, CURRENT_DATE),
    'received_by_name', btrim(p_received_by)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.zoho_reduce_stock(
  p_product_id UUID,
  p_qty INT,
  p_invoice_id TEXT,
  p_invoice_number TEXT,
  p_zoho_item_id TEXT DEFAULT NULL,
  p_item_name TEXT DEFAULT NULL
)
RETURNS TABLE(
  success BOOLEAN,
  previous_stock INTEGER,
  new_stock INTEGER,
  message TEXT
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_previous INTEGER;
  v_new INTEGER;
  v_product_name TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(lower(btrim(p_invoice_number)),0));
  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoices
    WHERE product_id=p_product_id AND lower(btrim(invoice_number))=lower(btrim(p_invoice_number)))
    OR EXISTS (SELECT 1 FROM public.bigfox_sales_order_stock_movements
    WHERE product_id=p_product_id AND lower(btrim(invoice_number))=lower(btrim(p_invoice_number))) THEN
    RETURN QUERY SELECT false,0,0,'Stock managed by BigFox invoice. Review before syncing.';
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.stock_allocations sa
    JOIN public.sales_entries se ON se.id = sa.sale_id
    WHERE sa.product_id = p_product_id
      AND se.workflow_type = 'delivery_based'
      AND sa.status IN ('active', 'partially_delivered')
  ) THEN
    RETURN QUERY SELECT true, 0, 0, 'Delivery-based allocation already reserved — Zoho deduction skipped';
    RETURN;
  END IF;

  SELECT quantity, product_name INTO v_previous, v_product_name
  FROM public.inventory
  WHERE product_id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, 'Product not found in inventory';
    RETURN;
  END IF;

  v_new := GREATEST(v_previous - p_qty, 0);

  UPDATE public.inventory
  SET quantity = v_new, updated_at = now()
  WHERE product_id = p_product_id;

  INSERT INTO public.inventory_logs (
    product_id, product_name, change_type, quantity_change,
    previous_stock, new_stock, reference_id
  ) VALUES (
    p_product_id, v_product_name, 'sale', -p_qty,
    v_previous, v_new, 'zoho-' || p_invoice_id
  );

  RETURN QUERY SELECT true, v_previous, v_new, 'Stock reduced successfully';
END;
$$;
-- Match the inclusive E-Way threshold used by the dispatch screen.
CREATE OR REPLACE FUNCTION public.bigfox_invoice_dispatch_ready(p_invoice_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoices i
    WHERE i.id=p_invoice_id AND i.status='active' AND (
      i.total_amount<public.get_bigfox_eway_threshold() OR EXISTS (
        SELECT 1 FROM public.bigfox_sales_order_invoice_documents d
        WHERE d.invoice_id=i.id AND d.document_type='eway_bill' AND d.is_current)));
$$;
COMMIT;
