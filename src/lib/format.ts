export const localISO = (d?: Date) => {
  const date = d ?? new Date();
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export const todayISO = () => localISO();

export const fmtDate = (d: string | Date) => {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

export const fmtNum = (n: number) => new Intl.NumberFormat().format(n);

export const fmtTime12 = (t: string) => {
  if (!t) return "";
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t));
  if (!m) return String(t);
  let h = Number(m[1]);
  const period = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  return `${String(h).padStart(2, "0")}:${m[2]} ${period}`;
};

// Accepts "03:00 AM", "12:30 PM", "3:00" or "15:00" and returns 24h "HH:MM" for the DB.
export const parseTimeTo24 = (raw: string): string | null => {
  const m = /^\s*(\d{1,2}):(\d{2})\s*([ap]m)?\s*$/i.exec(raw);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const suffix = m[3]?.toLowerCase();
  if (min > 59) return null;
  if (suffix) {
    if (h < 1 || h > 12) return null;
    if (suffix === "pm" && h !== 12) h += 12;
    if (suffix === "am" && h === 12) h = 0;
  } else if (h > 23) {
    return null;
  }
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
};

export const pct = (completed: number, target: number) => {
  if (!target) return 0;
  return Math.round((completed / target) * 100);
};

export const statusOf = (completed: number, target: number) => {
  if (completed <= 0 || target <= 0) return "pending" as const;
  if (completed >= target) return "reached" as const;
  if (completed >= target * 0.85) return "warning" as const;
  return "missed" as const;
};
