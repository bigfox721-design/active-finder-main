import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useIncomingHistory,
  useIncomingLifecycle,
  useIncomingOrderLines,
  useIncomingCatalog,
} from "@/hooks/useIncomingProductionOrders";
import type { IncomingCustomer, IncomingOrder, IncomingOrderItem } from "@/lib/incoming-po";
import { Link, useNavigate } from "@/lib/router-shim";

type Line = {
  id?: string;
  product_id: string | null;
  sub_product_id: string | null;
  quantity: string;
  unit: string;
  unit_price: string;
  raw_description?: string;
};

const editable = (line: IncomingOrderItem): Line => ({
  id: line.id,
  product_id: line.product_id,
  sub_product_id: line.sub_product_id,
  quantity: String(line.quantity ?? ""),
  unit: line.unit ?? "",
  unit_price: String(line.unit_price),
});

type Props = { order: IncomingOrder; customers: IncomingCustomer[]; canManage: boolean };

export function IncomingPoLifecycle({ order, customers, canManage }: Props) {
  const navigate = useNavigate();
  const lines = useIncomingOrderLines(order.id);
  const history = useIncomingHistory(order.id);
  const [dialog, setDialog] = useState<"edit" | "reject" | null>(null);
  const [reason, setReason] = useState("");
  const [snapshot, setSnapshot] = useState(order);
  const mutation = useIncomingLifecycle(snapshot);
  const [items, setItems] = useState<Line[]>([]);
  const [header, setHeader] = useState({
    customer_id: order.customer_id,
    po_number: order.po_number ?? "",
    po_date: order.po_date ?? "",
    required_delivery_date: order.required_delivery_date ?? "",
    notes: order.notes ?? "",
    tax_total: String(order.tax_total),
  });
  const catalog = useIncomingCatalog(order.branch_id);
  const open = (mode: "edit" | "reject") => {
    setSnapshot(order);
    setHeader({
      customer_id: order.customer_id,
      po_number: order.po_number ?? "",
      po_date: order.po_date ?? "",
      required_delivery_date: order.required_delivery_date ?? "",
      notes: order.notes ?? "",
      tax_total: String(order.tax_total),
    });
    setItems((lines.data ?? []).map(editable));
    setReason("");
    setDialog(mode);
  };
  const changeLine = (index: number, patch: Partial<Line>) =>
    setItems((old) => old.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  const submit = async (action: "edit" | "reject" | "revise") => {
    try {
      const id = await mutation.mutateAsync(
        action === "edit"
          ? { action, header, items }
          : action === "reject"
            ? { action, reason }
            : { action },
      );
      setDialog(null);
      if (id) navigate("/incoming-production-orders/" + id);
      toast.success(
        action === "edit"
          ? "Draft saved"
          : action === "reject"
            ? "Order rejected"
            : "Draft revision created",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update this order.");
    }
  };
  const productName = (id: string | null) => catalog.data?.products.find((p) => p.id === id)?.name;
  return (
    <div className="mt-4 space-y-3 text-sm">
      {order.revision_source_id && (
        <Link
          className="text-primary underline"
          to={"/incoming-production-orders/" + order.revision_source_id}
        >
          Revision {order.revision_no} · View source order
        </Link>
      )}
      {order.baseline_file_name && (
        <p className="text-muted-foreground">Baseline PDF · {order.baseline_file_name}</p>
      )}
      {order.rejection_reason && <p className="text-destructive">{order.rejection_reason}</p>}
      {lines.error ? (
        <p role="alert">Could not load order items.</p>
      ) : (
        lines.data?.map((line) => (
          <p key={line.id}>
            {line.raw_description || productName(line.product_id) || "Item " + line.line_no} ·{" "}
            {line.quantity ?? "—"} {line.unit} × {line.unit_price}
          </p>
        ))
      )}
      {canManage && order.status === "draft" && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!lines.data || !catalog.data || mutation.isPending}
            onClick={() => open("edit")}
          >
            Edit draft
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={mutation.isPending}
            onClick={() => open("reject")}
          >
            Reject order
          </Button>
        </div>
      )}
      {canManage && order.status === "confirmed" && (
        <Button size="sm" disabled={mutation.isPending} onClick={() => submit("revise")}>
          Create revision
        </Button>
      )}
      <details>
        <summary className="cursor-pointer">Order history</summary>
        {history.error && <p role="alert">Could not load order history.</p>}
        {history.data?.map((entry) => (
          <p key={entry.id} className="mt-2 text-xs text-muted-foreground">
            {new Date(entry.created_at).toLocaleString()} ·{" "}
            {entry.action.replace(/^incoming_po_/, "").replaceAll("_", " ")} · {entry.actor_role}
            {entry.reason && " · " + entry.reason}
          </p>
        ))}
      </details>
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) setDialog(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{dialog === "edit" ? "Edit draft" : "Reject order"}</DialogTitle>
            <DialogDescription>
              {dialog === "edit"
                ? "Update order details and line items. The attached PDF stays on this order."
                : "Rejection is final. The order and PDF remain available for viewing."}
            </DialogDescription>
          </DialogHeader>
          {dialog === "edit" ? (
            <>
              <label>
                Customer
                <select
                  className="w-full rounded-md border bg-background p-2"
                  value={header.customer_id ?? ""}
                  onChange={(e) => setHeader({ ...header, customer_id: e.target.value || null })}
                >
                  <option value="">No customer</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  ["po_number", "po_date", "required_delivery_date", "tax_total", "notes"] as const
                ).map((key) => (
                  <label key={key}>
                    {
                      {
                        po_number: "Customer PO number",
                        po_date: "PO date",
                        required_delivery_date: "Required delivery",
                        tax_total: "Tax total",
                        notes: "Notes",
                      }[key]
                    }
                    <Input
                      type={key.endsWith("date") ? "date" : "text"}
                      value={header[key]}
                      onChange={(e) => setHeader({ ...header, [key]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
              {items.map((line, index) => (
                <div key={line.id ?? index} className="space-y-2 rounded-md border p-3">
                  <p>
                    {lines.data?.find((row) => row.id === line.id)?.raw_description ||
                      "Item " + (index + 1)}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <select
                      aria-label="Product"
                      className="rounded-md border bg-background p-2"
                      value={line.product_id ?? ""}
                      onChange={(e) =>
                        changeLine(index, {
                          product_id: e.target.value || null,
                          sub_product_id: null,
                        })
                      }
                    >
                      <option value="">Unmatched product</option>
                      {catalog.data?.products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Sub-product"
                      className="rounded-md border bg-background p-2"
                      value={line.sub_product_id ?? ""}
                      onChange={(e) =>
                        changeLine(index, { sub_product_id: e.target.value || null })
                      }
                    >
                      <option value="">No sub-product</option>
                      {catalog.data?.subProducts
                        ?.filter((s) => s.product_id === line.product_id)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {(["quantity", "unit", "unit_price"] as const).map((field) => (
                      <label key={field}>
                        {field === "quantity"
                          ? "Quantity"
                          : field === "unit"
                            ? "Unit"
                            : "Unit price"}
                        <Input
                          value={line[field]}
                          onChange={(e) => changeLine(index, { [field]: e.target.value })}
                        />
                      </label>
                    ))}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setItems(items.filter((_, i) => i !== index))}
                  >
                    Remove item
                  </Button>
                </div>
              ))}
              <Button
                variant="outline"
                onClick={() =>
                  setItems([
                    ...items,
                    {
                      product_id: null,
                      sub_product_id: null,
                      quantity: "",
                      unit: "",
                      unit_price: "0",
                    },
                  ])
                }
              >
                Add item
              </Button>
            </>
          ) : (
            <label>
              Rejection reason
              <Input value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={mutation.isPending} onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              variant={dialog === "reject" ? "destructive" : "default"}
              disabled={mutation.isPending || (dialog === "reject" && !reason.trim())}
              onClick={() => submit(dialog === "edit" ? "edit" : "reject")}
            >
              {dialog === "edit" ? "Save draft" : "Confirm rejection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
