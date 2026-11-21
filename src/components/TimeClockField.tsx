import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fmtTime12, parseTimeTo24 } from "@/lib/format";
import { Clock } from "lucide-react";

type Props = {
  id: string;
  value: string;
  onPick: (hhmm: string) => void;
  disabled?: boolean;
};

const HOUR_LABELS = Array.from({ length: 12 }, (_, i) => (i === 0 ? 12 : i));
const MINUTE_LABELS = Array.from({ length: 12 }, (_, i) => i * 5);
const TWO = (n: number) => String(n).padStart(2, "0");

export function TimeClockField({ id, value, onPick, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"hour" | "minute">("hour");
  const [h12, setH12] = useState(12);
  const [minute, setMinute] = useState(0);
  const [period, setPeriod] = useState<"AM" | "PM">("AM");

  const init = () => {
    const parsed = parseTimeTo24(value);
    if (parsed) {
      const [h, m] = parsed.split(":").map(Number);
      setPeriod(h >= 12 ? "PM" : "AM");
      setH12(h % 12 || 12);
      setMinute(Math.min(55, Math.round(m / 5) * 5));
    } else {
      const now = new Date();
      setPeriod(now.getHours() >= 12 ? "PM" : "AM");
      setH12(now.getHours() % 12 || 12);
      setMinute(Math.min(55, Math.round(now.getMinutes() / 5) * 5));
    }
    setMode("hour");
  };

  const confirm = () => {
    const h24 = period === "AM" ? (h12 === 12 ? 0 : h12) : h12 === 12 ? 12 : h12 + 12;
    onPick(`${TWO(h24)}:${TWO(minute)}`);
    setOpen(false);
  };

  const handAngle = mode === "hour" ? (h12 % 12) * 30 : (minute / 5) * 30;

  const onFaceClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    const idx = ((Math.round((deg + 90) / 30) % 12) + 12) % 12;
    if (mode === "hour") {
      setH12(idx === 0 ? 12 : idx);
      setMode("minute");
    } else {
      setMinute(idx * 5);
    }
  };

  const labels = mode === "hour" ? HOUR_LABELS : MINUTE_LABELS;
  const selectedIdx = mode === "hour" ? h12 % 12 : minute / 5;

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) init();
        setOpen(o);
      }}
    >
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          className="flex h-9 w-full items-center justify-between rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className={value ? "tabular-nums" : "text-muted-foreground"}>
            {value ? fmtTime12(value) : "03:00 AM"}
          </span>
          <Clock className="h-4 w-4 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3">
        <div className="mb-2 flex items-center justify-center gap-1">
          <button
            type="button"
            onClick={() => setMode("hour")}
            className={`rounded px-1.5 py-0.5 text-2xl font-semibold tabular-nums ${
              mode === "hour" ? "bg-primary text-primary-foreground" : "hover:bg-secondary"
            }`}
          >
            {TWO(h12)}
          </button>
          <span className="text-2xl font-semibold">:</span>
          <button
            type="button"
            onClick={() => setMode("minute")}
            className={`rounded px-1.5 py-0.5 text-2xl font-semibold tabular-nums ${
              mode === "minute" ? "bg-primary text-primary-foreground" : "hover:bg-secondary"
            }`}
          >
            {TWO(minute)}
          </button>
          <div className="ml-2 flex overflow-hidden rounded-md border border-border text-[11px] font-semibold">
            {(["AM", "PM"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className={`px-2 py-1.5 ${
                  period === p
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-secondary"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>

        <div
          onClick={onFaceClick}
          className="relative mx-auto h-40 w-40 cursor-pointer rounded-full border border-border/60 bg-background"
        >
          <div className="absolute inset-0" style={{ transform: `rotate(${handAngle}deg)` }}>
            <span className="absolute left-1/2 top-2.5 h-[calc(50%-0.625rem)] w-0.5 -translate-x-1/2 rounded-full bg-primary" />
          </div>
          <span className="pointer-events-none absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary" />
          {labels.map((label, i) => {
            const a = ((i * 30 - 90) * Math.PI) / 180;
            const isSelected = i === selectedIdx;
            return (
              <span
                key={label}
                className={`pointer-events-none absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-xs tabular-nums ${
                  isSelected
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "text-foreground"
                }`}
                style={{ left: `${50 + 40 * Math.cos(a)}%`, top: `${50 + 40 * Math.sin(a)}%` }}
              >
                {mode === "minute" ? TWO(label) : label}
              </span>
            );
          })}
        </div>

        <div className="mt-3 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirm}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            OK
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
