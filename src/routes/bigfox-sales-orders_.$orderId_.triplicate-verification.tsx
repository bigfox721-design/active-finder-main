import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BigfoxTriplicateVerificationPage from "@/pages/BigfoxTriplicateVerificationPage";

export const Route = createFileRoute("/bigfox-sales-orders_/$orderId_/triplicate-verification")({
  head: () => ({ meta: [{ title: "Triplicate Verification - Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BigfoxTriplicateVerificationPage />
    </ProtectedRoute>
  ),
});