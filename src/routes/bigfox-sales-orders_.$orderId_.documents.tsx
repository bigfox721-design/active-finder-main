import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxDocumentsManagementPage from "@/pages/BigfoxDocumentsManagementPage";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/documents")({
  head: () => ({ meta: [{ title: "Documents Management - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxDocumentsManagementPage />
    </ProtectedRoute>
  ),
});