import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { KpiCard } from "@/components/KpiCard";
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from "@/components/ui/table";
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
import styles from "./PurchaseRequest.module.css";
import { supabase } from "@/integrations/supabase/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNavigate } from "@tanstack/react-router";
import { useBranch } from "@/hooks/useBranch";
import {
  availableToOrder,
  committedQuantity,
  groupPurchaseRequests,
  purchaseRequestDay,
  purchaseRequestStatus,
  type Demand,
} from "@/lib/purchase-workflow";
import { allRows } from "@/hooks/usePurchaseOrders";
import {
  type LucideIcon,
  CircleDashed,
  Info,
  ShoppingCart,
  Loader2,
  CheckCircle2,
  Clock,
  Package,
  Plus,
} from "lucide-react";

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

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: LucideIcon }> = {
  pending: {
    label: "Pending",
    color: "bg-yellow-500/10 text-amber-400 light:text-amber-800",
    icon: Clock,
  },
  approved: {
    label: "Approved",
    color: "bg-blue-500/10 text-blue-400 light:text-blue-700",
    icon: CheckCircle2,
  },
  partial: {
    label: "Partial",
    color: "bg-orange-500/10 text-orange-400 light:text-orange-800",
    icon: CircleDashed,
  },
  purchased: {
    label: "Purchased",
    color: "bg-purple-500/10 text-purple-400 light:text-purple-700",
    icon: ShoppingCart,
  },
  received: {
    label: "Received",
    color: "bg-green-500/10 text-green-400 light:text-green-700",
    icon: Package,
  },
  cancelled: { label: "Cancelled", color: "bg-red-500/10 text-red-500", icon: Clock },
};

const PRIORITY_CONFIG: Record<string, string> = {
  low: "bg-gray-500",
  normal: "bg-blue-400",
  high: "bg-orange-500",
  urgent: "bg-red-500",
};

const sectionLabel = "text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground";
const summaryTones = {
  pending: "warning",
  approved: "accent",
  partial: "warning",
  purchased: "accent",
  received: "success",
} as const;
const sections = ["Pending", "Finished", "Cancelled"] as const;
const sectionStatuses = {
  Pending: ["pending", "approved", "partial"],
  Finished: ["purchased", "received"],
  Cancelled: ["cancelled"],
};

