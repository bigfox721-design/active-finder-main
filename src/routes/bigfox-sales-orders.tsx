import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxSalesOrdersPage from "@/pages/BigfoxSalesOrders";

export const Route = createFileRoute("/bigfox-sales-orders")({
  head: () => ({ meta: [{ title: "BIGFOX Sales Orders - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxSalesOrdersPage />
    </ProtectedRoute>
  ),
});