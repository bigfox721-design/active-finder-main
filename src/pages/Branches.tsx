import { useState } from "react";
import { PageHeading } from "@/components/PageHeading";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBranch, type Branch } from "@/hooks/useBranch";
import { supabase } from "@/integrations/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { GitBranch, Plus, Trash2, Loader2, Pencil, Check, X } from "lucide-react";
import { useRole } from "@/hooks/useRole";
import { useCreateActivityLog } from "@/hooks/useActivityLog";

/**
 * Branch deletion is intentionally restricted while incoming production orders
 * or their append-only audit history still reference the branch. Translate the
 * raw Postgres FK violation into something the user can act on.
 */
function describeBranchDeleteError(error: {
  code?: string;
  message?: string;
  details?: string;
}): string {
  if (error.code !== "23503") {
    return error.message ?? "Could not delete branch";
  }
  const text = `${error.details ?? ""} ${error.message ?? ""}`;
  if (
    text.includes("incoming_production_orders") ||
    text.includes("incoming_production_order_audit")
  ) {
    return "This branch has Incoming Production Order history, which is retained permanently. It cannot be permanently deleted; archive the branch instead.";
  }
  return "This branch is still referenced by other records and cannot be deleted. Remove those records first, or archive the branch.";
}

export default function Branches() {
  const { branches } = useBranch();
  const qc = useQueryClient();
  const { role } = useRole();
  const logActivity = useCreateActivityLog();
  const [newBranch, setNewBranch] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [busy, setBusy] = useState(false);

  const refreshBranches = () => qc.invalidateQueries({ queryKey: ["branches"] });

  const addBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (role?.role !== "manager") return toast.error("Only managers can add branches.");
    const trimmed = newBranch.trim();
    if (trimmed.length < 2) return toast.error("Branch name too short");
    if (trimmed.length > 60) return toast.error("Branch name too long");
    setBusy(true);
    const { error } = await (supabase as any).from("branches").insert({ name: trimmed });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(`Added ${trimmed}`);
    logActivity.mutate({
      action: "branch_created",
      description: `Branch "${trimmed}" created`,
    });
    setNewBranch("");
    refreshBranches();
  };

  const startEdit = (b: Branch) => {
    setEditingId(b.id);
    setEditingName(b.name);
  };
  const cancelEdit = () => {
    setEditingId(null);
    setEditingName("");
  };

  const saveEdit = async (id: string) => {
    if (role?.role !== "manager") return toast.error("Only managers can edit branches.");
    const trimmed = editingName.trim();
    if (trimmed.length < 2) return toast.error("Branch name too short");
    if (trimmed.length > 60) return toast.error("Branch name too long");
    const old = branches.find((b) => b.id === id)?.name ?? "";
    setBusy(true);
    const { error } = await (supabase as any)
      .from("branches")
      .update({ name: trimmed })
      .eq("id", id);
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Branch renamed");
    logActivity.mutate({
      action: "branch_renamed",
      description: `Branch renamed from "${old}" to "${trimmed}"`,
    });
    cancelEdit();
    refreshBranches();
  };

  const removeBranch = async (id: string) => {
    if (role?.role !== "manager") return toast.error("Only managers can delete branches.");
    if (
      !confirm(
        "Delete this branch? Related products and entries will also be removed. " +
          "Branches with Incoming Production Order history cannot be permanently deleted.",
      )
    )
      return;
    const name = branches.find((b) => b.id === id)?.name ?? "Unknown";
    const { error } = await (supabase as any).from("branches").delete().eq("id", id);
    if (error) return toast.error(describeBranchDeleteError(error), { duration: 8000 });
    toast.success("Branch deleted");
    logActivity.mutate({
      action: "branch_deleted",
      description: `Branch "${name}" deleted`,
    });
    refreshBranches();
  };

  return (
    <AppShell>
      <PageHeading className="mb-6" icon={<GitBranch />}>
        <h1 className="font-display text-3xl font-bold tracking-tight mb-1">
          Branches <span className="text-gradient">Management</span>
        </h1>
        <p className="text-muted-foreground text-sm">
          Create, rename, and manage your branches.
        </p>
      </PageHeading>

      <Card className="glass rounded-2xl p-6">
        <form onSubmit={addBranch} className="flex gap-2 mb-4">
          <Input
            placeholder="e.g. Downtown Branch"
            value={newBranch}
            onChange={(e) => setNewBranch(e.target.value)}
            maxLength={60}
          />
          <Button
            type="submit"
            disabled={busy || role?.role !== "manager"}
            className="bg-gradient-primary text-primary-foreground"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <>
                <Plus className="h-4 w-4 mr-1" />
                Add
              </>
            )}
          </Button>
        </form>
        <ul className="space-y-2">
          {branches.map((b) => (
            <li
              key={b.id}
              className="flex items-center justify-between gap-2 p-3 rounded-lg bg-secondary/40"
            >
              {editingId === b.id ? (
                <>
                  <Input
                    autoFocus
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    maxLength={60}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveEdit(b.id);
                      if (e.key === "Escape") cancelEdit();
                    }}
                    className="h-9"
                  />
                  <div className="flex gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => saveEdit(b.id)}
                      disabled={busy || role?.role !== "manager"}
                    >
                      <Check className="h-4 w-4" />
                    </Button>
                    <Button size="icon" variant="ghost" onClick={cancelEdit}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <span className="font-medium">{b.name}</span>
                  <div className="flex gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => startEdit(b)}
                      disabled={role?.role !== "manager"}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => removeBranch(b.id)}
                      disabled={role?.role !== "manager"}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </>
              )}
            </li>
          ))}
          {!branches.length && (
            <p className="text-sm text-muted-foreground text-center py-6">No branches yet.</p>
          )}
        </ul>
      </Card>
    </AppShell>
  );
}
