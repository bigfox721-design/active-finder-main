import type { AccessoryInventory, InventoryItem } from "../hooks/useInventory";
import type { StockEntry } from "../hooks/useStockEntries";

type Named = { id: string; name: string };
type Production = {
  product_id: string;
  entry_date: string;
  product?: { name: string } | null;
  target_qty: number;
  completed_qty: number;
};
export type StockCell = { plan: number; actual: number };
type Item = {
  id: string;
  name: string;
  type: "Product" | "Accessory";
  stock: number | null;
  fallback: StockCell;
  byDate: Map<string, StockCell>;
};
type Sources = {
  products: Named[];
  accessories: Named[];
  entries: Production[];
  inventory: Pick<
    InventoryItem,
    "id" | "product_id" | "product_name" | "plan_qty" | "actual_complete_qty" | "quantity"
  >[];
  accessoryInv: Pick<
    AccessoryInventory,
    "accessory_id" | "plan_qty" | "actual_complete_qty" | "stock_qty"
  >[];
  stockEntries: Pick<
    StockEntry,
    "entry_date" | "category" | "product_id" | "accessory_id" | "plan_qty" | "actual_complete_qty"
  >[];
};

export function tvStockRows(sources: Sources, today: string) {
  const names = new Map(sources.products.map((p) => [p.id, p.name]));
  const accessoryNames = new Map(sources.accessories.map((a) => [a.id, a.name]));
  const items = new Map<string, Item>();
  function ensure(type: Item["type"], id: string, label?: string | null) {
    const key = type + ":" + id;
    const catalog = type === "Product" ? names : accessoryNames;
    const name = catalog.get(id)?.trim() || label?.trim();
    const item: Item = items.get(key) ?? {
      id: key,
      type,
      name: name || "Unnamed " + type.toLowerCase(),
      stock: null,
      fallback: { plan: 0, actual: 0 },
      byDate: new Map(),
    };
    if (name) item.name = name;
    items.set(key, item);
    return item;
  }
  for (const row of sources.inventory) {
    const item = ensure("Product", row.product_id ?? row.id, row.product_name);
    item.stock = row.quantity;
    item.fallback = { plan: row.plan_qty, actual: row.actual_complete_qty };
  }
  for (const row of sources.accessoryInv) {
    const item = ensure("Accessory", row.accessory_id);
    item.stock = row.stock_qty;
    item.fallback = { plan: row.plan_qty, actual: row.actual_complete_qty };
  }
  // Manual entries fill gaps. Production is authoritative for matching product days.
  for (const row of sources.stockEntries) {
    const product = row.category === "product";
    const id = product ? row.product_id : row.accessory_id;
    if (id)
      ensure(product ? "Product" : "Accessory", id).byDate.set(row.entry_date, {
        plan: row.plan_qty,
        actual: row.actual_complete_qty,
      });
  }
  for (const row of sources.entries) {
    ensure("Product", row.product_id, row.product?.name).byDate.set(row.entry_date, {
      plan: row.target_qty,
      actual: row.completed_qty,
    });
  }
  const sorted = [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
  const [year, month, day] = today.split("-").map(Number);
  const count = new Date(year, month, 0).getDate();
  const monthly = sorted.map((item) => {
    const cells = Array.from(
      { length: count },
      (_, i) => item.byDate.get(today.slice(0, 8) + String(i + 1).padStart(2, "0")) ?? null,
    );
    const totals = cells.reduce<StockCell>(
      (sum, c) => ({ plan: sum.plan + (c?.plan ?? 0), actual: sum.actual + (c?.actual ?? 0) }),
      item.byDate.size ? { plan: 0, actual: 0 } : item.fallback,
    );
    return {
      id: item.id,
      name: item.name,
      cells,
      totalPlan: totals.plan,
      totalActual: totals.actual,
      totalStock: item.stock,
    };
  });
  const daily = sorted.flatMap((item, i) => {
    const todayCell = monthly[i].cells[day - 1];
    if (!todayCell && item.stock === null) return [];
    const values = todayCell ?? (item.byDate.size ? { plan: 0, actual: 0 } : item.fallback);
    return [{ id: item.id, name: item.name, type: item.type, stock: item.stock, ...values }];
  });
  return { daily, monthly };
}
export type TvStockRows = ReturnType<typeof tvStockRows>;
