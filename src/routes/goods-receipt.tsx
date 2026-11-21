import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import GoodsReceipt from "@/pages/GoodsReceipt";

export const Route = createFileRoute("/goods-receipt")({
  head: () => ({ meta: [{ title: "Goods Receipt — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["purchase", "manager"]}>
      <GoodsReceipt />
    </ProtectedRoute>
  ),
});
