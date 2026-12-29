export type AccountInvoice = {
  id: string;
  sales_order_id: string;
  invoice_number: string;
  invoice_date: string;
  invoiced_qty: number;
  total_amount: number;
  order: { so_number: string; customer_name: string | null } | null;
  receipt: { confirmed_qty: number } | { confirmed_qty: number }[] | null;
  documents: { document_type: string; is_current: boolean }[];
};

export function confirmedQuantity(invoice: AccountInvoice) {
  return Array.isArray(invoice.receipt)
    ? invoice.receipt.reduce((total, r) => total + r.confirmed_qty, 0)
    : (invoice.receipt?.confirmed_qty ?? 0);
}

export function receiptStatus(invoice: AccountInvoice) {
  const confirmed = confirmedQuantity(invoice);
  if (confirmed > 0) return confirmed < invoice.invoiced_qty ? "short" : "verified";
  return invoice.documents.some((d) => d.is_current && d.document_type === "triplicate_sealed")
    ? "ready"
    : "waiting";
}

export type InvoiceFilter = "all" | ReturnType<typeof receiptStatus>;

export function filterInvoices(rows: AccountInvoice[], filter: InvoiceFilter, search: string) {
  const term = search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (filter === "all" || receiptStatus(row) === filter) &&
      [row.invoice_number, row.order?.customer_name, row.order?.so_number].some((value) =>
        value?.toLowerCase().includes(term),
      ),
  );
}
