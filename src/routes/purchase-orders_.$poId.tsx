import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import PurchaseOrderDetailPage from "@/pages/PurchaseOrderDetail";

export const Route = createFileRoute("/purchase-orders_/$poId")({
  head: () => ({ meta: [{ title: "Purchase Order - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "purchase", "accounts"]}>
      <PurchaseOrderDetailPage />
    </ProtectedRoute>
  ),
});
