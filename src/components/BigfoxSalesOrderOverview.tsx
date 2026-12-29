import { useId, useState } from "react";
import type { ReactNode } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  FileText,
  Loader2,
  Package,
  PackageCheck,
  PackageOpen,
  Receipt,
  ShieldCheck,
  Truck,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ProgressMilestones, QueryErrorNotice } from "@/components/BigfoxOrderWidgets";
import { formatDate, formatQty } from "@/lib/bigfox-format";
import type { ProgressMilestone, ProgressStatusTone } from "@/lib/bigfox-order-view";
import type { BigfoxSalesOrder } from "@/lib/bigfox-sales-order";
import { cn } from "@/lib/utils";

export type OverviewFulfilmentLine = {
  id: string;
  lineNo: number;
  label: string;
  ordered: number;
  invoiced: number;
  delivered: number;
  remaining: number;
};

export type SalesOrderDispatchRecord = {
  invoiceId: string;
  dispatchNo: string;
  dispatchDate: string;
  productName: string;
  quantity: number;
  invoiceNumber: string;
  statusLabel: string;
  statusTone: ProgressStatusTone;
  stages: [ProgressMilestone, ProgressMilestone, ProgressMilestone];
};

type OverviewProps = {
  orderStatus: BigfoxSalesOrder["status"];
  lines: OverviewFulfilmentLine[];
  totalOrdered: number;
  totalInvoiced: number;
  totalDelivered: number;
  totalRemaining: number;
  pendingDelivery: number;
  pendingTriplicateCount: number;
  dispatches: SalesOrderDispatchRecord[];
  linesLoading: boolean;
  linesError: unknown;
  dispatchesLoading: boolean;
  dispatchesError: unknown;
  canCreateInvoice: boolean;
  createInvoiceHint: string;
  onCreateInvoice: () => void;
  onOpenInvoice: (invoiceId: string) => void;
  onOpenLines: () => void;
  onOpenDispatch: () => void;
  onOpenTriplicate: () => void;
};

const DISPATCH_STATUS_TONES: Record<ProgressStatusTone, string> = {
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  active: "border-sky-500/30 bg-sky-500/10 text-sky-400",
  idle: "border-border/70 bg-muted/30 text-muted-foreground",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
};

const BANNER_TONES = {
  info: {
    box: "border-primary/25 bg-primary/[0.04]",
    icon: "border-primary/25 bg-primary/10 text-primary",
    button: "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 hover:text-primary",
  },
  warning: {
    box: "border-warning/30 bg-warning/[0.05]",
    icon: "border-warning/30 bg-warning/10 text-warning",
    button: "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20 hover:text-warning",
  },
  success: {
    box: "border-success/30 bg-success/[0.05]",
    icon: "border-success/30 bg-success/10 text-success",
    button: "border-success/40 bg-success/10 text-success hover:bg-success/20 hover:text-success",
  },
  danger: {
    box: "border-destructive/30 bg-destructive/[0.05]",
    icon: "border-destructive/30 bg-destructive/10 text-destructive",
    button:
      "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20 hover:text-destructive",
  },
  neutral: {
    box: "border-border/60 bg-muted/20",
    icon: "border-border/70 bg-muted/30 text-muted-foreground",
    button: "border-border/70 text-foreground hover:border-primary/50 hover:text-primary",
  },
} as const;

type ActionBanner = {
  tone: keyof typeof BANNER_TONES;
  icon: ReactNode;
  eyebrow: string;
  title: string;
  detail: string;
  actionLabel?: string;
  onAction?: () => void;
};

