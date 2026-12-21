import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxAuditHistoryPage from "@/pages/BigfoxAuditHistoryPage";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/audit")({
  head: () => ({ meta: [{ title: "Audit History - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxAuditHistoryPage />
    </ProtectedRoute>
  ),
});