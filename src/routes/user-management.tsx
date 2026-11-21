import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import UserManagement from "@/pages/UserManagement";

export const Route = createFileRoute("/user-management")({
  head: () => ({ meta: [{ title: "User Management — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute requiredRole="manager">
      <UserManagement />
    </ProtectedRoute>
  ),
});
