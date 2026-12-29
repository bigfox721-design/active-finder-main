-- Local review draft. Requires the BigFox role and manager-selection helpers.
-- No existing account, assignment or credential is rewritten.
BEGIN;

-- Older local installations have a three-role constraint.
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check
  CHECK (role IS NOT NULL AND role IN ('manager','user','purchase','quality','accounts'));

-- Existing duplicates must be reviewed manually. Never merge identities by email.
CREATE UNIQUE INDEX users_normalized_email_unique
  ON public.users (lower(btrim(email))) WHERE email IS NOT NULL AND btrim(email) <> '';

-- Keep self-registration unassigned. Only the manager-authorized service completes it.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.users (id, name, email, role, branch_id)
  VALUES (NEW.id, coalesce(nullif(NEW.raw_user_meta_data->>'name',''),
    split_part(coalesce(NEW.email,''),'@',1)), NEW.email, 'user', NULL)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- Older local installations may have two identical provisioning triggers.
DROP TRIGGER IF EXISTS on_auth_user_created_users ON auth.users;
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- The Edge Function uses the service role. Ordinary clients must use the
-- manager RPCs for assignments. Profiles/display names remain independently editable.
REVOKE INSERT, UPDATE, DELETE ON public.users FROM PUBLIC, anon, authenticated;
GRANT UPDATE (name) ON public.users TO authenticated;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
-- The older policy queried users from its own WITH CHECK and recursed on
-- display-name edits. Column privileges and the assignment trigger protect
-- id, role and branch. The self-edit policy only needs to check ownership.
DROP POLICY IF EXISTS users_update_own ON public.users;
CREATE POLICY users_update_own ON public.users FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid())) WITH CHECK (id = (SELECT auth.uid()));
CREATE POLICY erp_no_anonymous ON public.users AS RESTRICTIVE
  FOR ALL TO anon USING (false) WITH CHECK (false);
CREATE POLICY account_directory_scope ON public.users AS RESTRICTIVE
  FOR SELECT TO authenticated USING (
    id = (SELECT auth.uid()) OR (SELECT public.is_manager())
    OR branch_id = (SELECT public.user_branch_id())
  );

