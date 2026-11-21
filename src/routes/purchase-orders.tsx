import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import PurchaseOrdersPage from "@/pages/PurchaseOrders";

export const Route = createFileRoute("/purchase-orders")({
  head: () => ({ meta: [{ title: "Purchase Orders — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "purchase"]}>
      <PurchaseOrdersPage />
    </ProtectedRoute>
  ),
});
