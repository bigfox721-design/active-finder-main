import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BOMManagement from "@/pages/BOMManagement";

export const Route = createFileRoute("/bom")({
  head: () => ({ meta: [{ title: "Bill of Materials — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <BOMManagement />
    </ProtectedRoute>
  ),
});
