import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import QualityDashboard from "@/pages/QualityDashboard";

export const Route = createFileRoute("/quality-dashboard")({
  head: () => ({ meta: [{ title: "Quality Dashboard — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute requiredRole="quality">
      <QualityDashboard />
    </ProtectedRoute>
  ),
});
