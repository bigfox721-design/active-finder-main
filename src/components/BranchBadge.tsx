import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Building2 } from "lucide-react";

export const BranchBadge = () => {
  const { user } = useAuth();

  const { data: profile } = useQuery({
    queryKey: ["user-branch", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase.from("users").select("branch_id").eq("id", user!.id).single();
      return data;
    },
  });

  const { data: branches = [] } = useQuery({
    queryKey: ["branches"],
    queryFn: async () => {
      const { data } = await supabase.from("branches").select("*").order("name");
      return data ?? [];
    },
  });

  const branch = branches.find((b) => b.id === profile?.branch_id);
  if (!branch) return null;

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-green-100 text-green-800">
      <Building2 className="h-3.5 w-3.5" />
      {branch.name}
    </span>
  );
};
