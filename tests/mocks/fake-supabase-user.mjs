// Minimal user-scoped Supabase client for role and branch-access checks.
// It implements only `from("users").select(...).eq(...).single()` and
// `from("user_branch_selection").select(...).eq(...).maybeSingle()` plus the
// incoming PO branch RPC. This is NOT a PostgreSQL/RLS emulator.

export function createFakeUserClient(options = {}) {
  const role = options.role ?? "manager";
  const branchAccess = options.branchAccess ?? true;
  const roleError = options.roleError ?? null;
  const branchError = options.branchError ?? null;
  const accessibleBranchIds = options.accessibleBranchIds ?? null;
  const selectedBranchId = options.selectedBranchId ?? null;
  const userBranchId = options.userBranchId ?? null;
  const rpcCalls = [];

  const userRow = { role, branch_id: userBranchId };

  return {
    rpcCalls,
    from() {
      const api = {
        select() {
          return api;
        },
        eq() {
          return api;
        },
        async single() {
          if (roleError) return { data: null, error: { message: roleError } };
          return { data: userRow, error: null };
        },
        async maybeSingle() {
          return { data: { selected_branch_id: selectedBranchId }, error: null };
        },
      };
      return api;
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (branchError) return { data: null, error: { message: branchError } };
      if (accessibleBranchIds) {
        const allowed = accessibleBranchIds.includes(args?.p_branch_id);
        if (!allowed) return { data: false, error: null };
        return { data: true, error: null };
      }
      return { data: branchAccess, error: null };
    },
  };
}
