import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxSalesOrderDetailPage from "@/pages/BigfoxSalesOrderDetail";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId")({
  head: () => ({ meta: [{ title: "BIGFOX Sales Order - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxSalesOrderDetailPage />
    </ProtectedRoute>
  ),
});