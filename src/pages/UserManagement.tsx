import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { requestUser } from "@/lib/create-user-request";
import { createUserAccountServer } from "@/lib/user-management.functions";
import { toast } from "sonner";
import { AlertCircle, Users, Loader2, ShieldCheck, Building2, Mail, UserPlus } from "lucide-react";
import type { SupabaseClient } from "@supabase/supabase-js";

const db = supabase as unknown as SupabaseClient;

type UserRow = {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
  branch_id: string | null;
  created_at: string;
};

type BranchRow = {
  id: string;
  name: string;
};

const ROLES = [
  { value: "manager", label: "Manager", color: "bg-purple-100 text-purple-800" },
  { value: "user", label: "User", color: "bg-blue-100 text-blue-800" },
  { value: "purchase", label: "Purchase", color: "bg-orange-100 text-orange-800" },
  { value: "quality", label: "Quality", color: "bg-green-100 text-green-800" },
  { value: "accounts", label: "Accounts", color: "bg-yellow-100 text-yellow-800" },
];

// Existing managers are deliberately excluded from inline role changes.
const ROLE_OPTIONS = ROLES.filter((r) => r.value !== "manager");

const getRoleBadge = (role: string) => {
  const found = ROLES.find((r) => r.value === role);
  return found ?? { value: role, label: role, color: "bg-gray-100 text-gray-800" };
};

