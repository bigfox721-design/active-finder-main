import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import ZohoIntegration from "@/pages/ZohoIntegration";

export const Route = createFileRoute("/zoho-integration")({
  component: () => (
    <ProtectedRoute roles={["manager", "accounts"]}>
      <ZohoIntegration />
    </ProtectedRoute>
  ),
});
