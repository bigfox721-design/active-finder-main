import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

// The generated Database types predate the production alerts migration.
const db = supabase as SupabaseClient;
type Delivery = {
  report_day: string;
  recipient: string;
  status: string;
  attempts: number;
  error_code: string | null;
};

export function ProductionAlerts() {
  const [enabled, setEnabled] = useState(false);
  const [addresses, setAddresses] = useState("");
  const [time, setTime] = useState("18:00");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Delivery[]>([]);
  useEffect(() => {
    let active = true;
    async function load() {
      const settings = await db
        .from("production_alert_settings")
        .select("enabled,recipients,check_at")
        .maybeSingle();
      if (!active) return;
      if (settings.error) {
        toast.error("Could not load notification settings");
        return;
      }
      if (settings.data) {
        setEnabled(settings.data.enabled);
        setAddresses(settings.data.recipients.join(", "));
        setTime(settings.data.check_at.slice(0, 5));
      }
      setReady(true);
      const recent = await db
        .from("production_alert_deliveries")
        .select("report_day,recipient,status,attempts,error_code")
        .order("updated_at", { ascending: false })
        .limit(20);
      if (!active) return;
      if (recent.error) toast.error("Could not load delivery history");
      else setHistory(recent.data);
    }
    void load();
    return () => {
      active = false;
    };
  }, []);
  async function save() {
    setBusy(true);
    try {
      const { error } = await db.rpc("save_production_alerts", {
        enabled_flag: enabled,
        at_time: time,
        addresses: addresses
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean),
      });
      if (error) toast.error(error.message?.trim() || "Could not save notification settings");
      else toast.success("Notification settings saved");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="glass rounded-2xl p-6 md:col-span-2 space-y-4">
      <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
        <Bell className="h-5 w-5 text-primary" />
        Notifications
      </h2>
      <div className="flex items-center justify-between gap-4">
        <div>
          <label htmlFor="production-alerts" className="font-medium">
            Enable notifications
          </label>
          <p className="text-xs text-muted-foreground">
            Email a daily summary of missed targets across all branches. Save your SMTP
            configuration below first.
          </p>
        </div>
        <Switch
          id="production-alerts"
          disabled={!ready || busy}
          checked={enabled}
          onCheckedChange={setEnabled}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="text-sm">
          Recipients (comma-separated)
          <Input
            disabled={!ready || busy}
            value={addresses}
            onChange={(e) => setAddresses(e.target.value)}
            placeholder="manager@example.com"
          />
        </label>
        <label className="text-sm">
          Daily check (IST)
          <Input
            disabled={!ready || busy}
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </label>
      </div>
      <Button disabled={!ready || busy || !time} onClick={save}>
        Save notifications
      </Button>
      {history.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer">Recent deliveries</summary>
          {history.map((d) => (
            <p className="py-1 break-words" key={d.report_day + d.recipient}>
              {d.report_day} · {d.recipient} ·{" "}
              {d.status === "skipped"
                ? "No missed targets"
                : d.status + " (attempts " + d.attempts + ")"}{" "}
              {d.error_code}
            </p>
          ))}
        </details>
      )}
    </Card>
  );
}
