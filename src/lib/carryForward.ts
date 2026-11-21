import { pct, todayISO } from "./format";

/**
 * Carry-forward is fully CALCULATED from existing planned targets
 * (production_entries.target_qty) and completed production
 * (production_entries.completed_qty + production_updates totals).
 * No values are stored and no planned target is ever rewritten.
 *
 * Chain rules:
 * - Scoped per product (never crosses products) and per branch (caller
 *   must pass branch-filtered rows).
 * - Applicable date = planned > 0 or completed > 0. Dates without a
 *   plan/production are skipped and pass the unresolved amount through
 *   to the next applicable date (non-production days don't lose it).
 * - carryForward(date) = unresolved remaining of the previous EVALUATED
 *   date (date <= today). Future dates receive the carry-forward but do
 *   not propagate it — they are re-evaluated as they arrive.
 * - effective = planned + carryForward (never stored, never overwrites planned).
 * - remaining = shortfall = max(effective - completed, 0). Never negative.
 * - over-production caps at 0: extra units never become negative carry.
 */

export type CarryForwardRow = {
  productId: string;
  /** ISO yyyy-mm-dd */
  date: string;
  /** Manager's original planned target — never modified. */
  planned: number;
  /** Day's completed production (caller supplies the confirmed/valid value). */
  completed: number;
};

export type CarryForwardDay = {
  date: string;
  planned: number;
  carryForward: number;
  effective: number;
  completed: number;
  /** max(effective - completed, 0) — also the shortfall passed forward. */
  remaining: number;
  /** max(completed - effective, 0) — over-production, never carried. */
  overBy: number;
  achievement: number;
  /** date <= today: the day's remaining amount propagates forward. */
  evaluated: boolean;
};

const nonNeg = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/**
 * Completed quantity for a date/product. Actual completed production is the
 * authoritative production_entries.completed_qty (formal completion, committed
 * through the safe Save/Set workflow). The Production Updates timeline is
 * intraday progress history only and must never be counted as completed.
 */
export const dayCompleted = (confirmed: number) => nonNeg(confirmed);

/**
 * Computes planned / carry-forward / effective / completed / remaining per
 * date across one or more products (one chain per product, summed for
 * display). Returns a Map keyed by ISO date containing only applicable
 * dates.
 */
export function computeCarryForward(
  rows: CarryForwardRow[],
  opts?: { today?: string },
): Map<string, CarryForwardDay> {
  const today = opts?.today ?? todayISO();

  // One independent chain per product — C12's shortfall can never reach C14.
  const byProduct = new Map<string, CarryForwardRow[]>();
  for (const r of rows) {
    const list = byProduct.get(r.productId);
    if (list) list.push(r);
    else byProduct.set(r.productId, [r]);
  }

  const out = new Map<string, CarryForwardDay>();

  for (const list of byProduct.values()) {
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    let running = 0;

    for (const r of sorted) {
      const planned = nonNeg(r.planned);
      const completed = nonNeg(r.completed);
      if (planned <= 0 && completed <= 0) continue; // not an applicable production date

      const carryForward = running;
      const effective = planned + carryForward;
      const remaining = Math.max(effective - completed, 0);
      const overBy = Math.max(completed - effective, 0);
      const evaluated = r.date <= today;

      const prev = out.get(r.date);
      if (prev) {
        prev.planned += planned;
        prev.carryForward += carryForward;
        prev.effective += effective;
        prev.completed += completed;
        prev.remaining += remaining;
        prev.overBy += overBy;
      } else {
        out.set(r.date, {
          date: r.date,
          planned,
          carryForward,
          effective,
          completed,
          remaining,
          overBy,
          evaluated: false,
          achievement: 0,
        });
      }

      // Only evaluated (past/today) days propagate their unresolved amount.
      running = evaluated ? remaining : 0;
    }
  }

  for (const day of out.values()) {
    day.achievement = pct(day.completed, day.effective);
  }

  return out;
}

/**
 * Next applicable production date strictly after `fromDate` that has a
 * planned target (used for the Daily Overview next-day preview).
 * Returns null when no such date exists in the computed data.
 */
export function nextApplicableDate(
  map: Map<string, CarryForwardDay>,
  fromDate: string,
): CarryForwardDay | null {
  let best: CarryForwardDay | null = null;
  for (const day of map.values()) {
    if (day.date <= fromDate || day.planned <= 0) continue;
    if (!best || day.date < best.date) best = day;
  }
  return best;
}
