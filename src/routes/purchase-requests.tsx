import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import PurchaseRequest from "@/pages/PurchaseRequest";

export const Route = createFileRoute("/purchase-requests")({
  head: () => ({ meta: [{ title: "Purchase Requests — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "purchase"]}>
      <PurchaseRequest />
    </ProtectedRoute>
  ),
});
