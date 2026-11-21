import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import WeeklyTarget from "@/pages/WeeklyTarget";

export const Route = createFileRoute("/weekly-target")({
  head: () => ({ meta: [{ title: "Weekly Target — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute requiredRole="manager">
      <WeeklyTarget />
    </ProtectedRoute>
  ),
});
