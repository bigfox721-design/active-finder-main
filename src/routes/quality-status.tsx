import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import QualityStatus from "@/pages/QualityStatus";

export const Route = createFileRoute("/quality-status")({
  head: () => ({ meta: [{ title: "Quality Status — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager", "user"]}>
      <QualityStatus />
    </ProtectedRoute>
  ),
});
