import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxPartialDeliveryPage from "@/pages/BigfoxPartialDeliveryPage";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/partial-delivery")({
  head: () => ({ meta: [{ title: "Partial Delivery - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxPartialDeliveryPage />
    </ProtectedRoute>
  ),
});