function DispatchPanel({
  dispatch,
  onOpenInvoice,
}: {
  dispatch: SalesOrderDispatchRecord;
  onOpenInvoice: (invoiceId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border bg-background/25 transition-colors",
        expanded ? "border-primary/35" : "border-border/60 hover:border-primary/25",
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
        className="group block w-full cursor-pointer p-3 text-left transition-colors hover:bg-primary/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60 sm:p-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                <Truck className="h-3 w-3" />
                {dispatch.dispatchNo}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {formatDate(dispatch.dispatchDate)}
              </span>
            </div>
            <p className="mt-1.5 break-words text-sm font-semibold leading-snug text-foreground">
              {dispatch.productName}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Receipt className="h-3 w-3" />
                <span>Invoice</span>
                <span className="font-mono font-medium text-foreground/90">
                  {dispatch.invoiceNumber}
                </span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Package className="h-3 w-3" />
                <span>Qty</span>
                <span className="font-semibold tabular-nums text-foreground">
                  {formatQty(dispatch.quantity)}
                </span>
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <Badge
              variant="outline"
              className={cn(
                "whitespace-nowrap text-[10px] font-semibold",
                DISPATCH_STATUS_TONES[dispatch.statusTone],
              )}
            >
              {dispatch.statusLabel}
            </Badge>
            <ChevronDown
              className={cn(
                "h-4 w-4 text-muted-foreground transition-transform duration-300 group-hover:text-primary",
                expanded && "rotate-180",
              )}
            />
          </div>
        </div>
      </button>

      <div
        id={panelId}
        aria-hidden={!expanded}
        className={cn(
          "grid transition-all duration-300 ease-out",
          expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="border-t border-border/50 bg-background/20 px-3 py-3 sm:px-4 sm:py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Dispatch progress
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tabIndex={expanded ? 0 : -1}
                className="h-7 border-border/60 px-2 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-primary"
                onClick={() => onOpenInvoice(dispatch.invoiceId)}
              >
                Open invoice
                <ArrowRight className="ml-1 h-3 w-3" />
              </Button>
            </div>
            <div className="mt-3">
              <ProgressMilestones stages={dispatch.stages} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function getActionBanner(input: {
  orderStatus: BigfoxSalesOrder["status"];
  totalOrdered: number;
  totalDelivered: number;
  totalRemaining: number;
  pendingDelivery: number;
  pendingTriplicateCount: number;
  canCreateInvoice: boolean;
  createInvoiceHint: string;
  onCreateInvoice: () => void;
  onOpenLines: () => void;
  onOpenDispatch: () => void;
  onOpenTriplicate: () => void;
}): ActionBanner {
  const {
    orderStatus,
    totalOrdered,
    totalDelivered,
    totalRemaining,
    pendingDelivery,
    pendingTriplicateCount,
    canCreateInvoice,
    createInvoiceHint,
    onCreateInvoice,
    onOpenLines,
    onOpenDispatch,
    onOpenTriplicate,
  } = input;

  if (orderStatus === "cancelled") {
    return {
      tone: "danger",
      icon: <AlertCircle className="h-4 w-4" />,
      eyebrow: "Order cancelled",
      title: "No further fulfilment actions are available",
      detail:
        "Existing invoices, dispatch records and documents remain available in the tabs below.",
    };
  }

  if (totalOrdered <= 0) {
    return {
      tone: "neutral",
      icon: <FileText className="h-4 w-4" />,
      eyebrow: "Next step",
      title: "Add products to begin fulfilment",
      detail: "Products define the quantities that can be invoiced and delivered.",
      actionLabel: "Open Product",
      onAction: onOpenLines,
    };
  }

  if (totalDelivered >= totalOrdered) {
    return {
      tone: "success",
      icon: <CheckCircle2 className="h-4 w-4" />,
      eyebrow: "Fulfilment complete",
      title: "All ordered units are confirmed delivered",
      detail: `${formatQty(totalDelivered)} of ${formatQty(totalOrdered)} units confirmed via sealed triplicate receipts.`,
      actionLabel: "View Dispatch & Invoices",
      onAction: onOpenDispatch,
    };
  }

  if (pendingTriplicateCount > 0) {
    return {
      tone: "warning",
      icon: <ShieldCheck className="h-4 w-4" />,
      eyebrow: "Next step",
      title: "Verify customer-sealed triplicate",
      detail: `${formatQty(pendingTriplicateCount)} active invoice${
        pendingTriplicateCount === 1 ? "" : "s"
      } awaiting sealed triplicate confirmation before delivery is confirmed.`,
      actionLabel: "Open Triplicate Verification",
      onAction: onOpenTriplicate,
    };
  }

  if (totalRemaining > 0) {
    return {
      tone: "info",
      icon: <Receipt className="h-4 w-4" />,
      eyebrow: "Next step",
      title: `Invoice the remaining ${formatQty(totalRemaining)} unit${
        totalRemaining === 1 ? "" : "s"
      }`,
      detail: canCreateInvoice
        ? "Create the next invoice against the remaining order quantity."
        : createInvoiceHint,
      actionLabel: canCreateInvoice ? "Create Invoice" : "Open Product",
      onAction: canCreateInvoice ? onCreateInvoice : onOpenLines,
    };
  }

  if (pendingDelivery > 0) {
    return {
      tone: "warning",
      icon: <ShieldCheck className="h-4 w-4" />,
      eyebrow: "Attention",
      title: `Confirm delivery for ${formatQty(pendingDelivery)} invoiced unit${
        pendingDelivery === 1 ? "" : "s"
      }`,
      detail: "Delivery is confirmed only after customer-sealed triplicate receipt verification.",
      actionLabel: "Open Triplicate Verification",
      onAction: onOpenTriplicate,
    };
  }

  return {
    tone: "success",
    icon: <CheckCircle2 className="h-4 w-4" />,
    eyebrow: "Up to date",
    title: "No immediate action required",
    detail: "Order, dispatch and confirmed delivery records are aligned.",
  };
}

export function BigfoxSalesOrderOverview({
  orderStatus,
  lines,
  totalOrdered,
  totalInvoiced,
  totalDelivered,
  totalRemaining,
  pendingDelivery,
  pendingTriplicateCount,
  dispatches,
  linesLoading,
  linesError,
  dispatchesLoading,
  dispatchesError,
  canCreateInvoice,
  createInvoiceHint,
  onCreateInvoice,
  onOpenInvoice,
  onOpenLines,
  onOpenDispatch,
  onOpenTriplicate,
}: OverviewProps) {
  const banner = getActionBanner({
    orderStatus,
    totalOrdered,
    totalDelivered,
    totalRemaining,
    pendingDelivery,
    pendingTriplicateCount,
    canCreateInvoice,
    createInvoiceHint,
    onCreateInvoice,
    onOpenLines,
    onOpenDispatch,
    onOpenTriplicate,
  });
  const bannerTone = BANNER_TONES[banner.tone];

  return (
    <div className="min-w-0 space-y-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)]">
        <Card className="glass h-full min-w-0 overflow-hidden">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 px-4 pb-3 pt-4 md:px-5 md:pt-5">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <PackageCheck className="h-4 w-4 text-primary" />
                Product Fulfilment
              </CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">
                Ordered, invoiced and delivered quantity by product.
              </p>
            </div>
            <Badge
              variant="outline"
              className="border-border/70 bg-muted/20 text-[10px] text-muted-foreground"
            >
              {lines.length} product{lines.length === 1 ? "" : "s"}
            </Badge>
          </CardHeader>
          <CardContent className="p-0">
            {linesLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : linesError ? (
              <div className="p-4">
                <QueryErrorNotice label="Could not load order lines." error={linesError} />
              </div>
            ) : lines.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                <PackageOpen className="h-8 w-8 text-muted-foreground/60" />
                <p className="text-sm text-muted-foreground">
                  No products have been recorded for this order yet.
                </p>
                <Button size="sm" variant="outline" onClick={onOpenLines}>
                  Open Product
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[440px] text-sm">
                  <thead className="bg-muted/25 text-[10px] uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Product</th>
                      <th className="whitespace-nowrap px-2 py-2 text-right font-medium">
                        Ordered
                      </th>
                      <th className="whitespace-nowrap px-2 py-2 text-right font-medium">
                        Invoiced
                      </th>
                      <th className="whitespace-nowrap px-2 py-2 text-right font-medium">
                        Delivered
                      </th>
                      <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                        Remaining
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr key={line.id} className="border-t border-border/40">
                        <td className="px-3 py-2.5">
                          <div className="flex items-start gap-1.5">
                            <span className="mt-0.5 text-[10px] tabular-nums text-muted-foreground">
                              {line.lineNo}.
                            </span>
                            <span className="text-[13px] font-medium leading-snug text-foreground">
                              {line.label}
                            </span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums text-foreground">
                          {formatQty(line.ordered)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5 text-right font-medium tabular-nums text-sky-400">
                          {formatQty(line.invoiced)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5 text-right font-medium tabular-nums text-success">
                          {formatQty(line.delivered)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums text-foreground">
                          {formatQty(line.remaining)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-muted/25">
                    <tr className="border-t border-border/50">
                      <td className="px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Total
                      </td>
                      <td className="px-2 py-2.5 text-right font-semibold tabular-nums text-foreground">
                        {formatQty(totalOrdered)}
                      </td>
                      <td className="px-2 py-2.5 text-right font-semibold tabular-nums text-sky-400">
                        {formatQty(totalInvoiced)}
                      </td>
                      <td className="px-2 py-2.5 text-right font-semibold tabular-nums text-success">
                        {formatQty(totalDelivered)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-foreground">
                        {formatQty(totalRemaining)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="glass h-full min-w-0 overflow-hidden border-primary/15">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 px-4 pb-3 pt-4 md:px-5 md:pt-5">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <Truck className="h-4 w-4 text-primary" />
                Dispatch Register
              </CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">
                Track each partial dispatch and its status.
              </p>
            </div>
            <Badge
              variant="outline"
              className="border-border/70 bg-muted/20 text-[10px] text-muted-foreground"
            >
              {dispatches.length} dispatch{dispatches.length === 1 ? "" : "es"}
            </Badge>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 md:px-5 md:pb-5">
            {dispatchesLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : dispatchesError ? (
              <QueryErrorNotice label="Could not load dispatch register." error={dispatchesError} />
            ) : dispatches.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border/60 bg-background/20 px-4 py-8 text-center">
                <Truck className="h-7 w-7 text-muted-foreground/50" />
                <p className="text-sm text-muted-foreground">
                  No dispatches have been created yet.
                </p>
                <p className="max-w-xs text-[11px] text-muted-foreground/80">
                  Each partial dispatch will appear here once its invoice is recorded.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {dispatches.map((dispatch) => (
                  <DispatchPanel
                    key={dispatch.invoiceId}
                    dispatch={dispatch}
                    onOpenInvoice={onOpenInvoice}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className={cn("overflow-hidden border", bannerTone.box)}>
        <CardContent className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <span
              className={cn(
                "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                bannerTone.icon,
              )}
            >
              {banner.icon}
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {banner.eyebrow}
              </p>
              <p className="mt-0.5 text-sm font-semibold text-foreground">{banner.title}</p>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                {banner.detail}
              </p>
            </div>
          </div>
          {banner.actionLabel && banner.onAction ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("h-8 shrink-0 self-start sm:self-center", bannerTone.button)}
              onClick={banner.onAction}
            >
              {banner.actionLabel}
              <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
