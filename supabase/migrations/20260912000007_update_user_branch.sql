-- SECURITY DEFINER function to update user branch and role
-- Bypasses RLS to fix the issue where get_current_user_role() returns NULL

CREATE OR REPLACE FUNCTION public.update_user_branch(
  p_user_id UUID,
  p_branch_id UUID
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role TEXT;
BEGIN
  -- Verify caller is a manager
  SELECT role INTO v_caller_role
  FROM public.users
  WHERE id = auth.uid();

  IF v_caller_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only managers can update user branches';
  END IF;

  -- Perform the update
  UPDATE public.users
  SET branch_id = p_branch_id
  WHERE id = p_user_id;

  RETURN json_build_object('success', true, 'user_id', p_user_id, 'branch_id', p_branch_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_user_role(
  p_user_id UUID,
  p_new_role TEXT
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role TEXT;
BEGIN
  -- Verify caller is a manager
  SELECT role INTO v_caller_role
  FROM public.users
  WHERE id = auth.uid();

  IF v_caller_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only managers can update user roles';
  END IF;

  -- Perform the update
  UPDATE public.users
  SET role = p_new_role
  WHERE id = p_user_id;

  RETURN json_build_object('success', true, 'user_id', p_user_id, 'role', p_new_role);
END;
$$;
