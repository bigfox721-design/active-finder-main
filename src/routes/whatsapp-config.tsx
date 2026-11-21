import { createFileRoute } from "@tanstack/react-router";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import WhatsAppConfig from "@/pages/WhatsAppConfig";

export const Route = createFileRoute("/whatsapp-config")({
  head: () => ({ meta: [{ title: "WhatsApp Config — Branch Keeper" }] }),
  component: () => (
    <ProtectedRoute requiredRole="manager">
      <WhatsAppConfig />
    </ProtectedRoute>
  ),
});
