import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import AccountsDashboard from "@/pages/AccountsDashboard";

export const Route = createFileRoute("/accounts-dashboard")({
  head: () => ({ meta: [{ title: "Accounts Dashboard — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute requiredRole="accounts">
      <AccountsDashboard />
    </ProtectedRoute>
  ),
});
