import type {
  BigfoxInvoiceDocument,
  BigfoxInvoiceDocumentType,
  BigfoxInvoiceReceipt,
  BigfoxSalesOrderInvoice,
} from "@/lib/bigfox-sales-order";

export const INVOICE_DOCUMENT_TYPES: BigfoxInvoiceDocumentType[] = [
  "original",
  "duplicate",
  "triplicate",
  "triplicate_sealed",
  "eway_bill",
];

export const INVOICE_DOCUMENT_LABELS: Record<BigfoxInvoiceDocumentType, string> = {
  original: "Original Invoice",
  duplicate: "Duplicate Invoice",
  triplicate: "Triplicate Invoice (initial)",
  triplicate_sealed: "Customer-Sealed Triplicate",
  eway_bill: "E-Way Bill",
};

export const INVOICE_DOCUMENT_SHORT: Record<BigfoxInvoiceDocumentType, string> = {
  original: "Original",
  duplicate: "Duplicate",
  triplicate: "Triplicate",
  triplicate_sealed: "Sealed triplicate",
  eway_bill: "E-Way Bill",
};

export const INVOICE_DOCUMENT_HINTS: Record<BigfoxInvoiceDocumentType, string> = {
  original: "Given to the customer.",
  duplicate: "Given to the customer.",
  triplicate: "Given to the customer; the returned sealed copy is uploaded separately.",
  triplicate_sealed:
    "Returned by the customer with their company seal. Required for delivery confirmation.",
  eway_bill: "Required only when the invoice amount is at or above the configured threshold.",
};

export function currentDocument(
  documents: BigfoxInvoiceDocument[],
  type: BigfoxInvoiceDocumentType,
): BigfoxInvoiceDocument | null {
  return (
    documents
      .filter((doc) => doc.document_type === type && doc.is_current)
      .sort((a, b) => b.version - a.version)[0] ?? null
  );
}

export function documentVersions(
  documents: BigfoxInvoiceDocument[],
  type: BigfoxInvoiceDocumentType,
): BigfoxInvoiceDocument[] {
  return documents
    .filter((doc) => doc.document_type === type)
    .sort((a, b) => b.version - a.version);
}

export type EwayState = "not_required" | "required" | "uploaded";

export function ewayState(
  invoice: BigfoxSalesOrderInvoice,
  documents: BigfoxInvoiceDocument[],
  threshold: number,
): EwayState {
  const uploaded = !!currentDocument(documents, "eway_bill");
  if (uploaded) return "uploaded";
  if (Number(invoice.total_amount) >= threshold) return "required";
  return "not_required";
}

export function ewayLabel(state: EwayState): string {
  switch (state) {
    case "uploaded":
      return "Uploaded";
    case "required":
      return "Required – Pending Upload";
    default:
      return "Not Required";
  }
}

export function ewayClass(state: EwayState): string {
  switch (state) {
    case "uploaded":
      return "bg-success/10 text-success border-success/30";
    case "required":
      return "bg-warning/10 text-warning border-warning/30";
    default:
      return "bg-muted/40 text-muted-foreground border-border";
  }
}

export function triplicateLabel(
  invoice: BigfoxSalesOrderInvoice,
  receipt: BigfoxInvoiceReceipt | null | undefined,
) {
  if (invoice.status === "cancelled") return "Invoice Cancelled";
  if (receipt && receipt.confirmed_qty < invoice.invoiced_qty)
    return "Partial delivery · " + (invoice.invoiced_qty - receipt.confirmed_qty) + " pending";
  if (receipt) return "Triplicate Received – Delivery Confirmed";
  return "Triplicate Pending – Delivery Not Confirmed";
}

export function triplicateClass(
  invoice: BigfoxSalesOrderInvoice,
  receipt: BigfoxInvoiceReceipt | null | undefined,
) {
  if (invoice.status === "cancelled")
    return "bg-destructive/10 text-destructive border-destructive/30";
  if (receipt && receipt.confirmed_qty >= invoice.invoiced_qty)
    return "bg-success/10 text-success border-success/30";
  return "bg-warning/10 text-warning border-warning/30";
}

export function deliveryLabel(
  invoice: BigfoxSalesOrderInvoice,
  receipt: BigfoxInvoiceReceipt | null | undefined,
) {
  if (invoice.status === "cancelled") return "Cancelled";
  if (!receipt) return "Pending";
  return Number(receipt.confirmed_qty) >= Number(invoice.invoiced_qty)
    ? "Delivered"
    : "Partially Delivered";
}

export function deliveryClass(
  invoice: BigfoxSalesOrderInvoice,
  receipt: BigfoxInvoiceReceipt | null | undefined,
) {
  if (invoice.status === "cancelled")
    return "bg-destructive/10 text-destructive border-destructive/30";
  if (!receipt) return "bg-warning/10 text-warning border-warning/30";
  return Number(receipt.confirmed_qty) >= Number(invoice.invoiced_qty)
    ? "bg-success/10 text-success border-success/30"
    : "bg-primary/10 text-primary border-primary/30";
}

export function invoiceStatusLabel(invoice: BigfoxSalesOrderInvoice) {
  return invoice.status === "cancelled" ? "Cancelled" : "Active";
}

export function invoiceStatusClass(invoice: BigfoxSalesOrderInvoice) {
  return invoice.status === "cancelled"
    ? "bg-destructive/10 text-destructive border-destructive/30"
    : "bg-success/10 text-success border-success/30";
}