export default function PurchaseRequest() {
  const navigate = useNavigate();
  const { branchId } = useBranch();
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [section, setSection] = useState<(typeof sections)[number]>("Pending");

  const {
    data: rows = [],
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["purchase_requests", "list", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const rows = (await allRows((start, end) => {
        const query = db
          .from("purchase_requests")
          .select(
            "*, raw_material:raw_materials(name), product:products(name),orders:purchase_orders(status,quantity,received_qty)",
          )
          .eq("branch_id", branchId!)
          .order("created_at", { ascending: false });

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

  const { groups, stats } = useMemo(() => {
    const groups = groupPurchaseRequests(rows);
    const counts = { pending: 0, approved: 0, partial: 0, purchased: 0, received: 0 };
    for (const row of [...groups.Pending, ...groups.Finished]) {
      const status = purchaseRequestStatus(row);
      if (Object.hasOwn(counts, status)) counts[status as keyof typeof counts]++;
    }
    return { groups, stats: counts };
  }, [rows]);
  const requests = groups[section].filter(
    (row) => statusFilter === "all" || purchaseRequestStatus(row) === statusFilter,
  );

  return (
    <AppShell>
      <div className={styles.page}>
        <header>
          <p className={sectionLabel}>Materials &amp; procurement</p>
          <h1 className="mt-1.5 flex items-center gap-3 font-display text-3xl font-bold tracking-tight md:text-4xl">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
              <ShoppingCart className="size-5" aria-hidden="true" />
            </span>
            <span>
              Purchase{" "}
              <span className="text-gradient light:[--gradient-primary:linear-gradient(135deg,#08744d,#036481)]">
                Requests
              </span>
            </span>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage raw material purchase requests
          </p>
        </header>
        <div className={styles.summary}>
          {(Object.keys(summaryTones) as (keyof typeof summaryTones)[]).map((key) => {
            const { label, icon } = STATUS_CONFIG[key];
            return (
              <KpiCard
                key={key}
                icon={icon}
                value={isLoading || isError ? "\u2014" : stats[key]}
                label={key === "pending" ? "Pending approval" : label}
                tone={stats[key] ? summaryTones[key] : "default"}
              />
            );
          })}
        </div>
        <Card className="glass min-w-0 rounded-2xl p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Request progress" className="flex flex-wrap gap-2">
              {sections.map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={section === name}
                  className="rounded-full border px-3 py-1.5 text-xs text-muted-foreground aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary"
                  onClick={() => {
                    setSection(name);
                    setStatusFilter("all");
                  }}
                >
                  {name} {!isLoading && !isError && <strong>{groups[name].length}</strong>}
                </button>
              ))}
            </div>
            {section !== "Cancelled" && (
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger aria-label="Filter by status" className="h-9 w-40 text-sm">
                  <SelectValue placeholder="Filter by status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  {sectionStatuses[section].map((value) => (
                    <SelectItem key={value} value={value}>
                      {STATUS_CONFIG[value].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {section === "Finished" && (
            <p className="mb-3 text-xs text-muted-foreground">
              Fully ordered requests appear here, including those awaiting delivery.
            </p>
          )}
          {isError ? (
            <p className="border-t p-6 text-sm text-destructive" role="alert">
              Could not load requests for this branch.
            </p>
          ) : isLoading ? (
            <div className="flex justify-center border-t py-10" role="status">
              <Loader2 className="size-6 animate-spin text-primary" />
              <span className="sr-only">Loading requests</span>
            </div>
          ) : requests.length === 0 ? (
            <p className="border-t py-10 text-center text-sm text-muted-foreground">
              No {section.toLowerCase()} requests match the filters.
            </p>
          ) : (
            <Table className={styles.table} aria-label="Raw material purchase requests">
              <TableHeader>
                <TableRow>
                  <TableHead>Material / Product</TableHead>
                  {["Requested", "Received", "On order", "To order"].map((label) => (
                    <TableHead key={label} className={styles.quantity}>
                      {label}
                    </TableHead>
                  ))}
                  <TableHead>Week / Requester</TableHead>
                  <TableHead>Status / Priority</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {requests.map((req) => {
                  const statusConfig =
                    STATUS_CONFIG[purchaseRequestStatus(req)] ?? STATUS_CONFIG.pending;
                  const StatusIcon = statusConfig.icon;
                  const remaining = availableToOrder(req);
                  return (
                    <TableRow key={req.id}>
                      <TableCell>
                        <strong className="text-sm font-semibold">
                          {req.raw_material?.name ?? "Unknown"}
                        </strong>
                        <span className={styles.detail}>{req.product?.name ?? "\u2014"}</span>
                        <time className={styles.detail} dateTime={req.created_at}>
                          Requested {purchaseRequestDay(req.created_at)}
                        </time>
                      </TableCell>
                      <TableCell className={styles.quantity} data-label="Requested">
                        {req.quantity} <span>{req.unit}</span>
                      </TableCell>
                      <TableCell className={styles.quantity} data-label="Received">
                        {req.received_qty ?? 0} <span>{req.unit}</span>
                      </TableCell>
                      <TableCell className={styles.quantity} data-label="On order">
                        {committedQuantity(req)} <span>{req.unit}</span>
                      </TableCell>
                      <TableCell
                        className={styles.quantity + " font-semibold"}
                        data-label="To order"
                      >
                        {req.status === "cancelled" ? (
                          "\u2014"
                        ) : (
                          <>
                            {remaining} <span>{req.unit}</span>
                          </>
                        )}
                      </TableCell>
                      <TableCell>
                        <span>
                          {req.week_start} to {req.week_end}
                        </span>
                        <span className={styles.detail}>
                          By {req.requested_by_user?.name ?? "System"}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={
                            statusConfig.color +
                            " gap-1 rounded-full border-transparent px-2 py-1 font-medium"
                          }
                        >
                          <StatusIcon size={13} />
                          {statusConfig.label}
                        </Badge>
                        <div className={styles.detail}>
                          <span
                            className={
                              "mr-1 inline-block size-1.5 rounded-full " +
                              (PRIORITY_CONFIG[req.priority] ?? "bg-current")
                            }
                          />
                          <span className="capitalize">{req.priority}</span> priority
                        </div>
                      </TableCell>
                      <TableCell>
                        {["pending", "approved", "purchased"].includes(req.status) &&
                        remaining > 0 ? (
                          req.committed_qty == null ? (
                            <span className={styles.warning}>
                              <Info size={14} />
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
              </TableBody>
            </Table>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
