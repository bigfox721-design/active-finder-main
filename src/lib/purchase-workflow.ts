export const LOW_STOCK_THRESHOLD = 10;
export type Demand = {
  quantity: number;
  received_qty: number | null;
  committed_qty?: number | string;
  orders?: { status: string; quantity: number | null; received_qty: number | null }[];
};
export function committedQuantity(request: Pick<Demand, "committed_qty" | "orders">) {
  if (request.committed_qty != null) return Number(request.committed_qty);
  return (request.orders ?? []).reduce(
    (sum, order) =>
      order.status === "cancelled" || order.status === "fully_received"
        ? sum
        : sum + Math.max(0, Number(order.quantity ?? 0) - Number(order.received_qty ?? 0)),
    0,
  );
}
export function availableToOrder(request: Demand) {
  return Math.max(
    0,
    request.quantity - Number(request.received_qty ?? 0) - committedQuantity(request),
  );
}
export function purchaseRequestStatus(request: Demand & { status: string }) {
  if (request.status !== "purchased") return request.status;
  const remaining = availableToOrder(request);
  return remaining > 0 && remaining < request.quantity ? "partial" : request.status;
}

const requestDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" });

export function purchaseRequestDay(createdAt: string) {
  return requestDay.format(new Date(createdAt));
}

export function groupPurchaseRequests<T extends Demand & { status: string }>(rows: T[]) {
  const groups: { Pending: T[]; Finished: T[]; Cancelled: T[] } = {
    Pending: [],
    Finished: [],
    Cancelled: [],
  };
  for (const row of rows) {
    if (row.status === "cancelled") groups.Cancelled.push(row);
    else if (row.status === "received" || availableToOrder(row) === 0) groups.Finished.push(row);
    else groups.Pending.push(row);
  }
  return groups;
}

export function stockPostingParams(
  poId: string,
  items: PurchaseLine[],
  lines: ReturnType<typeof receiptLines>,
) {
  if (!items.length || !lines.length) throw new Error("Enter the received quantities.");
  if (items.every((item) => item.received_qty != null)) return { p_po_id: poId, p_lines: lines };
  if (
    items.some((item) => item.received_qty != null) ||
    items.length !== lines.length ||
    items.some(
      (item) =>
        !lines.some(
          (line) =>
            line.item_id === item.id &&
            line.quantity === item.quantity &&
            line.expected_received === 0,
        ),
    )
  ) {
    throw new Error(
      "This database only supports complete deliveries. Leave this order open until the partial receipt update is installed.",
    );
  }
  return { p_po_id: poId };
}
export type PurchaseLine = {
  id: string;
  quantity: number;
  received_qty?: number;
  unit: string | null;
};
export function quantitySummary(lines: Pick<PurchaseLine, "quantity" | "unit">[]) {
  const units = new Map<string, number>();
  for (const line of lines) {
    const unit = line.unit || "pcs";
    units.set(unit, (units.get(unit) ?? 0) + Number(line.quantity));
  }
  return Array.from(units, ([unit, qty]) => qty.toLocaleString("en-IN") + " " + unit).join(" · ");
}
export function receiptLines(items: PurchaseLine[], inputs: Record<string, string>) {
  return items.flatMap((item) => {
    const text = inputs[item.id]?.trim();
    if (!text || text === "0") return [];
    const quantity = Number(text);
    const received = item.received_qty ?? 0;
    if (
      !/^\d+$/.test(text) ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      quantity > item.quantity - received
    )
      throw new Error("Enter whole quantities within the outstanding balance.");
    return [{ item_id: item.id, quantity, expected_received: received }];
  });
}
export function purchaseStage(
  po: { status: string; raw_material_id: string | null; stock_posted_at?: string | null },
  billed: boolean,
): keyof typeof stageLabels {
  if (po.status === "cancelled") return "cancelled";
  if (po.status === "fully_received" || po.stock_posted_at) return "stock_updated";
  if (po.status === "partially_received") return "partial";
  if (po.raw_material_id) return po.status === "draft" ? "draft" : "in_progress";
  return billed ? "ready_for_stock" : "awaiting_bill";
}
export const stageLabels = {
  cancelled: "Cancelled",
  stock_updated: "Stock Updated",
  partial: "Partially Received",
  draft: "Draft (Legacy)",
  in_progress: "In Progress",
  ready_for_stock: "Ready for Stock",
  awaiting_bill: "Draft / Awaiting Bill",
};
