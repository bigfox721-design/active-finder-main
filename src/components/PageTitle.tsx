import { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const PageTitle = ({
  children,
  className,
  icon,
}: {
  children: ReactNode;
  className?: string;
  icon?: ReactNode;
}) => (
  <h1
    className={cn(
      "font-display text-3xl md:text-4xl font-bold tracking-tight flex items-center gap-3",
      className,
    )}
  >
    {icon}
    {children}
  </h1>
);
