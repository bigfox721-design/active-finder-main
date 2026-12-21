import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxDeliveryManagementPage from "@/pages/BigfoxDeliveryManagementPage";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/delivery")({
  head: () => ({ meta: [{ title: "Delivery Management - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxDeliveryManagementPage />
    </ProtectedRoute>
  ),
});