import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { StatusBadge } from "./StatusBadge";
import { fmtNum, pct, statusOf } from "@/lib/format";
import type { Product, ProductionEntry } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Users } from "lucide-react";

export const ProductCard = ({
  product,
  entry,
  standalone = false,
  onClick,
}: {
  product: Product;
  entry?: ProductionEntry;
  standalone?: boolean;
  onClick?: () => void;
}) => {
  const t = entry?.target_qty ?? 0;
  const c = Number.isFinite(entry?.completed_qty as number) ? entry!.completed_qty! : 0;
  const mp = entry?.manpower ?? 0;
  const perWorker = mp > 0 ? Math.round((c / mp) * 10) / 10 : 0;
  const remaining = Math.max(t - c, 0);
  const progress = pct(c, t);
  const status = statusOf(c, t);
  const interactive = !!onClick;
  const unit = product.unit || "units";

  return (
    <Card
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={interactive ? onClick : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
      className={cn(
        "rounded-xl border border-border/60 bg-card/60 p-4 transition-colors",
        interactive &&
          "cursor-pointer hover:border-primary/40 hover:bg-card focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        status === "missed" && "border-destructive/40",
        status === "reached" && "border-success/30",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {product.is_sub && <span className="text-xs text-muted-foreground">↳</span>}
            <h3 className="font-display text-base font-semibold tracking-tight break-words leading-tight">
              {product.name}
            </h3>
            {product.code && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-primary/10 text-primary font-mono">
                {product.code}
              </span>
            )}
            {product.is_sub && (
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground uppercase tracking-wider">
                Sub
              </span>
            )}
          </div>
        </div>
        <StatusBadge completed={c} target={t} />
      </div>

      <div className="flex items-baseline justify-between gap-2 mt-3">
        <p className="text-xl font-semibold tabular-nums leading-none">
          <span className="text-success">{fmtNum(c)}</span>
          <span className="text-muted-foreground font-normal"> / {fmtNum(t)}</span>{" "}
          <span className="text-xs font-normal text-muted-foreground">{unit}</span>
        </p>
        <p className="text-xs tabular-nums text-muted-foreground">
          {remaining > 0 ? `${fmtNum(remaining)} remaining` : "Target met"}
        </p>
      </div>

      <div className="flex items-center gap-3 mt-2.5">
        <Progress value={Math.min(100, progress)} className="h-1.5 flex-1" />
        <span className="text-xs font-medium tabular-nums text-muted-foreground w-9 text-right">
          {progress}%
        </span>
      </div>

      <div className="flex items-center gap-3 mt-3 pt-3 border-t border-border/50 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Users className="h-3.5 w-3.5" />
          {mp > 0 ? `${fmtNum(mp)} workers` : "Manpower not set"}
        </span>
        {mp > 0 && (
          <span className="tabular-nums">
            · {fmtNum(perWorker)} {unit}/worker
          </span>
        )}
      </div>
    </Card>
  );
};
