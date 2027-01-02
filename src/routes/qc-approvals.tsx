import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/qc-approvals")({
  beforeLoad: () => { throw redirect({ to: "/quality-status", replace: true }); },
});
