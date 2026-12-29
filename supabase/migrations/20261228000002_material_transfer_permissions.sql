-- Requires the branch authorization migration and manager branch selection.
-- Table reads continue to use participant and inventory RLS. Only the four
-- application commands can write on behalf of a signed-in branch operator.
BEGIN;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.material_transfers, public.raw_inventory FROM PUBLIC, anon, authenticated;

-- Owner-only helper called inside the fixed-search-path commands below.
CREATE OR REPLACE FUNCTION public.material_transfer_actor_branch()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  actor_branch uuid;
BEGIN
  SELECT b.id INTO actor_branch
  FROM public.users u
  LEFT JOIN public.user_branch_selection s ON s.user_id = u.id
  JOIN public.branches b ON b.id = CASE
    WHEN u.role = 'manager' THEN s.selected_branch_id
    WHEN u.role IN ('user', 'purchase') THEN u.branch_id
  END
  WHERE u.id = auth.uid();

  IF actor_branch IS NULL THEN
    RAISE EXCEPTION 'Transfer operator and active branch required' USING ERRCODE = '42501';
  END IF;
  RETURN actor_branch;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.material_transfer_actor_branch() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_material_request(
  p_raw_material_id uuid, p_quantity integer, p_requesting_branch_id uuid,
  p_requested_from_branch_id uuid, p_notes text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor_branch uuid := public.material_transfer_actor_branch();
  material_name text;
  request_id uuid;
BEGIN
  IF p_requesting_branch_id IS DISTINCT FROM actor_branch THEN
    RAISE EXCEPTION 'Only the receiving branch can request material' USING ERRCODE = '42501';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_requested_from_branch_id = actor_branch
     OR NOT EXISTS (SELECT FROM public.branches WHERE id = p_requested_from_branch_id) THEN
    RAISE EXCEPTION 'Choose another sending branch and a positive quantity' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO material_name FROM public.raw_materials WHERE id = p_raw_material_id;
  IF material_name IS NULL THEN
    RAISE EXCEPTION 'Raw material not found' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.material_transfers
    (source_branch_id, dest_branch_id, raw_material_id, product_name, quantity, status, notes, requested_by)
  VALUES
    (p_requested_from_branch_id, actor_branch, p_raw_material_id, material_name,
     p_quantity, 'requested', p_notes, auth.uid())
  RETURNING id INTO request_id;
  RETURN jsonb_build_object('success', true, 'request_id', request_id);
END;
$$;

-- A conditional UPDATE serializes competing actions and rechecks the old state.
-- Send is the approval step. Preserve the August no-deduction rule.
CREATE OR REPLACE FUNCTION public.fulfill_material_request(p_transfer_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor_branch uuid := public.material_transfer_actor_branch();
BEGIN
  UPDATE public.material_transfers SET status = 'in_transit', updated_at = now()
  WHERE id = p_transfer_id AND source_branch_id = actor_branch
    AND dest_branch_id <> actor_branch AND status = 'requested'
    AND raw_material_id IS NOT NULL AND quantity > 0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No pending request for this sending branch' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object('success', true, 'transfer_id', p_transfer_id);
END;
$$;

-- Preserve the existing RPC's pending and in-transit cancellation states.
CREATE OR REPLACE FUNCTION public.cancel_material_request(p_transfer_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor_branch uuid := public.material_transfer_actor_branch();
BEGIN
  UPDATE public.material_transfers SET status = 'cancelled', updated_at = now()
  WHERE id = p_transfer_id AND actor_branch IN (source_branch_id, dest_branch_id)
    AND status IN ('requested', 'in_transit');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No cancellable request for this branch' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object('success', true, 'transfer_id', p_transfer_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.receive_raw_material(p_transfer_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor_branch uuid := public.material_transfer_actor_branch();
  material_id uuid;
  units integer;
  previous_qty integer;
  new_qty integer;
BEGIN
  -- Claim exactly one in-transit transfer. A failed stock credit also rolls
  -- back the completion and any notification from its trigger.
  UPDATE public.material_transfers
  SET status = 'completed', received_at = now(), updated_at = now(),
      received_by = auth.uid(), completed_by = auth.uid()
  WHERE id = p_transfer_id AND dest_branch_id = actor_branch
    AND source_branch_id <> actor_branch AND status = 'in_transit'
    AND raw_material_id IS NOT NULL AND quantity > 0
  RETURNING raw_material_id, quantity INTO material_id, units;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No in-transit material for this receiving branch' USING ERRCODE = '42501';
  END IF;

  -- The original response uses NULL for previous_stock on first receipt.
  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (actor_branch, material_id, units)
  ON CONFLICT (branch_id, raw_material_id) DO NOTHING
  RETURNING quantity INTO new_qty;
  IF NOT FOUND THEN
    UPDATE public.raw_inventory SET quantity = quantity + units, updated_at = now()
    WHERE branch_id = actor_branch AND raw_material_id = material_id
    RETURNING quantity - units, quantity INTO STRICT previous_qty, new_qty;
  END IF;

  RETURN jsonb_build_object('success', true, 'transfer_id', p_transfer_id,
    'previous_stock', previous_qty, 'new_stock', new_qty);
END;
$$;

REVOKE EXECUTE ON FUNCTION
  public.create_material_request(uuid,integer,uuid,uuid,text),
  public.fulfill_material_request(uuid), public.cancel_material_request(uuid),
  public.receive_raw_material(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.create_material_request(uuid,integer,uuid,uuid,text),
  public.fulfill_material_request(uuid), public.cancel_material_request(uuid),
  public.receive_raw_material(uuid) TO authenticated;

COMMIT;

