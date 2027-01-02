import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useBranch } from "@/hooks/useBranch";
import { todayISO } from "@/lib/format";
import { Loader2, Clock, CheckCircle2, AlertTriangle, Package, Truck } from "lucide-react";

type ProductionStatusRow = {
  product_id: string;
  product_name: string;
  status: string;
  total_produced: number;
  total_passed: number;
  total_rejected: number;
  in_stock: number;
};

const STATUS_CONFIG: Record<
  string,
  { label: string; color: string; icon: React.ElementType; bgColor: string }
> = {
  pending: {
    label: "Pending",
    color: "text-gray-500",
    icon: Clock,
    bgColor: "bg-gray-500/10",
  },
  in_progress: {
    label: "In Progress",
    color: "text-blue-500",
    icon: Loader2,
    bgColor: "bg-blue-500/10",
  },
  completed: {
    label: "Completed",
    color: "text-green-500",
    icon: CheckCircle2,
    bgColor: "bg-green-500/10",
  },
  qc_pending: {
    label: "QC Pending",
    color: "text-yellow-500",
    icon: AlertTriangle,
    bgColor: "bg-yellow-500/10",
  },
  qc_passed: {
    label: "QC Passed",
    color: "text-green-500",
    icon: CheckCircle2,
    bgColor: "bg-green-500/10",
  },
  qc_rejected: {
    label: "QC Rejected",
    color: "text-red-500",
    icon: AlertTriangle,
    bgColor: "bg-red-500/10",
  },
  in_stock: {
    label: "In Stock",
    color: "text-primary",
    icon: Package,
    bgColor: "bg-primary/10",
  },
};

const STATUS_FLOW = ["pending", "in_progress", "completed", "qc_pending", "qc_passed", "in_stock"];

export function ProductionStatus({ date }: { date?: string }) {
  const { branchId } = useBranch();
  const targetDate = date ?? todayISO();

  const { data: statuses = [], isLoading } = useQuery({
    queryKey: ["production_status", branchId, targetDate],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as SupabaseClient).rpc("get_production_status_summary", {
        p_date: targetDate,
      });
      if (error) throw error;
      return (data ?? []) as ProductionStatusRow[];
    },
  });

  const stats = useMemo(() => {
    const total = statuses.length;
    const byStatus: Record<string, number> = {};
    for (const s of statuses) {
      byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
    }
    return { total, byStatus };
  }, [statuses]);

  if (isLoading) {
    return (
      <Card className="p-5 glass">
        <div className="flex items-center justify-center py-6">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
        </div>
      </Card>
    );
  }

  if (statuses.length === 0) {
    return null;
  }

  return (
    <Card className="p-5 glass">
      <h3 className="text-sm font-semibold mb-4">Production Status — {targetDate}</h3>

      {/* Status summary bar */}
      <div className="flex flex-wrap gap-2 mb-4">
        {STATUS_FLOW.map((st) => {
          const config = STATUS_CONFIG[st];
          const Icon = config.icon;
          const count = stats.byStatus[st] ?? 0;
          if (count === 0) return null;
          return (
            <Badge key={st} variant="outline" className={`${config.bgColor} ${config.color} gap-1`}>
              <Icon className="h-3 w-3" />
              {config.label}: {count}
            </Badge>
          );
        })}
      </div>

      {/* Product list */}
      <div className="space-y-2">
        {statuses.map((s) => {
          const config = STATUS_CONFIG[s.status] ?? STATUS_CONFIG.pending;
          const Icon = config.icon;
          const currentStep = STATUS_FLOW.indexOf(s.status);
          return (
            <div
              key={s.product_id}
              className="flex items-center gap-3 p-2 rounded-lg bg-secondary/30"
            >
              <div
                className={`h-8 w-8 rounded-lg ${config.bgColor} grid place-items-center shrink-0`}
              >
                <Icon className={`h-4 w-4 ${config.color}`} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{s.product_name}</p>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>Produced: {s.total_produced}</span>
                  {s.total_passed > 0 && <span>Passed: {s.total_passed}</span>}
                  {s.in_stock > 0 && <span>Stock: {s.in_stock}</span>}
                </div>
              </div>

              {/* Progress dots */}
              <div className="flex items-center gap-1">
                {STATUS_FLOW.map((st, i) => (
                  <div
                    key={st}
                    className={`h-2 w-2 rounded-full ${
                      i <= currentStep ? "bg-primary" : "bg-muted"
                    }`}
                  />
                ))}
              </div>

              <Badge variant="outline" className={`${config.bgColor} ${config.color} shrink-0`}>
                {config.label}
              </Badge>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
