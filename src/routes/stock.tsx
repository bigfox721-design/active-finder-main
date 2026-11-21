import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import StockPage from "@/pages/Stock";

export const Route = createFileRoute("/stock")({
  head: () => ({ meta: [{ title: "Stock — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute>
      <StockPage />
    </ProtectedRoute>
  ),
});
