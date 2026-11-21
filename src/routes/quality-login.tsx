import { createFileRoute } from "@tanstack/react-router";
import QualityLogin from "@/pages/QualityLogin";

export const Route = createFileRoute("/quality-login")({
  head: () => ({ meta: [{ title: "Quality Control Login — Branch Keeper" }] }),
  component: () => <QualityLogin />,
});
