import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxInvoiceDetailPage from "@/pages/BigfoxInvoiceDetail";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/invoices_/$invoiceId")({
  head: () => ({ meta: [{ title: "Invoice - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxInvoiceDetailPage />
    </ProtectedRoute>
  ),
});
