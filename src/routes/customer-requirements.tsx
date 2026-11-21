import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import CustomerRequirementsPage from "@/pages/CustomerRequirements";

export const Route = createFileRoute("/customer-requirements")({
  head: () => ({ meta: [{ title: "Customer Requirements — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <CustomerRequirementsPage />
    </ProtectedRoute>
  ),
});
