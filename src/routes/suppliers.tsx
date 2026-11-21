import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import SuppliersPage from "@/pages/Suppliers";

export const Route = createFileRoute("/suppliers")({
  head: () => ({ meta: [{ title: "Suppliers — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute requiredRole="purchase">
      <SuppliersPage />
    </ProtectedRoute>
  ),
});
