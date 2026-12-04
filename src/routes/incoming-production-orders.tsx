import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import IncomingProductionOrdersPage from "@/pages/IncomingProductionOrders";

export const Route = createFileRoute("/incoming-production-orders")({
  head: () => ({ meta: [{ title: "Incoming Production Orders - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "user", "accounts"]}>
      <IncomingProductionOrdersPage />
    </ProtectedRoute>
  ),
});
