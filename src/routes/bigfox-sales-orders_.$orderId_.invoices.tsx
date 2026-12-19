import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxInvoiceRegisterPage from "@/pages/BigfoxInvoiceRegisterPage";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/invoices")({
  head: () => ({ meta: [{ title: "Invoice Register - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxInvoiceRegisterPage />
    </ProtectedRoute>
  ),
});