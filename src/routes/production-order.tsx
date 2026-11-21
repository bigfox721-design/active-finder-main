import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import ProductionOrderPage from "@/pages/ProductionOrder";

export const Route = createFileRoute("/production-order")({
  head: () => ({ meta: [{ title: "Production Order — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager"]}>
      <ProductionOrderPage />
    </ProtectedRoute>
  ),
});
