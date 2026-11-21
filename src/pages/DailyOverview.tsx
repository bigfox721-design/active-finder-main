import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { supabase } from "@/integrations/supabase/client";
import { useProducts, useEntries, useUpsertEntry } from "@/hooks/useProduction";
import {
  useProductionUpdates,
  useAddProductionUpdate,
  useUpdateProductionUpdate,
  useDeleteProductionUpdate,
  type ProductionUpdate,
} from "@/hooks/useProductionUpdates";
import { useRole } from "@/hooks/useRole";
import { useBranch } from "@/hooks/useBranch";
import { useMyActiveOverrides } from "@/hooks/useOverride";
import { todayISO, fmtNum, pct, fmtTime12, parseTimeTo24 } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  computeCarryForward,
  nextApplicableDate,
  dayCompleted,
  type CarryForwardRow,
} from "@/lib/carryForward";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TimeClockField } from "@/components/TimeClockField";
import {
  Layers,
  RotateCcw,
  Save,
  Plus,
  Pencil,
  Trash2,
  BarChart3,
  Activity,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import { toast } from "sonner";

type SubProductRow = { id: string; product_id: string; name: string; code: string | null };

const ALL = "__all__";

export default function DailyOverview() {
  const { branchId } = useBranch();
  const { data: products = [] } = useProducts();
  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("id, product_id, name, code")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as SubProductRow[];
    },
  });
  const { role } = useRole();
  const { data: activeOverrides = [] } = useMyActiveOverrides();

  const [selectedDate, setSelectedDate] = useState<string>(todayISO());
  const isPastDate = selectedDate < todayISO();
  const { data: todayEntries = [] } = useEntries({ from: selectedDate, to: selectedDate });
  const upsert = useUpsertEntry();

  const [selectedProduct, setSelectedProductState] = useState<string>(ALL);
  const [selectedSubProduct, setSelectedSubProduct] = useState<string>(ALL);

  const setSelectedProduct = (v: string) => {
    setSelectedProductState(v);
    setSelectedSubProduct(ALL);
  };
  const reset = () => {
    setSelectedProductState(ALL);
    setSelectedSubProduct(ALL);
  };

  const filteredSubs = useMemo(
    () =>
      selectedProduct !== ALL ? subProducts.filter((s) => s.product_id === selectedProduct) : [],
    [subProducts, selectedProduct],
  );

  const productCode = useMemo(() => {
    if (selectedSubProduct !== ALL)
      return subProducts.find((s) => s.id === selectedSubProduct)?.code ?? "";
    if (selectedProduct !== ALL) return products.find((p) => p.id === selectedProduct)?.code ?? "";
    return "";
  }, [selectedSubProduct, selectedProduct, subProducts, products]);

  const productDisabled = !products.length;
  const subDisabled = selectedProduct === ALL || filteredSubs.length === 0;

  // Product-specific details (values, summary, updates, save) only make
  // sense for one product — hidden entirely while "All Products" is active.
  const showProductDetails = selectedProduct !== ALL;

  // The product_id we'd write to: a specific sub-product, or a product with no subs.
  const targetProductId = useMemo(() => {
    if (selectedSubProduct !== ALL) return selectedSubProduct;
    if (selectedProduct !== ALL && filteredSubs.length === 0) return selectedProduct;
    return null;
  }, [selectedProduct, selectedSubProduct, filteredSubs.length]);

  // Products the current user can edit via an active override.
  // A grant on a parent product covers the product and ALL of its
  // sub-products. A grant on a specific sub-product covers ONLY that
  // sub-product — its sibling sub-products stay locked.
  // An override is valid for the selected date if target_date is null (any date)
  // or matches the selected date.
  const overrideProductIds = useMemo(() => {
    const ids = new Set<string>();
    for (const o of activeOverrides) {
      // Check if override is valid for the selected date
      if (o.target_date && o.target_date !== selectedDate) {
        continue;
      }
      const sub = subProducts.find((s) => s.id === o.product_id);
      if (sub) {
        ids.add(sub.id);
      } else {
        ids.add(o.product_id);
        for (const s of subProducts) {
          if (s.product_id === o.product_id) ids.add(s.id);
        }
      }
    }
    return ids;
  }, [activeOverrides, subProducts, selectedDate]);

  // Sum metrics for the current selection (covers "All" + grouped views).
  const metrics = useMemo(() => {
    let entries = todayEntries;
    if (selectedSubProduct !== ALL) {
      entries = entries.filter((e) => e.product_id === selectedSubProduct);
    } else if (selectedProduct !== ALL) {
      const subIds = new Set(
        subProducts.filter((s) => s.product_id === selectedProduct).map((s) => s.id),
      );
      entries = entries.filter((e) => e.product_id === selectedProduct || subIds.has(e.product_id));
    }
    return {
      target: entries.reduce((s, e) => s + (e.target_qty ?? 0), 0),
      completed: entries.reduce((s, e) => s + (e.completed_qty ?? 0), 0),
      manpower: entries.reduce((s, e) => s + (e.manpower ?? 0), 0),
    };
  }, [todayEntries, selectedProduct, selectedSubProduct, subProducts]);

  // Editable fields — pre-fill with the existing entry for the targeted product.
  const [target, setTarget] = useState<string>("");
  const [completed, setCompleted] = useState<string>("");
  const [manpower, setManpower] = useState<string>("");

  useEffect(() => {
    if (!targetProductId) {
      setTarget("");
      setCompleted("");
      setManpower("");
      return;
    }
    const existing = todayEntries.find((e) => e.product_id === targetProductId);
    setTarget(existing?.target_qty != null ? String(existing.target_qty) : "");
    setCompleted(existing?.completed_qty != null ? String(existing.completed_qty) : "");
    setManpower(existing?.manpower != null ? String(existing.manpower) : "");
  }, [targetProductId, todayEntries]);

  const parseNum = (v: string) => {
    if (v.trim() === "") return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return NaN;
    return Math.floor(n);
  };

  const onSave = async () => {
    const isManager = role?.role === "manager";
    const hasOverride = targetProductId ? overrideProductIds.has(targetProductId) : false;
    const canEditTargets = isManager;
    if (!targetProductId) return;
    if (canEditTargets) {
      const raw = (v: string) => (v.trim() === "" ? "0" : v);
      const t = parseNum(raw(target))!;
      const m = parseNum(raw(manpower))!;
      // Evening Completed is display-only: the card shows eveningCandidate
      // (timeline total) but `completed` state is only the last SAVED value.
      // Persist what's shown so one Save commits all three fields.
      const c = eveningCandidate;
      if (Number.isNaN(t) || Number.isNaN(c) || Number.isNaN(m)) {
        toast.error("Enter valid numbers (0 – 1,000,000)");
        return;
      }

      const existingEntry = todayEntries.find((e) => e.product_id === targetProductId);
      const existingCompleted = existingEntry?.completed_qty;
      const completedChanged = existingCompleted == null || existingCompleted !== c;

      if (c < t && (completed.trim() !== "" || c > 0) && completedChanged) {
        setReasonModal({
          payload: {
            product_id: targetProductId,
            entry_date: selectedDate,
            target_qty: t,
            completed_qty: c,
            manpower: m,
          },
          source: "save",
        });
        setDelayReason("");
        setReasonError("");
        return;
      }

      const payload = {
        product_id: targetProductId,
        entry_date: selectedDate,
        target_qty: t,
        completed_qty: c,
        manpower: m,
      };
      try {
        await upsert.mutateAsync(payload);
        toast.success("Daily values saved");
      } catch (e: any) {
        toast.error(e?.message ?? "Failed to save");
      }
    } else {
      // Same as manager path: the card shows eveningCandidate (timeline
      // total) — save what's shown, not the stale saved `completed` state.
      const c = eveningCandidate;
      if (c === undefined || Number.isNaN(c)) {
        toast.error("Enter a valid completed quantity");
        return;
      }
      const existingEntry = todayEntries.find((e) => e.product_id === targetProductId);
      const existingTarget = existingEntry?.target_qty ?? 0;
      const existingCompleted = existingEntry?.completed_qty;
      const completedChanged = existingCompleted == null || existingCompleted !== c;
      if (c < existingTarget && (completed.trim() !== "" || c > 0) && completedChanged) {
        setReasonModal({
          payload: {
            product_id: targetProductId,
            entry_date: selectedDate,
            target_qty: existingTarget,
            completed_qty: c,
          },
          source: "completed",
        });
        setDelayReason("");
        setReasonError("");
        return;
      }
      try {
        await upsert.mutateAsync({
          product_id: targetProductId,
          entry_date: selectedDate,
          completed_qty: c,
        });
        toast.success("Completed updated");
      } catch (e: any) {
        toast.error(e?.message ?? "Failed to update");
      }
    }
  };

  const [settingField, setSettingField] = useState<null | "target" | "completed" | "manpower">(
    null,
  );
  const [invalidField, setInvalidField] = useState<null | "target" | "completed" | "manpower">(
    null,
  );

  // Reason-for-delay modal
  const [reasonModal, setReasonModal] = useState<{
    payload: {
      product_id: string;
      entry_date: string;
      target_qty?: number;
      completed_qty?: number;
      manpower?: number;
    };
    source: "save" | "completed";
  } | null>(null);
  const [delayReason, setDelayReason] = useState("");
  const [reasonError, setReasonError] = useState("");

  const setSingleField = async (field: "target" | "completed" | "manpower", rawValue: string) => {
    const isManager = role?.role === "manager";
    const hasOverride = targetProductId ? overrideProductIds.has(targetProductId) : false;
    if (!isManager && field !== "completed") {
      toast.error("Only managers can edit targets or manpower.");
      return;
    }
    if (!targetProductId) return;
    if (field === "completed" && isPastDate && !isManager && !hasOverride) {
      toast.error("You don't have override access for this product on this date.");
      return;
    }
    const n = rawValue.trim() === "" ? 0 : parseNum(rawValue);
    if (n === undefined || Number.isNaN(n)) {
      setInvalidField(field);
      toast.error("Enter a valid number (0 – 1,000,000)");
      setTimeout(() => setInvalidField((f) => (f === field ? null : f)), 1500);
      return;
    }
    const existing = todayEntries.find((e) => e.product_id === targetProductId);
    const payload = {
      product_id: targetProductId,
      entry_date: selectedDate,
      target_qty: existing?.target_qty ?? 0,
      completed_qty: existing?.completed_qty ?? 0,
      manpower: existing?.manpower ?? 0,
    };
    if (field === "target") payload.target_qty = n;
    if (field === "completed") payload.completed_qty = n;
    if (field === "manpower") payload.manpower = n;
    // Show reason modal if completed is being set below target
    if (field === "completed" && n < payload.target_qty) {
      setReasonModal({ payload, source: "completed" });
      setDelayReason("");
      setReasonError("");
      return;
    }
    try {
      setSettingField(field);
      await upsert.mutateAsync(payload);
      toast.success(
        field === "target"
          ? "Morning Target updated"
          : field === "completed"
            ? "Evening Completed updated"
            : "Manpower Today updated",
      );
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to save");
    } finally {
      setSettingField(null);
    }
  };

  const isManager = role?.role === "manager";
  const hasAnyOverride = activeOverrides.length > 0;
  const hasOverride = targetProductId ? overrideProductIds.has(targetProductId) : false;
  // Only managers can set Morning Target and Manpower. Users can only update
  // the Evening Completed — today always, past dates only with an override.
  const targetDisabled = !targetProductId || !isManager;
  const manpowerDisabled = !targetProductId || !isManager;
  const completedDisabled = !targetProductId || (isPastDate && !isManager && !hasOverride);
  const helper = !targetProductId
    ? selectedProduct === ALL
      ? "Select a product to edit this date's values."
      : "Select a sub-product to edit this date's values."
    : isPastDate && !isManager && !hasOverride
      ? "Past dates can only be edited when the manager has granted you override access for this product on this specific date."
      : !isManager
        ? "As a user you can only update the Evening Completed. Morning Target and Manpower are set by the manager."
        : null;

  const submitWithReason = async () => {
    const reason = delayReason.trim();
    if (!reason) {
      setReasonError("Please enter a reason for the delay.");
      return;
    }
    if (!reasonModal) return;
    try {
      await upsert.mutateAsync({ ...reasonModal.payload, delay_reason: reason });
      toast.success("Daily values saved with delay reason");
      setReasonModal(null);
      setDelayReason("");
      setReasonError("");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to save");
    }
  };

  // ------------------------------------------------------------------
  // PRODUCTION UPDATES (time-based records for the selected entry date)
  // ------------------------------------------------------------------
  const updatesQuery = useProductionUpdates(selectedDate);
  const allUpdates = useMemo(() => updatesQuery.data ?? [], [updatesQuery.data]);
  const addUpdate = useAddProductionUpdate();
  const editUpdate = useUpdateProductionUpdate();
  const deleteUpdate = useDeleteProductionUpdate();

  // Scope updates to the same product context as the daily values:
  // a specific sub-product, or a product + all of its sub-products.
  const scopeProductIds = useMemo(() => {
    if (selectedSubProduct !== ALL) return [selectedSubProduct];
    if (selectedProduct !== ALL) {
      const subIds = subProducts.filter((s) => s.product_id === selectedProduct).map((s) => s.id);
      return [selectedProduct, ...subIds];
    }
    return null;
  }, [selectedProduct, selectedSubProduct, subProducts]);

  // Chronological order + cumulative totals (recomputed after any add/edit/delete)
  const timelineRows = useMemo(() => {
    const list = scopeProductIds
      ? allUpdates.filter((u) => scopeProductIds.includes(u.product_id))
      : allUpdates;
    const sorted = [...list].sort((a, b) =>
      String(a.update_time).localeCompare(String(b.update_time)),
    );
    let total = 0;
    return sorted.map((update) => {
      total += update.quantity ?? 0;
      return { update, total };
    });
  }, [allUpdates, scopeProductIds]);

  const updatesTotal = timelineRows.length ? timelineRows[timelineRows.length - 1].total : 0;

  // ------------------------------------------------------------------
  // CARRY-FORWARD — calculated from planned targets + completed
  // production (production_entries + production_updates). Nothing is
  // stored; planned targets are never modified. Branch + product scoped.
  // ------------------------------------------------------------------
  const cfFrom = useMemo(() => {
    const d = new Date(`${selectedDate}T00:00:00`);
    d.setDate(d.getDate() - 90);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, [selectedDate]);
  const cfTo = useMemo(() => {
    const d = new Date(`${selectedDate}T00:00:00`);
    // End of the selected month + 1 month of runway so the next production
    // date preview still works across a month boundary.
    const end = new Date(d.getFullYear(), d.getMonth() + 2, 0);
    return `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
  }, [selectedDate]);

  const { data: cfEntryRows = [] } = useQuery({
    queryKey: ["carry_forward_entries", branchId, cfFrom, cfTo],
    enabled: !!branchId,
    queryFn: async () => {
      let q = supabase
        .from("production_entries")
        .select("product_id, entry_date, target_qty, completed_qty")
        .gte("entry_date", cfFrom)
        .lte("entry_date", cfTo);
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as {
        product_id: string;
        entry_date: string;
        target_qty: number | null;
        completed_qty: number | null;
      }[];
    },
  });

  const { data: cfUpdateRows = [] } = useQuery({
    queryKey: ["carry_forward_updates", branchId, cfFrom, cfTo],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("production_updates")
        .select("product_id, entry_date, quantity")
        .gte("entry_date", cfFrom)
        .lte("entry_date", cfTo);
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as {
        product_id: string;
        entry_date: string;
        quantity: number | null;
      }[];
    },
  });

  const carryMap = useMemo(() => {
    const updatesByDay = new Map<string, number>();
    for (const u of cfUpdateRows) {
      const k = `${u.product_id}|||${u.entry_date}`;
      updatesByDay.set(k, (updatesByDay.get(k) ?? 0) + (u.quantity ?? 0));
    }
    const rows: CarryForwardRow[] = [];
    const seen = new Set<string>();
    for (const e of cfEntryRows) {
      if (scopeProductIds && !scopeProductIds.includes(e.product_id)) continue;
      const k = `${e.product_id}|||${e.entry_date}`;
      seen.add(k);
      rows.push({
        productId: e.product_id,
        date: e.entry_date,
        planned: e.target_qty ?? 0,
        completed: dayCompleted(e.completed_qty ?? 0),
      });
    }
    for (const [k, sum] of updatesByDay) {
      if (seen.has(k)) continue;
      const [pid, date] = k.split("|||");
      if (scopeProductIds && !scopeProductIds.includes(pid)) continue;
      rows.push({ productId: pid, date, planned: 0, completed: dayCompleted(0) });
    }
    return computeCarryForward(rows);
  }, [cfEntryRows, cfUpdateRows, scopeProductIds]);

  // Summary — real data only. Planned is the original target; carry
  // forward is inherited shortfall; effective = planned + carry forward.
  const summaryPlanned = metrics.target;
  const cfDay = carryMap.get(selectedDate) ?? null;
  const summaryCarry = cfDay?.carryForward ?? 0;
  const summaryEffective = summaryPlanned + summaryCarry;
  // Actual completed production = the genuine saved Evening Completed
  // (production_entries.completed_qty → metrics.completed, persisted via
  // Save/Set). Intraday production updates are progress history only; the
  // live Production Updates timeline total is the manager's working
  // candidate committed through Save/Set — it is never treated as actual
  // completed production before that commit.
  const summaryCompleted = metrics.completed;
  const summaryRemaining = Math.max(summaryEffective - summaryCompleted, 0);
  const overBy = Math.max(summaryCompleted - summaryEffective, 0);
  const summaryAchievement = pct(summaryCompleted, summaryEffective);
  const barPct =
    summaryEffective > 0 ? Math.min(100, (summaryCompleted / summaryEffective) * 100) : 0;
  const isEvaluated = selectedDate <= todayISO();
  const nextProdDay = nextApplicableDate(carryMap, selectedDate);
  // Evening Completed candidate comes from the live timeline; the saved value lives in
  // production_entries and only changes when the manager clicks Set/Update.
  const eveningCandidate = updatesTotal > 0 ? updatesTotal : metrics.completed;
  const savedEvening = metrics.completed;
  const eveningSet = savedEvening > 0;
  const eveningDiff = eveningCandidate - savedEvening;

  // Managers and production users record production updates (matches RLS:
  // production_updates writes allow role IN ('manager','user')).
  const canManageUpdates = isManager || role?.role === "user";
  const canAddUpdate = canManageUpdates && !!targetProductId;

  const [updateModal, setUpdateModal] = useState<
    { mode: "add" } | { mode: "edit"; update: ProductionUpdate } | null
  >(null);
  const [uTime, setUTime] = useState("");
  const [uQty, setUQty] = useState("");
  const [uNotes, setUNotes] = useState("");
  const [uError, setUError] = useState("");

  const openAddUpdate = () => {
    if (!targetProductId) {
      toast.error("Select a product and sub-product first.");
      return;
    }
    setUTime("");
    setUQty("");
    setUNotes("");
    setUError("");
    setUpdateModal({ mode: "add" });
  };

  const openEditUpdate = (update: ProductionUpdate) => {
    setUTime(fmtTime12(update.update_time));
    setUQty(String(update.quantity));
    setUNotes(update.notes ?? "");
    setUError("");
    setUpdateModal({ mode: "edit", update });
  };

  const closeUpdateModal = () => {
    setUpdateModal(null);
    setUError("");
  };

  // Switching product/sub-product closes any open dialog so the previous
  // product's values can never be viewed or submitted under the new selection.
  useEffect(() => {
    setUpdateModal(null);
    setUError("");
    setReasonModal(null);
    setDelayReason("");
    setReasonError("");
  }, [selectedProduct, selectedSubProduct]);

  const submitUpdate = async () => {
    if (!updateModal) return;
    if (!uTime.trim()) {
      setUError("Time is required.");
      return;
    }
    const time = parseTimeTo24(uTime);
    if (!time) {
      setUError("Enter a valid time, e.g. 03:00 AM or 15:00.");
      return;
    }
    if (!uQty.trim()) {
      setUError("Production quantity is required.");
      return;
    }
    const qty = Number(uQty);
    if (!Number.isFinite(qty) || !Number.isInteger(qty) || qty <= 0 || qty > 1_000_000) {
      setUError("Enter a whole number greater than 0 (max 1,000,000).");
      return;
    }
    if (!targetProductId) {
      setUError("Select a product context first.");
      return;
    }
    if (!selectedDate) {
      setUError("Entry date is required.");
      return;
    }

    try {
      if (updateModal.mode === "add") {
        await addUpdate.mutateAsync({
          product_id: targetProductId,
          entry_date: selectedDate,
          update_time: time,
          quantity: qty,
          notes: uNotes,
        });
        toast.success(`Production update added at ${fmtTime12(time)} (+${qty} units)`);
      } else {
        const u = updateModal.update;
        await editUpdate.mutateAsync({
          id: u.id,
          product_id: u.product_id,
          entry_date: u.entry_date,
          update_time: time,
          quantity: qty,
          notes: uNotes,
        });
        toast.success("Production update updated");
      }
      closeUpdateModal();
    } catch (e: any) {
      setUError(e?.message ?? "Failed to save production update");
    }
  };

  const handleDeleteUpdate = async (update: ProductionUpdate) => {
    if (!window.confirm("Delete this production update? Totals will be recalculated.")) return;
    try {
      await deleteUpdate.mutateAsync({
        id: update.id,
        product_id: update.product_id,
        entry_date: update.entry_date,
        quantity: update.quantity,
      });
      toast.success("Production update deleted");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to delete production update");
    }
  };

  return (
    <AppShell>
      <div className="max-w-xl mx-auto">
        <div className="mb-6">
          <PageTitle>
            Daily <span className="text-gradient">Overview</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground mt-1">
            Filter production by date, product, and sub-product, and update values.
          </p>
          <div className="flex items-center gap-2 text-xs mt-3 px-3 py-2 rounded-lg border border-border/60 bg-secondary/40">
            <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
            <span className="text-muted-foreground">
              {activeOverrides.length > 0 ? (
                <>
                  Override ends:{" "}
                  <span className="font-medium text-foreground">
                    {activeOverrides
                      .map((o: any) => new Date(o.expires_at).toLocaleString())
                      .join(", ")}
                  </span>
                  {" · "}
                  Active overrides:{" "}
                  <span className="font-medium text-foreground">
                    {activeOverrides
                      .map((o: any) => {
                        const productName = o.product?.name ?? o.product_id?.slice(0, 8);
                        return o.target_date ? `${productName} (${o.target_date})` : productName;
                      })
                      .join(", ")}
                  </span>
                </>
              ) : (
                <>
                  Role:{" "}
                  <span className="font-medium text-foreground">{role?.role ?? "loading"}</span>
                </>
              )}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-border/60 bg-secondary/40 p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Layers className="h-3.5 w-3.5" />
              Daily Overview
            </div>
            {(selectedProduct !== ALL || selectedSubProduct !== ALL) && (
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={reset}>
                <RotateCcw className="h-3 w-3 mr-1" /> Reset
              </Button>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">Entry Date</Label>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                value={selectedDate}
                max={todayISO()}
                onChange={(e) => setSelectedDate(e.target.value || todayISO())}
                className="h-9 text-sm bg-background/50"
              />
              {selectedDate !== todayISO() && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-9 px-3 text-xs shrink-0"
                  onClick={() => setSelectedDate(todayISO())}
                >
                  Today
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {isManager
                ? "Managers can edit any date."
                : hasAnyOverride
                  ? "You can edit past dates for the products the manager granted you access to."
                  : "You can view any date, but editing past dates requires a manager-granted override."}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">Product</Label>
            <Select
              value={selectedProduct}
              onValueChange={setSelectedProduct}
              disabled={productDisabled}
            >
              <SelectTrigger className="h-9 text-sm">
                <SelectValue placeholder="Select Product" />
              </SelectTrigger>
              <SelectContent className="bg-popover z-50">
                <SelectItem value={ALL}>All Products</SelectItem>
                {products.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">Sub Product</Label>
            <Select
              value={selectedSubProduct}
              onValueChange={setSelectedSubProduct}
              disabled={subDisabled}
            >
              <SelectTrigger className="h-9 text-sm">
                <SelectValue placeholder={subDisabled ? "—" : "Select Sub Product"} />
              </SelectTrigger>
              <SelectContent className="bg-popover z-50">
                <SelectItem value={ALL}>All Sub Products</SelectItem>
                {filteredSubs.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">Product Code</Label>
            <Input
              readOnly
              value={productCode}
              placeholder="—"
              className="h-9 text-sm bg-background/50"
            />
          </div>

          {showProductDetails ? (
            <>
              <div className="border-t border-border/60 pt-4 mt-1 space-y-3 text-sm">
                {helper && <p className="text-xs text-muted-foreground">{helper}</p>}

                <div className="grid grid-cols-[1fr_7rem_auto] items-center gap-2">
                  <Label className="text-muted-foreground" htmlFor="do-target">
                    Morning Target
                  </Label>
                  <Input
                    id="do-target"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={1000000}
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    disabled={targetDisabled}
                    placeholder={targetDisabled ? String(metrics.target) : "0"}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        setSingleField("target", target);
                      }
                    }}
                    className={`h-9 text-sm text-right tabular-nums ${invalidField === "target" ? "border-destructive ring-1 ring-destructive" : ""}`}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-9 px-3 rounded-md bg-success/15 text-success hover:bg-success/25 border border-success/30"
                    disabled={targetDisabled || settingField === "target"}
                    onClick={() => setSingleField("target", target)}
                  >
                    {settingField === "target" ? "…" : "Set"}
                  </Button>
                </div>

                <div className="grid grid-cols-[1fr_7rem_auto] items-center gap-2">
                  <Label className="text-muted-foreground" htmlFor="do-manpower">
                    Manpower Today
                  </Label>
                  <Input
                    id="do-manpower"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={1000000}
                    value={manpower}
                    onChange={(e) => setManpower(e.target.value)}
                    disabled={manpowerDisabled}
                    placeholder={manpowerDisabled ? String(metrics.manpower) : "0"}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        setSingleField("manpower", manpower);
                      }
                    }}
                    className={`h-9 text-sm text-right tabular-nums ${invalidField === "manpower" ? "border-destructive ring-1 ring-destructive" : ""}`}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-9 px-3 rounded-md bg-success/15 text-success hover:bg-success/25 border border-success/30"
                    disabled={manpowerDisabled || settingField === "manpower"}
                    onClick={() => setSingleField("manpower", manpower)}
                  >
                    {settingField === "manpower" ? "…" : "Set"}
                  </Button>
                </div>

                <div className="space-y-1">
                  <div className="grid grid-cols-[1fr_7rem_auto] items-center gap-2">
                    <Label className="text-muted-foreground" htmlFor="do-completed">
                      Evening Completed
                    </Label>
                    <div
                      id="do-completed"
                      className="flex h-9 items-center justify-end rounded-md border border-border/60 bg-background px-3 text-sm font-medium tabular-nums text-success"
                    >
                      {fmtNum(eveningCandidate)}
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-9 px-3 rounded-md bg-success/15 text-success hover:bg-success/25 border border-success/30"
                      disabled={completedDisabled || settingField === "completed"}
                      onClick={() => setSingleField("completed", String(eveningCandidate))}
                    >
                      {settingField === "completed" ? "…" : "Set"}
                    </Button>
                  </div>
                  <p className="text-right text-xs text-muted-foreground">
                    Automatically calculated from Production Updates
                  </p>
                  {eveningSet && eveningDiff !== 0 && (
                    <p className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-right text-xs text-warning">
                      ⚠ Saved as {fmtNum(savedEvening)} units — timeline total is now{" "}
                      {fmtNum(eveningCandidate)} units. Click Set to update.
                    </p>
                  )}
                </div>
              </div>

              {/* PRODUCTION SUMMARY */}
              <div className="border-t border-border/60 pt-4 mt-1">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">
                  <BarChart3 className="h-3.5 w-3.5" />
                  Production Summary
                </div>
                <div className="rounded-lg border border-border/60 bg-background/50 p-4 text-sm space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Planned Target</span>
                    <span className="tabular-nums font-medium">{fmtNum(summaryPlanned)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Carry Forward</span>
                    <span
                      className={cn(
                        "tabular-nums font-medium",
                        summaryCarry > 0 ? "text-warning" : "text-muted-foreground",
                      )}
                    >
                      {fmtNum(summaryCarry)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-border/50 pt-2">
                    <span className="text-foreground font-medium">Effective Target</span>
                    <span className="tabular-nums font-semibold">{fmtNum(summaryEffective)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                      Completed{" "}
                      <span className="text-[10px] uppercase tracking-wide">
                        (updates + confirmed)
                      </span>
                    </span>
                    <span className="tabular-nums font-medium text-success">
                      {fmtNum(summaryCompleted)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Remaining</span>
                    <span className="tabular-nums font-medium">{fmtNum(summaryRemaining)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Achievement</span>
                    <span className="tabular-nums font-medium">{summaryAchievement}%</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Manpower Today</span>
                    <span className="tabular-nums font-medium">{fmtNum(metrics.manpower)}</span>
                  </div>

                  <div className="pt-2 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {fmtNum(summaryCompleted)} / {fmtNum(summaryEffective)} units
                      </span>
                      <span>{Math.round(barPct)}% Complete</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(barPct)}
                      className="h-2 w-full rounded-full bg-secondary overflow-hidden"
                    >
                      <div
                        className="h-full rounded-full bg-primary transition-all duration-300"
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </div>

                  {/* Shortfall / achieved status (§16) */}
                  {summaryRemaining > 0 && isEvaluated ? (
                    <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2.5">
                      <p className="text-xs font-bold uppercase tracking-wide text-warning flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        Production Shortfall
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        {fmtNum(summaryRemaining)} units will be carried forward to the next
                        applicable production date.
                      </p>
                    </div>
                  ) : overBy > 0 ? (
                    <p className="text-xs font-bold uppercase tracking-wide text-success flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      Target exceeded by {fmtNum(overBy)} units
                    </p>
                  ) : summaryRemaining > 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {fmtNum(summaryRemaining)} units pending for this date.
                    </p>
                  ) : summaryEffective > 0 ? (
                    <p className="text-xs font-bold uppercase tracking-wide text-success flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      Target Achieved
                    </p>
                  ) : null}
                </div>

                {/* Next production date preview (§17) — real Monthly Target data only */}
                {nextProdDay && (
                  <div className="mt-3 rounded-lg border border-border/60 bg-background/50 p-4 text-sm">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                      Next Production Date
                    </p>
                    <p className="text-sm font-semibold mb-2.5">
                      {new Date(`${nextProdDay.date}T00:00:00`).toLocaleDateString(undefined, {
                        day: "2-digit",
                        month: "short",
                      })}
                    </p>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">Planned Target</span>
                        <span className="tabular-nums font-medium">
                          {fmtNum(nextProdDay.planned)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">Carry Forward</span>
                        <span
                          className={cn(
                            "tabular-nums font-medium",
                            nextProdDay.carryForward > 0 ? "text-warning" : "text-muted-foreground",
                          )}
                        >
                          {fmtNum(nextProdDay.carryForward)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-t border-border/50 pt-2">
                        <span className="text-foreground font-medium">Effective Target</span>
                        <span className="tabular-nums font-semibold">
                          {fmtNum(nextProdDay.effective)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* PRODUCTION UPDATES */}
              <div className="border-t border-border/60 pt-4 mt-1">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">
                  <Activity className="h-3.5 w-3.5" />
                  Production Updates
                </div>

                {timelineRows.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border/60 px-4 py-6 text-center">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      No Production Updates
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {targetProductId
                        ? "Record the production completed at specific times during this day."
                        : "Select a product and sub-product to view or record production updates."}
                    </p>
                  </div>
                ) : (
                  <div className="pb-1">
                    {timelineRows.map((row, idx) => {
                      const isLast = idx === timelineRows.length - 1;
                      return (
                        <div key={row.update.id} className="relative pl-7 pb-4 last:pb-0">
                          {!isLast && (
                            <span
                              className="absolute left-[5px] top-4 bottom-0 w-px bg-border"
                              aria-hidden
                            />
                          )}
                          <span
                            className="absolute left-0 top-1.5 h-2.5 w-2.5 rounded-full bg-primary ring-4 ring-primary/15"
                            aria-hidden
                          />
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="text-xs font-semibold tabular-nums text-foreground">
                                  {fmtTime12(row.update.update_time)}
                                </span>
                                <span className="text-xs font-medium text-success">
                                  +{fmtNum(row.update.quantity)} units
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  Total {fmtNum(row.total)}
                                </span>
                              </div>
                              {row.update.notes && (
                                <p className="text-xs text-muted-foreground mt-0.5 break-words">
                                  {row.update.notes}
                                </p>
                              )}
                            </div>
                            {canManageUpdates && (
                              <div className="flex items-center gap-1 shrink-0">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => openEditUpdate(row.update)}
                                >
                                  <Pencil className="h-3 w-3 mr-1" />
                                  Edit
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                  disabled={deleteUpdate.isPending}
                                  onClick={() => handleDeleteUpdate(row.update)}
                                >
                                  <Trash2 className="h-3 w-3 mr-1" />
                                  Delete
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {canManageUpdates ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full mt-3 h-9 text-sm"
                    disabled={!canAddUpdate}
                    onClick={openAddUpdate}
                  >
                    <Plus className="h-4 w-4 mr-1" />
                    Add Production Update
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground mt-3">
                    Only managers and production users can record production updates.
                  </p>
                )}
              </div>

              <div className="border-t border-border/60 pt-4 mt-1 space-y-3 text-sm">
                <Button
                  onClick={onSave}
                  disabled={completedDisabled || upsert.isPending}
                  className="w-full"
                >
                  <Save className="h-4 w-4 mr-2" />
                  {upsert.isPending ? "Saving…" : "Save"}
                </Button>

                {targetProductId && (
                  <div
                    className={`flex items-center gap-2 text-xs px-2 py-1.5 rounded-md ${
                      eveningCandidate > 0
                        ? "bg-success/10 text-success"
                        : "bg-warning/10 text-warning"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${eveningCandidate > 0 ? "bg-success" : "bg-warning"}`}
                    />
                    {eveningCandidate > 0
                      ? isPastDate
                        ? "Evening target recorded for this date"
                        : "Production completed — Inventory, Quality, and Sales are enabled"
                      : metrics.target > 0
                        ? isPastDate
                          ? "Evening target not recorded for this date"
                          : "Production in progress — Set Evening Completed to enable Inventory, Quality, and Sales"
                        : "Set Morning Target first"}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="border-t border-border/60 pt-4 mt-1">
              <p className="text-sm text-muted-foreground text-center py-6">
                Select a product to view this date's production details.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit Production Update modal */}
      <Dialog
        open={updateModal !== null}
        onOpenChange={(open) => {
          if (!open) closeUpdateModal();
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {updateModal?.mode === "edit" ? "Edit Production Update" : "Add Production Update"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pu-time">Time</Label>
              <TimeClockField
                id="pu-time"
                value={parseTimeTo24(uTime) ?? ""}
                onPick={(hhmm) => {
                  setUTime(fmtTime12(hhmm));
                  setUError("");
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pu-qty">Production Completed</Label>
              <Input
                id="pu-qty"
                type="number"
                inputMode="numeric"
                min={1}
                max={1000000}
                value={uQty}
                onChange={(e) => {
                  setUQty(e.target.value);
                  setUError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitUpdate();
                  }
                }}
                className="h-9 text-sm"
                placeholder="e.g. 14"
              />
              <p className="text-xs text-muted-foreground">
                Quantity produced since the previous update.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pu-notes">Notes (optional)</Label>
              <Input
                id="pu-notes"
                value={uNotes}
                onChange={(e) => setUNotes(e.target.value)}
                maxLength={300}
                className="h-9 text-sm"
                placeholder="Any remarks for this update"
              />
            </div>
            {uError && <p className="text-sm text-destructive">{uError}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={closeUpdateModal}>
                Cancel
              </Button>
              <Button onClick={submitUpdate} disabled={addUpdate.isPending || editUpdate.isPending}>
                {addUpdate.isPending || editUpdate.isPending
                  ? "Saving…"
                  : updateModal?.mode === "edit"
                    ? "Save Update"
                    : "Add Update"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Reason for delay modal */}
      <Dialog
        open={reasonModal !== null}
        onOpenChange={(open) => {
          if (!open) {
            setReasonModal(null);
            setDelayReason("");
            setReasonError("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reason for Delay</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Completed ({reasonModal?.payload.completed_qty}) is less than Target (
              {reasonModal?.payload.target_qty}). Please explain the reason for the shortfall.
            </p>
            <textarea
              className="w-full min-h-[100px] rounded-lg border border-border bg-background p-3 text-sm resize-y focus:outline-none focus:ring-2 focus:ring-primary"
              placeholder="Enter the reason for the delay..."
              value={delayReason}
              onChange={(e) => {
                setDelayReason(e.target.value);
                setReasonError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submitWithReason();
                }
              }}
              autoFocus
            />
            {reasonError && <p className="text-sm text-destructive">{reasonError}</p>}
            <div className="flex justify-end gap-3">
              <Button
                variant="outline"
                onClick={() => {
                  setReasonModal(null);
                  setDelayReason("");
                  setReasonError("");
                }}
              >
                Cancel
              </Button>
              <Button onClick={submitWithReason} disabled={upsert.isPending}>
                {upsert.isPending ? "Saving…" : "Submit"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
