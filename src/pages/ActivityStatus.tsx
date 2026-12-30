import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { useActivityLogs } from "@/hooks/useActivityLog";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Activity, Calendar, Loader2, RotateCcw, Search } from "lucide-react";
import { cn } from "@/lib/utils";

const actionLabel = (action: string) =>
  action
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

const dotTone = (action: string) => {
  if (/(created|complete|login|granted)/.test(action)) return "bg-emerald-500";
  if (/(delay|fail|delete|override)/.test(action)) return "bg-amber-500";
  return "bg-cyan-500";
};

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export default function ActivityStatus() {
  const { data: logs = [], isLoading } = useActivityLogs(200, {
    allBranches: true,
    refetchInterval: 10000,
  });

  const [q, setQ] = useState("");
  const [fDate, setFDate] = useState("");
  const [fUser, setFUser] = useState("__all");
  const [fType, setFType] = useState("__all");

  const today = isoDay(new Date());
  const yesterday = isoDay(new Date(Date.now() - 86400000));

  const users = useMemo(
    () =>
      Array.from(new Set(logs.map((l) => l.user_name ?? "Unknown"))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [logs],
  );

  const types = useMemo(
    () => Array.from(new Set(logs.map((l) => l.action))).sort((a, b) => a.localeCompare(b)),
    [logs],
  );

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const anyFilter = !!needle || !!fDate || fUser !== "__all" || fType !== "__all";
    return logs.filter((log) => {
      const day = log.created_at?.slice(0, 10) ?? "";
      if (!anyFilter && day !== today) return false;
      if (fDate && day !== fDate) return false;
      if (fUser !== "__all" && (log.user_name ?? "Unknown") !== fUser) return false;
      if (fType !== "__all" && log.action !== fType) return false;
      if (needle) {
        const hay =
          `${log.description} ${actionLabel(log.action)} ${log.user_name ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [logs, q, fDate, fUser, fType, today]);

  const grouped = useMemo(() => {
    const map = new Map<string, typeof filtered>();
    filtered.forEach((log) => {
      const date = log.created_at?.slice(0, 10) ?? "unknown";
      if (!map.has(date)) map.set(date, []);
      map.get(date)!.push(log);
    });
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered]);

  const hasFilters = !!q.trim() || !!fDate || fUser !== "__all" || fType !== "__all";

  const resetFilters = () => {
    setQ("");
    setFDate("");
    setFUser("__all");
    setFType("__all");
  };
  const dayLabel = (date: string) => {
    const ts = Date.parse(`${date}T00:00:00`);
    const base = Number.isNaN(ts)
      ? "UNKNOWN DATE"
      : new Date(ts)
          .toLocaleDateString(undefined, { month: "short", day: "2-digit", year: "numeric" })
          .toUpperCase();
    const prefix = date === today ? "TODAY" : date === yesterday ? "YESTERDAY" : null;
    return prefix ? `${prefix} — ${base}` : base;
  };

  return (
    <AppShell>
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
          <Activity className="h-5 w-5" />
        </div>
        <div>
          <PageTitle>
            Activity <span className="text-gradient">Status</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground">
            Track all actions performed across the system
          </p>
        </div>
      </div>

      {/* FILTER / ACTION BAR */}
      <Card className="p-3 mb-6">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-end gap-2.5">
            <div className="min-w-[220px] flex-1">
              <Label className="mb-1 block text-xs">Search</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search activity..."
                  className="h-9 pl-9 text-sm"
                />
              </div>
            </div>
            <div className="w-[155px]">
              <Label className="mb-1 block text-xs">Date</Label>
              <div className="relative">
                <Input
                  type="date"
                  value={fDate}
                  onChange={(e) => setFDate(e.target.value)}
                  onClick={(e) => e.currentTarget.showPicker?.()}
                  className="h-9 w-full pl-3 pr-9 text-sm [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0"
                />
                <Calendar className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              </div>
            </div>
            <div className="w-[165px]">
              <Label className="mb-1 block text-xs">User</Label>
              <Select value={fUser} onValueChange={setFUser}>
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all">All users</SelectItem>
                  {users.map((u) => (
                    <SelectItem key={u} value={u}>
                      {u}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-[190px]">
              <Label className="mb-1 block text-xs">Activity Type</Label>
              <Select value={fType} onValueChange={setFType}>
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all">All types</SelectItem>
                  {types.map((t) => (
                    <SelectItem key={t} value={t}>
                      {actionLabel(t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={resetFilters} className="gap-1.5">
              <RotateCcw className="h-4 w-4" /> Reset
            </Button>
          </div>
        </div>
      </Card>

      {!isLoading && !hasFilters && (
        <p className="mb-4 text-xs text-muted-foreground">
          Showing today's activity — use the filters above to view past activity.
        </p>
      )}

      {isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : grouped.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-muted-foreground">
            {hasFilters ? "No activities match your filters." : "No activities recorded today yet."}
          </p>
          {hasFilters && (
            <Button variant="outline" size="sm" className="gap-1.5" onClick={resetFilters}>
              <RotateCcw className="h-3.5 w-3.5" /> Reset filters
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map(([date, entries]) => (
            <div key={date}>
              <div className="mb-2 flex items-center justify-between gap-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {dayLabel(date)}
                </h3>
                <span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {entries.length} {entries.length === 1 ? "Activity" : "Activities"}
                </span>
              </div>
              <div className="space-y-1.5">
                {entries.map((log) => (
                  <div
                    key={log.id}
                    className="flex items-start gap-3 rounded-lg border border-border/40 bg-muted/20 p-3 transition-colors hover:border-border/70 hover:bg-muted/40"
                  >
                    <span
                      className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dotTone(log.action))}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground">
                        {actionLabel(log.action)}
                      </p>
                      <p
                        className="mt-0.5 truncate text-xs text-muted-foreground"
                        title={log.description}
                      >
                        {log.description}
                      </p>
                      <p className="mt-1 text-[11px] text-muted-foreground/80">
                        by{" "}
                        <span className="font-medium text-foreground/70">
                          {log.user_name ?? "Unknown"}
                        </span>
                        {" · "}
                        {new Date(log.created_at).toLocaleTimeString(undefined, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </AppShell>
  );
}