export default function UserManagement() {
  const createUserAccount = useServerFn(createUserAccountServer);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [highlightUserId, setHighlightUserId] = useState<string | null>(null);

  const [restoreId, setRestoreId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState("user");
  const [newBranch, setNewBranch] = useState("none");

  const { data: branches = [] } = useQuery({
    queryKey: ["branches"],
    queryFn: async () => {
      const { data, error } = await supabase.from("branches").select("*").order("name");
      if (error) throw error;
      return data as BranchRow[];
    },
  });

  const fetchUsers = async (): Promise<UserRow[]> => {
    setLoading(true);
    const { data, error } = await db.from("users").select("*").neq("role", "manager").order("name");
    if (error) {
      toast.error(error.message);
      setLoading(false);
      return [];
    }
    const rows = (data ?? []) as UserRow[];
    setUsers(rows);
    setLoading(false);
    return rows;
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const handleRoleChange = async (userId: string, newRole: string) => {
    const selected = users.find((u) => u.id === userId);
    if (!selected?.branch_id) {
      toast.error("Assign a branch before changing the role.");
      return;
    }
    if (
      !window.confirm(
        "Change the role for " + selected.email + " to " + getRoleBadge(newRole).label + "?",
      )
    )
      return;
    const { error } = await db.rpc("update_user_role", {
      p_user_id: userId,
      p_new_role: newRole,
    });
    if (error) {
      toast.error(error.message);
      return;
    }
    setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, role: newRole } : u)));
    toast.success("Role updated");
  };

  const handleBranchChange = async (userId: string, branchId: string) => {
    const selected = users.find((u) => u.id === userId);
    const target = branches.find((b) => b.id === branchId);
    if (
      !selected ||
      !target ||
      !window.confirm("Move " + selected.email + " to " + target.name + "?")
    )
      return;
    const { error } = await db.rpc("update_user_branch", {
      p_user_id: userId,
      p_branch_id: branchId,
    });
    if (error) {
      toast.error(error.message);
      return;
    }
    setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, branch_id: branchId } : u)));
    toast.success("Branch updated");
  };

  const findProfileByEmail = async (email: string): Promise<UserRow | null> => {
    const { data, error } = await db
      .from("users")
      .select("id, name, email, role, branch_id, created_at")
      .ilike("email", "%" + email.replace(/[\\%_]/g, "\\$&") + "%");
    if (error || !data) return null;
    const rows = data as UserRow[];
    return rows.find((u) => (u.email ?? "").trim().toLowerCase() === email) ?? null;
  };

  const resetCreateForm = () => {
    setRestoreId(null);
    setNewName("");
    setNewEmail("");
    setNewPassword("");
    setNewRole("user");
    setNewBranch("none");
    setFormError(null);
  };

  const focusExistingUser = (userId: string) => {
    setHighlightUserId(userId);
    setAddOpen(false);
    window.setTimeout(() => {
      document
        .getElementById(`user-row-${userId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 150);
  };

  const handleCreateUser = async () => {
    const name = newName.trim();
    const email = newEmail.trim().toLowerCase();
    setHighlightUserId(null);
    if (!name || !email || (!restoreId && !newPassword)) {
      const message = restoreId
        ? "Name and email are required"
        : "Name, email and password are required";
      setFormError(message);
      toast.error(message);
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      const message = "Enter a valid email address";
      setFormError(message);
      toast.error(message);
      return;
    }
    if (!restoreId && (newPassword.length < 6 || newPassword.length > 72)) {
      const message = "Password must be 6 to 72 characters";
      setFormError(message);
      toast.error(message);
      return;
    }

    if (newRole !== "manager" && !branches.some((b) => b.id === newBranch)) {
      setFormError("Select a valid branch for this user.");
      return;
    }
    if (
      newRole === "manager" &&
      !window.confirm("Grant manager access across branches to " + email + "?")
    )
      return;
    setCreating(true);
    setFormError(null);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error("Your session has expired. Please sign in again.");
      const result = await requestUser(
        {
          email,
          name,
          role: newRole,
          branch_id: newRole === "manager" ? null : newBranch,
          confirm_manager: newRole === "manager",
        },
        restoreId ? { restore_user_id: restoreId } : { password: newPassword },
        async (body) => {
          const { status, body: responseBody } = await createUserAccount({
            data: body,
          });
          return new Response(JSON.stringify(responseBody), {
            status,
            headers: { "Content-Type": "application/json" },
          });
        },
      );

      if (
        !restoreId &&
        result.status === 409 &&
        result.code === "PROFILE_MISSING" &&
        result.user_id
      ) {
        setNewPassword("");
        setRestoreId(result.user_id);
        setFormError(null);
        return;
      }

      if (
        result.code === "EMAIL_EXISTS" ||
        result.code === "UNVERIFIED_DUPLICATE" ||
        result.code === "ACCOUNT_UNVERIFIED"
      ) {
        const freshUsers = await fetchUsers();
        let matched =
          freshUsers.find(
            (u) =>
              u.id === result.existing_user?.id || (u.email ?? "").trim().toLowerCase() === email,
          ) ?? null;
        // The visible list excludes managers. Look up the full profile table so
        // a duplicate manager account is identified accurately.
        if (!matched) matched = await findProfileByEmail(email);
        const existingRole = result.existing_user?.role ?? matched?.role;
        let message: string;
        if (existingRole === "manager") {
          message =
            "This email belongs to an existing manager account. Manager accounts are not listed here and cannot be recreated; use a different email.";
        } else if (matched) {
          message = "This user already exists. Update their role or branch in the list.";
        } else if (result.code === "UNVERIFIED_DUPLICATE") {
          message =
            "This email still has a sign-in account in Supabase Authentication → Users, even though its application profile was deleted. Deleting a row from public.users does not delete the login account. Submit again to restore the missing profile, delete the user in Authentication → Users, or use a different email.";
        } else if (result.error && result.code !== "EMAIL_EXISTS") {
          message = result.error;
        } else {
          message =
            "An application profile exists but is unavailable in this list. Ask an administrator to review the account.";
        }
        setRestoreId(null);
        setFormError(message);
        setHighlightUserId(matched && matched.role !== "manager" ? matched.id : null);
        toast.error(message);
        if (matched && matched.role !== "manager") {
          focusExistingUser(matched.id);
        }
        return;
      }

      if (result.code === "PROFILE_CONFLICT" || /duplicate key/i.test(result.error ?? "")) {
        // Older deployed create-user functions insert a profile after the
        // signup trigger already created the row, leaving a trigger-default
        // profile (role user, no branch) alongside a successful sign-in
        // account. Finish assigning the role/branch the manager requested.
        const freshUsers = await fetchUsers();
        let matched =
          freshUsers.find((u) => (u.email ?? "").trim().toLowerCase() === email) ?? null;
        if (!matched) {
          const profile = await findProfileByEmail(email);
          if (profile && profile.role !== "manager") matched = profile;
        }
        const isTriggerPlaceholder =
          !!matched &&
          matched.role === "user" &&
          matched.branch_id === null &&
          (matched.name ?? "").trim() === name;

        if (matched && isTriggerPlaceholder) {
          let assignmentError: string | null = null;
          const targetBranch = newRole === "manager" ? null : newBranch;
          if (targetBranch && targetBranch !== matched.branch_id) {
            const { error } = await db.rpc("update_user_branch", {
              p_user_id: matched.id,
              p_branch_id: targetBranch,
            });
            if (error) assignmentError = error.message;
          }
          if (!assignmentError && newRole !== matched.role) {
            const { error } = await db.rpc("update_user_role", {
              p_user_id: matched.id,
              p_new_role: newRole,
            });
            if (error) assignmentError = error.message;
          }
          await fetchUsers();
          if (!assignmentError) {
            toast.success("User created successfully");
            resetCreateForm();
            focusExistingUser(matched.id);
            return;
          }
          const message = `The user account was created, but role/branch assignment failed: ${assignmentError}. Update it directly in the list.`;
          setFormError(message);
          setHighlightUserId(matched.id);
          toast.error(message);
          return;
        }

        const message = matched
          ? "The user account was created, but its profile could not be verified automatically. Review and update its role and branch in the list."
          : "A database conflict prevented profile verification. Check the refreshed user list before retrying.";
        setRestoreId(null);
        setFormError(message);
        setHighlightUserId(matched && matched.role !== "manager" ? matched.id : null);
        toast.error(message);
        return;
      }

      if (!result.ok || result.error) {
        const message = result.error || `HTTP ${result.status}`;
        setFormError(message);
        toast.error(message);
        // Refresh in case a partial change was made server-side.
        await fetchUsers();
        return;
      }

      if (!result.success || !result.user_id) {
        throw new Error("The server did not verify the account. Refresh the list before retrying.");
      }
      if (restoreId && (!result.repaired || result.user_id !== restoreId)) {
        throw new Error(
          "Profile restoration could not be verified. Refresh the list before retrying.",
        );
      }
      toast.success(result.repaired ? "User profile restored" : "User created successfully");
      setAddOpen(false);
      resetCreateForm();
      await fetchUsers();
      focusExistingUser(result.user_id);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to create user";
      setFormError(message);
      toast.error(message);
      await fetchUsers();
    } finally {
      setCreating(false);
    }
  };

  const getBranchName = (branchId: string | null) => {
    if (!branchId) return "—";
    return branches.find((b) => b.id === branchId)?.name ?? "Unknown";
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <PageTitle icon={<Users className="h-7 w-7 text-primary" />}>
            User & Branch <span className="text-gradient">Management</span>
          </PageTitle>
          <Dialog
            open={addOpen}
            onOpenChange={(open) => {
              if (creating) return;
              setAddOpen(open);
              resetCreateForm();
              setHighlightUserId(null);
              setFormError(null);
              if (open) void fetchUsers();
            }}
          >
            <DialogTrigger asChild>
              <Button className="gap-2">
                <UserPlus className="h-4 w-4" />
                Add User
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <UserPlus className="h-5 w-5" />
                  {restoreId ? "Restore User Profile" : "Create New User"}
                </DialogTitle>
              </DialogHeader>
              <fieldset disabled={creating} className="space-y-4 mt-4">
                <div className="space-y-2">
                  <Label htmlFor="name">Full Name</Label>
                  <Input
                    id="name"
                    placeholder="e.g. John Smith"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="e.g. john@example.com"
                    readOnly={!!restoreId || creating}
                    value={newEmail}
                    onChange={(e) => {
                      setNewEmail(e.target.value);
                      setHighlightUserId(null);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
                {restoreId ? (
                  <p role="status" className="rounded-md bg-muted p-3 text-sm">
                    This email still has a sign-in account in Supabase Authentication, but its
                    application profile was deleted. Confirm the name, role and branch, then click
                    <strong> Restore Profile </strong>
                    below to finish. The existing password stays unchanged. To create a brand-new
                    account with a new password, delete the user under Authentication → Users first.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <Label htmlFor="password">Password</Label>
                    <Input
                      id="password"
                      type="password"
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={72}
                      placeholder="Minimum 6 characters"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                  </div>
                )}
                <div className="space-y-2">
                  <Label>Role</Label>
                  <Select value={newRole} onValueChange={setNewRole}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLES.map((r) => (
                        <SelectItem key={r.value} value={r.value}>
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {newRole === "manager" ? (
                  <p className="text-sm">Managers can switch branches and manage other users.</p>
                ) : (
                  <div className="space-y-2">
                    <Label>Branch</Label>
                    <Select value={newBranch} onValueChange={setNewBranch}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select branch" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none" disabled>
                          Select a branch
                        </SelectItem>
                        {branches.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {formError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
                  >
                    <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                    <div className="space-y-1">
                      <p>{formError}</p>
                      {highlightUserId && (
                        <button
                          type="button"
                          className="font-medium underline underline-offset-2"
                          onClick={() => focusExistingUser(highlightUserId)}
                        >
                          Show existing user in list
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <Button className="w-full" onClick={handleCreateUser} disabled={creating}>
                  {creating ? (
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  ) : (
                    <UserPlus className="h-4 w-4 mr-2" />
                  )}
                  {restoreId
                    ? creating
                      ? "Restoring..."
                      : "Restore Profile"
                    : creating
                      ? "Creating..."
                      : "Create User"}
                </Button>
              </fieldset>
            </DialogContent>
          </Dialog>
        </div>

        <Card className="p-6">
          <div className="flex items-center gap-2 mb-4">
            <ShieldCheck className="h-5 w-5 text-muted-foreground" />
            <h2 className="text-lg font-semibold">Team Members</h2>
            <Badge variant="secondary" className="ml-auto">
              {users.length} users
            </Badge>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Branch</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.map((u) => {
                    const roleBadge = getRoleBadge(u.role);
                    return (
                      <TableRow key={u.id} id={`user-row-${u.id}`}>
                        <TableCell className="font-medium">{u.name || "—"}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            <Mail className="h-3.5 w-3.5" />
                            {u.email || "—"}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Select
                            value={u.role}
                            onValueChange={(val) => handleRoleChange(u.id, val)}
                          >
                            <SelectTrigger className="w-[140px] h-8">
                              <SelectValue>
                                <Badge className={roleBadge.color}>{roleBadge.label}</Badge>
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              {ROLE_OPTIONS.map((r) => (
                                <SelectItem key={r.value} value={r.value}>
                                  {r.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          <Select
                            value={u.branch_id ?? "none"}
                            onValueChange={(val) => handleBranchChange(u.id, val)}
                          >
                            <SelectTrigger className="w-[200px] h-8">
                              <SelectValue>
                                <div className="flex items-center gap-1.5">
                                  <Building2 className="h-3.5 w-3.5" />
                                  {getBranchName(u.branch_id)}
                                </div>
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              {branches.map((b) => (
                                <SelectItem key={b.id} value={b.id}>
                                  {b.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
