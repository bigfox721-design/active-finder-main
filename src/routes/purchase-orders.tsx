import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import PurchaseOrdersPage from "@/pages/PurchaseOrders";

export const Route = createFileRoute("/purchase-orders")({
  validateSearch: (search: Record<string, unknown>): { pr?: string; po?: string } => ({
    pr: typeof search.pr === "string" ? search.pr : undefined,
    po: typeof search.po === "string" ? search.po : undefined,
  }),
  head: () => ({ meta: [{ title: "Purchase Orders — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "purchase", "accounts"]}>
      <PurchaseOrdersPage />
    </ProtectedRoute>
  ),
});
