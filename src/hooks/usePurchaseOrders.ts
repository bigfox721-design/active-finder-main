import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { SupabaseClient } from "@supabase/supabase-js";
const db = supabase as unknown as SupabaseClient;
export type PurchaseOrderItemRow = {
  received_qty?: number;
  purchase_request_id?: string | null;
  id: string;
  purchase_order_id: string;
  raw_material_id: string;
  quantity: number;
  unit: string | null;
  stock_posted_at: string | null;
  raw_material?: { name: string; unit?: string | null } | null;
};

export type PurchaseOrderRow = {
  id: string;
  po_number: string;
  branch_id: string;
  supplier_id: string;
  raw_material_id: string | null;
  quantity: number | null;
  unit: string | null;
  expected_delivery_date: string | null;
  notes: string | null;
  status: string;
  total_amount: number | null;
  received_qty: number | null;
  stock_posted_at?: string | null;
  created_at: string;
  updated_at?: string | null;
  supplier?: { name: string; contact_person?: string | null; phone?: string | null } | null;
  raw_material?: { name: string; unit?: string | null } | null;
  items?: PurchaseOrderItemRow[] | null;
};

export type PurchaseBillRow = {
  voided_at?: string | null;
  id: string;
  branch_id: string;
  purchase_order_id: string;
  supplier_id: string;
  raw_material_id: string | null;
  supplier_invoice_number: string | null;
  supplier_invoice_date: string | null;
  invoice_amount: number | null;
  total_amount: number | null;
  invoice_document_url: string | null;
  notes: string | null;
  status: string | null;
  created_at: string;
};

export const getOrderItems = (po: PurchaseOrderRow): PurchaseOrderItemRow[] => {
  if (!po.raw_material_id)
    return (po.items ?? []).map((item) => {
      if (item.received_qty != null) return item;
      return item.stock_posted_at || po.stock_posted_at || po.status === "fully_received"
        ? { ...item, received_qty: item.quantity }
        : item;
    });
  const items = (po.items ?? [])
    .slice()
    .sort((a, b) => (a.raw_material?.name ?? "").localeCompare(b.raw_material?.name ?? ""));
  if (items.length > 0) return items.map((i) => ({ ...i, received_qty: po.received_qty ?? 0 }));
  if (po.raw_material_id) {
    return [
      {
        id: `legacy-${po.id}`,
        received_qty: po.received_qty ?? 0,
        purchase_order_id: po.id,
        raw_material_id: po.raw_material_id,
        quantity: Number(po.quantity ?? 0),
        unit: po.unit ?? po.raw_material?.unit ?? "pcs",
        stock_posted_at: po.stock_posted_at ?? null,
        raw_material: po.raw_material ?? null,
      },
    ];
  }
  return [];
};

export async function allRows<T>(
  page: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
) {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + 499);
    if (error) throw error;
    if (!data?.length) return rows;
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}
export function usePurchaseOrders(branchId: string | null | undefined) {
  const ordersQuery = useQuery({
    queryKey: ["purchase_orders", "items", branchId],
    enabled: !!branchId,
    queryFn: () =>
      allRows((start, end) =>
        db
          .from("purchase_orders")
          .select(
            "*, supplier:suppliers(name, contact_person, phone), raw_material:raw_materials(name, unit), items:purchase_order_items(*,raw_material:raw_materials(name,unit))",
          )
          .eq("branch_id", branchId!)
          .order("created_at", { ascending: false })
          .order("id")
          .range(start, end),
      ) as Promise<PurchaseOrderRow[]>,
  });

  const orders = useMemo(() => ordersQuery.data ?? [], [ordersQuery.data]);

  const billsQuery = useQuery({
    queryKey: ["purchase_bills", "order", branchId],
    enabled: !!branchId,
    queryFn: () =>
      allRows((start, end) =>
        db
          .from("purchase_bills")
          .select("*")
          .eq("branch_id", branchId!)
          .order("created_at", { ascending: false })
          .order("id")
          .range(start, end),
      ) as Promise<PurchaseBillRow[]>,
  });

  const orderBillByPo = useMemo(() => {
    const map = new Map<string, PurchaseBillRow>();
    (billsQuery.data ?? []).forEach((bill) => {
      if (bill.raw_material_id != null) return;
      if (!map.has(bill.purchase_order_id)) map.set(bill.purchase_order_id, bill);
    });
    return map;
  }, [billsQuery.data]);

  return { ordersQuery, orders, billsQuery, orderBillByPo };
}
