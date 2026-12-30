import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeading({
  icon,
  children,
  className,
}: {
  icon: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 items-center gap-3", className)}>
      <div
        aria-hidden="true"
        className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-primary/15 text-primary [&>svg]:size-5"
      >
        {icon}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
