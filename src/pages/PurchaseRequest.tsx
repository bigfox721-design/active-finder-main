import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNavigate } from "@tanstack/react-router";
import { useBranch } from "@/hooks/useBranch";
import { availableToOrder, committedQuantity, type Demand } from "@/lib/purchase-workflow";
import { allRows } from "@/hooks/usePurchaseOrders";
import { ShoppingCart, Loader2, CheckCircle2, Clock, Package, Plus } from "lucide-react";

const db = supabase as unknown as SupabaseClient;

type PurchaseRequestRow = {
  id: string;
  branch_id: string;
  raw_material_id: string;
  product_id: string | null;
  quantity: number;
  unit: string;
  week_start: string;
  week_end: string;
  status: string;
  priority: string;
  notes: string | null;
  requested_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  purchased_at: string | null;
  received_at: string | null;
  received_qty: number;
  committed_qty?: number;
  orders?: Demand["orders"];
  created_at: string;
  raw_material?: { name: string } | null;
  product?: { name: string } | null;
  requested_by_user?: { name: string | null } | null;
  approved_by_user?: { name: string | null } | null;
};

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: React.ElementType }> = {
  pending: { label: "Pending", color: "bg-yellow-500/10 text-yellow-500", icon: Clock },
  approved: { label: "Approved", color: "bg-blue-500/10 text-blue-500", icon: CheckCircle2 },
  purchased: { label: "Purchased", color: "bg-purple-500/10 text-purple-500", icon: ShoppingCart },
  received: { label: "Received", color: "bg-green-500/10 text-green-500", icon: Package },
  cancelled: { label: "Cancelled", color: "bg-red-500/10 text-red-500", icon: Clock },
};

const PRIORITY_CONFIG: Record<string, string> = {
  low: "bg-gray-500/10 text-gray-500",
  normal: "bg-blue-500/10 text-blue-500",
  high: "bg-orange-500/10 text-orange-500",
  urgent: "bg-red-500/10 text-red-500",
};

export default function PurchaseRequest() {
  const navigate = useNavigate();
  const { branchId } = useBranch();
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const {
    data: requests = [],
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["purchase_requests", "list", branchId, statusFilter],
    enabled: !!branchId,
    queryFn: async () => {
      const rows = (await allRows((start, end) => {
        let query = db
          .from("purchase_requests")
          .select(
            "*, raw_material:raw_materials(name), product:products(name),orders:purchase_orders(status,quantity,received_qty)",
          )
          .eq("branch_id", branchId!)
          .order("created_at", { ascending: false });

        if (statusFilter !== "all") {
          query = query.eq("status", statusFilter);
        }

        return query.order("id").range(start, end);
      })) as unknown as PurchaseRequestRow[];

      // Fetch user display names for requested_by and approved_by
      const userIds = [
        ...new Set(
          rows.flatMap((r) => [r.requested_by, r.approved_by]).filter((id): id is string => !!id),
        ),
      ];

      if (userIds.length > 0) {
        const userNames = (
          await db.rpc("get_user_display_names", {
            p_ids: userIds,
          })
        )?.data as Array<{ id: string; name: string }> | null;
        const nameMap = new Map<string, string>();
        (userNames ?? []).forEach((u) => nameMap.set(u.id, u.name));

        rows.forEach((r) => {
          if (r.requested_by) {
            r.requested_by_user = { name: nameMap.get(r.requested_by) ?? null };
          }
          if (r.approved_by) {
            r.approved_by_user = { name: nameMap.get(r.approved_by) ?? null };
          }
        });
      }

      return rows;
    },
  });

  const stats = useMemo(() => {
    const pending = requests.filter((r) => r.status === "pending").length;
    const approved = requests.filter((r) => r.status === "approved").length;
    const purchased = requests.filter((r) => r.status === "purchased").length;
    const received = requests.filter((r) => r.status === "received").length;
    return { pending, approved, purchased, received };
  }, [requests]);

  return (
    <AppShell>
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
          <ShoppingCart className="h-5 w-5" />
        </div>
        <div>
          <PageTitle>
            Purchase <span className="text-gradient">Requests</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground">Manage raw material purchase requests</p>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-yellow-500/10 grid place-items-center">
              <Clock className="h-5 w-5 text-yellow-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.pending}</p>
              <p className="text-xs text-muted-foreground">Pending</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-blue-500/10 grid place-items-center">
              <CheckCircle2 className="h-5 w-5 text-blue-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.approved}</p>
              <p className="text-xs text-muted-foreground">Approved</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-purple-500/10 grid place-items-center">
              <ShoppingCart className="h-5 w-5 text-purple-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.purchased}</p>
              <p className="text-xs text-muted-foreground">Purchased</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-green-500/10 grid place-items-center">
              <Package className="h-5 w-5 text-green-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.received}</p>
              <p className="text-xs text-muted-foreground">Received</p>
            </div>
          </div>
        </Card>
      </div>

      {/* Filter */}
      <Card className="p-5 mb-6">
        <div className="flex items-center gap-4">
          <div className="w-48">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="purchased">Purchased</SelectItem>
                <SelectItem value="received">Received</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="text-sm text-muted-foreground">{requests.length} request(s)</div>
        </div>
      </Card>

      {/* Requests Table */}
      <Card className="p-5">
        <h2 className="text-base font-semibold mb-4">Purchase Requests</h2>

        {isError ? (
          <p role="alert">Could not load requests for this branch.</p>
        ) : isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Material</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">On order</TableHead>
                  <TableHead className="text-right">To order</TableHead>
                  <TableHead>Week</TableHead>
                  <TableHead>Priority</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Requested By</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {requests.map((req) => {
                  const statusConfig = STATUS_CONFIG[req.status] ?? STATUS_CONFIG.pending;
                  const StatusIcon = statusConfig.icon;
                  const remaining = availableToOrder(req);
                  return (
                    <TableRow key={req.id}>
                      <TableCell className="font-medium">
                        {req.raw_material?.name ?? "Unknown"}
                      </TableCell>
                      <TableCell>
                        {req.product?.name ?? <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="text-right">
                        {req.quantity} {req.unit}
                      </TableCell>
                      <TableCell className="text-right">
                        <span
                          className={
                            req.received_qty < req.quantity ? "text-orange-600" : "text-emerald-600"
                          }
                        >
                          {req.received_qty ?? 0} {req.unit}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        {committedQuantity(req)} {req.unit}
                      </TableCell>
                      <TableCell className="text-right">
                        {req.status === "cancelled" ? "—" : remaining + " " + req.unit}
                      </TableCell>
                      <TableCell className="text-sm">
                        {req.week_start} to {req.week_end}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={PRIORITY_CONFIG[req.priority] ?? ""}>
                          {req.priority}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={statusConfig.color}>
                          <StatusIcon className="h-3 w-3 mr-1" />
                          {statusConfig.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        {req.requested_by_user?.name ?? "System"}
                      </TableCell>
                      <TableCell className="text-right">
                        {["pending", "approved", "purchased"].includes(req.status) &&
                        remaining > 0 ? (
                          req.committed_qty == null ? (
                            <span className="text-xs text-muted-foreground">
                              Linking requires database update
                            </span>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() =>
                                navigate({ to: "/purchase-orders", search: { pr: req.id } })
                              }
                            >
                              <Plus className="h-3 w-3" />
                              Create PO
                            </Button>
                          )
                        ) : (
                          <span className="text-xs text-muted-foreground">-</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {requests.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={11} className="text-center py-8 text-muted-foreground">
                      No purchase requests found.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>
    </AppShell>
  );
}
