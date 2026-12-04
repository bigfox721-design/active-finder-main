import { useBranch } from "@/hooks/useBranch";
import { Building2 } from "lucide-react";

export const BranchBadge = () => {
  const { branchId, branches } = useBranch();

  const branch = branches.find((b) => b.id === branchId);
  if (!branch) return null;

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-green-100 text-green-800">
      <Building2 className="h-3.5 w-3.5" />
      {branch.name}
    </span>
  );
};
