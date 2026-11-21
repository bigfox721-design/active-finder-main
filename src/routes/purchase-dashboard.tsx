import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import PurchaseDashboard from "@/pages/PurchaseDashboard";

export const Route = createFileRoute("/purchase-dashboard")({
  head: () => ({ meta: [{ title: "Purchase Dashboard — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute requiredRole="purchase">
      <PurchaseDashboard />
    </ProtectedRoute>
  ),
});
