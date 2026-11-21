import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import QcApprovals from "@/pages/QcApprovals";

export const Route = createFileRoute("/qc-approvals")({
  head: () => ({ meta: [{ title: "QC Approvals — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute roles={["manager"]}>
      <QcApprovals />
    </ProtectedRoute>
  ),
});
