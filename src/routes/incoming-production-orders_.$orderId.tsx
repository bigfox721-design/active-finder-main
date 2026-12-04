import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import IncomingProductionOrderDetailPage from "@/pages/IncomingProductionOrderDetail";

export const Route = createFileRoute("/incoming-production-orders_/$orderId")({
  head: () => ({ meta: [{ title: "Incoming Production Order - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "user", "accounts"]}>
      <IncomingProductionOrderDetailPage />
    </ProtectedRoute>
  ),
});
