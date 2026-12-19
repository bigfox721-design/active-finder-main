import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxStockMovementPage from "@/pages/BigfoxStockMovementPage";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/stock")({
  head: () => ({ meta: [{ title: "Stock Movement - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxStockMovementPage />
    </ProtectedRoute>
  ),
});