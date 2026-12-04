import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import IncomingProductionOrderPdfPage from "@/pages/IncomingProductionOrderPdf";

export const Route = createFileRoute(
  "/incoming-production-orders_/$orderId_/pdf",
)({
  head: () => ({ meta: [{ title: "Production Order PDF - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "user", "accounts"]}>
      <IncomingProductionOrderPdfPage />
    </ProtectedRoute>
  ),
});