CREATE OR REPLACE FUNCTION public.update_user_role(p_user_id uuid, p_new_role text)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_manager() IS NOT TRUE THEN RAISE EXCEPTION 'Only managers can update user roles'; END IF;
  IF p_new_role IS NULL OR p_new_role NOT IN ('user','purchase','quality','accounts') THEN
    RAISE EXCEPTION 'Invalid role: %', p_new_role;
  END IF;
  UPDATE public.users SET role=p_new_role
    WHERE id=p_user_id AND id<>auth.uid() AND role<>'manager' AND branch_id IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select a non-manager account with a branch'; END IF;
  RETURN json_build_object('success',true,'user_id',p_user_id,'role',p_new_role);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_user_branch(p_user_id uuid, p_branch_id uuid)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_manager() IS NOT TRUE THEN RAISE EXCEPTION 'Only managers can update user branches'; END IF;
  IF NOT EXISTS (SELECT FROM public.branches WHERE id=p_branch_id) THEN
    RAISE EXCEPTION 'Branch % does not exist', p_branch_id;
  END IF;
  UPDATE public.users SET branch_id=p_branch_id
    WHERE id=p_user_id AND id<>auth.uid() AND role<>'manager';
  IF NOT FOUND THEN RAISE EXCEPTION 'Select a non-manager account'; END IF;
  RETURN json_build_object('success',true,'user_id',p_user_id,'branch_id',p_branch_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.update_user_role(uuid,text), public.update_user_branch(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user_role(uuid,text), public.update_user_branch(uuid,uuid) TO authenticated;

-- SECURITY DEFINER avoids recursive directory policies. Managers retain their
-- existing permissions. More specific selected-branch policies still apply.
CREATE FUNCTION public.erp_branch_allowed(p_branch uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users AS u WHERE u.id = auth.uid()
    AND (u.role = 'manager' OR (u.role IN ('user','purchase','quality','accounts')
      AND u.branch_id IS NOT NULL AND u.branch_id = p_branch))
  );
$$;
REVOKE EXECUTE ON FUNCTION public.erp_branch_allowed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_branch_allowed(uuid) TO authenticated;

-- Restrictive policies intersect with existing permissions. Preserve narrower
-- business rules and never create a permissive grant just to enable a workflow.
DO $scope$
DECLARE
  t record;
  read_rule text;
  write_rule text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
      AND a.attname='branch_id' AND NOT a.attisdropped AND a.atttypid='uuid'::regtype
      AND c.relname NOT IN ('users','material_transfers')
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t.relname);
    read_rule := 'public.erp_branch_allowed(branch_id)';
    write_rule := read_rule;

    -- Incoming orders use global products. A user's own branchless audit entries
    -- are also visible to that author. Neither case opens another branch.
    IF t.relname='products' THEN
      read_rule := read_rule || ' OR (branch_id IS NULL AND public.user_branch_id() IS NOT NULL)';
    ELSIF t.relname='activity_logs' THEN
      read_rule := read_rule || ' OR (branch_id IS NULL AND user_id=auth.uid() AND public.user_branch_id() IS NOT NULL)';
      write_rule := read_rule;
    END IF;

    EXECUTE format('CREATE POLICY erp_branch_read ON public.%I AS RESTRICTIVE FOR SELECT TO authenticated USING (%s)',t.relname,read_rule);
    EXECUTE format('CREATE POLICY erp_branch_insert ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (%s)',t.relname,write_rule);
    EXECUTE format('CREATE POLICY erp_branch_update ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)',t.relname,write_rule,write_rule);
    EXECUTE format('CREATE POLICY erp_branch_delete ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING (%s)',t.relname,write_rule);
    EXECUTE format('CREATE POLICY erp_no_anonymous ON public.%I AS RESTRICTIVE FOR ALL TO anon USING (false) WITH CHECK (false)',t.relname);
  END LOOP;
END;
$scope$;

-- Ordinary views run as their owner by default. Apply the caller's underlying
-- table policies to branch data and aggregates, including nested reports.
DO $views$
DECLARE
  report record;
BEGIN
  FOR report IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
      AND a.attname = 'branch_id' AND NOT a.attisdropped
      AND a.atttypid = 'uuid'::regtype
  LOOP
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', report.relname);
  END LOOP;
END;
$views$;

-- Component and bill-of-material rows inherit visibility through their parent.
-- Evaluate parent RLS as the caller, including the shared product exception.
DO $components$
DECLARE
  link record;
  parent_visible text;
BEGIN
  FOR link IN SELECT * FROM (VALUES
    ('sub_products', 'products', 'product_id'),
    ('product_materials', 'products', 'product_id'),
    ('sub_product_materials', 'sub_products', 'sub_product_id')
  ) AS links(child, parent_table, parent_key)
  LOOP
    CONTINUE WHEN to_regclass(format('public.%I', link.child)) IS NULL;
    parent_visible := format(
      'EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I)',
      link.parent_table, link.child, link.parent_key);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', link.child);
    EXECUTE format('CREATE POLICY erp_no_anonymous ON public.%I AS RESTRICTIVE
      FOR ALL TO anon USING (false) WITH CHECK (false)', link.child);
    EXECUTE format('CREATE POLICY erp_parent_scope ON public.%I AS RESTRICTIVE
      FOR ALL TO authenticated USING (%s) WITH CHECK (%s)',
      link.child, parent_visible, parent_visible);
  END LOOP;
END;
$components$;

-- Transfers have two participants. Keep destination names visible to assigned
-- users, while restricting transfer records to the participating branches.
ALTER TABLE public.material_transfers ENABLE ROW LEVEL SECURITY;
CREATE POLICY erp_no_anonymous ON public.material_transfers AS RESTRICTIVE
  FOR ALL TO anon USING (false) WITH CHECK (false);
CREATE POLICY erp_transfer_participant ON public.material_transfers AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (public.erp_branch_allowed(source_branch_id) OR public.erp_branch_allowed(dest_branch_id))
  WITH CHECK (public.erp_branch_allowed(source_branch_id) OR public.erp_branch_allowed(dest_branch_id));
CREATE POLICY erp_branch_directory ON public.branches AS RESTRICTIVE
  FOR SELECT TO authenticated USING (public.is_manager() OR public.user_branch_id() IS NOT NULL);

-- Production has permissive production-entry policies. Intersect writes with
-- role checks even when older policies allow all authenticated inserts.
CREATE POLICY erp_production_create ON public.production_entries AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (public.get_current_user_role() IN ('manager','user'));
CREATE POLICY erp_production_change ON public.production_entries AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (public.get_current_user_role() IN ('manager','user'))
  WITH CHECK (public.get_current_user_role() IN ('manager','user'));
CREATE POLICY erp_production_delete ON public.production_entries AS RESTRICTIVE
  FOR DELETE TO authenticated USING (public.get_current_user_role() IN ('manager','user'));

COMMIT;
