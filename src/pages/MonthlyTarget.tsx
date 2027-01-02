import { useMemo, useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { CalendarIcon, Package, AlertTriangle, ShoppingCart, ChevronDown } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { monthlyRequirement } from "@/lib/monthly-requirement";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { useProducts } from "@/hooks/useProduction";
import { useRole } from "@/hooks/useRole";
import { useBranch } from "@/hooks/useBranch";
import { useCreateActivityLog } from "@/hooks/useActivityLog";
import {
  computeCarryForward,
  dayCompleted,
  type CarryForwardDay,
  type CarryForwardRow,
} from "@/lib/carryForward";
import { toast } from "sonner";
import {
  Target as TargetIcon,
  Loader2,
  Calendar as CalendarWeek,
  Save,
  BarChart3,
  Pencil,
} from "lucide-react";

type SubProduct = { id: string; product_id: string; name: string; code: string | null };
type MonthlyTargetRow = {
  id: string;
  branch_id: string | null;
  product_id: string;
  sub_product_id: string | null;
  year: number;
  month: number;
  target_qty: number;
  customer_requirement: number;
};
type WeeklyTargetRow = {
  id: string;
  branch_id: string | null;
  product_id: string;
  sub_product_id: string | null;
  year: number;
  month: number;
  week_number: number;
  week_start: string;
  week_end: string;
  target_qty: number;
  notes: string | null;
};
type EntryRow = {
  id: string;
  product_id: string;
  entry_date: string;
  completed_qty: number;
  target_qty: number;
  manpower: number | null;
  delay_reason: string | null;
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const toISO = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const getWeekNumber = (d: Date): number => {
  const date = new Date(d.getTime());
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + 3 - ((date.getDay() + 6) % 7));
  const week1 = new Date(date.getFullYear(), 0, 4);
  return (
    1 +
    Math.round(((date.getTime() - week1.getTime()) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7)
  );
};

const getWeekDates = (year: number, weekNumber: number): { start: Date; end: Date } => {
  const jan4 = new Date(year, 0, 4);
  const startOfWeek1 = new Date(jan4.getTime() - ((jan4.getDay() + 6) % 7) * 86400000);
  const weekStart = new Date(startOfWeek1.getTime() + (weekNumber - 1) * 7 * 86400000);
  const weekEnd = new Date(weekStart.getTime() + 6 * 86400000);
  return { start: weekStart, end: weekEnd };
};

const formatShortDate = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;

// UI-only: rows per page for the Daily Production Plan table.
const DAILY_PAGE_SIZE = 6;

// Product-scope matcher shared by display rows and the carry-forward chain
// (carry-forward must never cross products or sub-products).
const matchesSelection = (
  pid: string,
  productId: string,
  subProductId: string,
  subProducts: SubProduct[],
) => {
  if (productId === "ALL") return true;
  if (subProductId !== "ALL") return pid === subProductId;
  const isSelf = pid === productId;
  const isSub = subProducts.some((s) => s.id === pid && s.product_id === productId);
  return isSelf || isSub;
};

export default function MonthlyTarget() {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const { role } = useRole();
  const { data: products = [] } = useProducts();

  const now = new Date();
  const [year, setYear] = useState<number>(now.getFullYear());
  const [month, setMonth] = useState<number>(now.getMonth() + 1); // 1-12
  const [selectedDate, setSelectedDate] = useState<Date>(now);
  const [productId, setProductId] = useState<string>("ALL");
  const [subProductId, setSubProductId] = useState<string>("ALL");
  const [inputDailyTarget, setInputDailyTarget] = useState<string>("");
  const [dailyPage, setDailyPage] = useState<number>(1);

  // Weekly target state
  const [weeklyInputTarget, setWeeklyInputTarget] = useState<string>("");
  const [weeklyModalOpen, setWeeklyModalOpen] = useState<boolean>(false);
  const [custReqModalOpen, setCustReqModalOpen] = useState<boolean>(false);
  const [dailyModalOpen, setDailyModalOpen] = useState<boolean>(false);
  const [selectedWeek, setSelectedWeek] = useState<number>(getWeekNumber(now));

  // Customer Requirement state
  const [custReqInput, setCustReqInput] = useState<string>("");

  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products", "monthly-target"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sub_products")
        .select("id, product_id, name, code")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as SubProduct[];
    },
  });

  const filteredSubs = useMemo(
    () => (productId !== "ALL" ? subProducts.filter((s) => s.product_id === productId) : []),
    [subProducts, productId],
  );

  const monthStart = useMemo(() => toISO(new Date(year, month - 1, 1)), [year, month]);
  const daysInMonth = useMemo(() => new Date(year, month, 0).getDate(), [year, month]);
  const monthEnd = useMemo(
    () => toISO(new Date(year, month - 1, daysInMonth)),
    [year, month, daysInMonth],
  );

  // Keep selectedDate within the chosen month
  useEffect(() => {
    if (selectedDate.getFullYear() !== year || selectedDate.getMonth() + 1 !== month) {
      setSelectedDate(new Date(year, month - 1, 1));
    }
  }, [year, month]);

  const { data: targets = [] } = useQuery({
    queryKey: ["monthly_targets", branchId, year, month],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("monthly_targets")
        .select("*")
        .eq("year", year)
        .eq("month", month);
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as MonthlyTargetRow[];
    },
  });

  // Current finished product stock for the selected product
  const targetProduct = productId !== "ALL" ? productId : null;
  const { data: stockData } = useQuery({
    queryKey: ["inventory", branchId, "monthly-plan", targetProduct],
    enabled: !!branchId && !!targetProduct,
    queryFn: async () => {
      if (!targetProduct) return null;
      const { data, error } = await supabase
        .from("inventory")
        .select("quantity")
        .eq("branch_id", branchId!)
        .eq("product_id", targetProduct)
        .maybeSingle();
      if (error) throw error;
      return data as { quantity: number } | null;
    },
  });

  const currentStock = stockData?.quantity ?? 0;

  // Current customer requirement for the selected product/month
  const existingTarget = useMemo(() => {
    if (productId === "ALL") return null;
    const subId = subProductId !== "ALL" ? subProductId : null;
    return targets.find((t) => t.product_id === productId && (t.sub_product_id ?? null) === subId);
  }, [targets, productId, subProductId]);

  // Chain seed: include ~90 days before the month so a shortfall from an
  // earlier production date still carries into this month (calculated, not stored).
  const chainStart = useMemo(() => {
    const d = new Date(year, month - 1, 1);
    d.setDate(d.getDate() - 90);
    return toISO(d);
  }, [year, month]);

  const { data: entries = [] } = useQuery({
    queryKey: ["monthly_entries_readonly", branchId, monthStart, monthEnd],
    enabled: !!branchId,
    queryFn: async () => {
      let q = supabase
        .from("production_entries")
        .select("id, product_id, entry_date, completed_qty, target_qty, manpower, delay_reason")
        .gte("entry_date", chainStart)
        .lte("entry_date", monthEnd);
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as EntryRow[];
    },
  });

  const { completed, extraStock, planTarget, productionRequired } = useMemo(
    () => monthlyRequirement(Number(custReqInput) || 0, currentStock,
      entries.filter(e => matchesSelection(e.product_id, productId, subProductId, subProducts)),
      monthStart, monthEnd),
    [custReqInput, currentStock, entries, productId, subProductId, subProducts, monthStart, monthEnd],
  );

  // Process 3: BOM → Raw Material Requirement
  type BomRow = {
    id: string;
    product_id: string;
    raw_material_id: string;
    quantity: number;
    raw_material?: { id: string; name: string; unit: string | null } | null;
  };
  const isSubProductSelected = subProductId !== "ALL";
  const { data: bomMaterials = [] } = useQuery({
    queryKey: ["product_materials_bom", productId, subProductId],
    enabled: !!targetProduct && !!branchId,
    queryFn: async () => {
      let query;
      if (isSubProductSelected) {
        query = (supabase as any)
          .from("sub_product_materials")
          .select("*, raw_material:raw_materials(id, name, unit)")
          .eq("sub_product_id", subProductId);
      } else {
        query = (supabase as any)
          .from("product_materials")
          .select("*, raw_material:raw_materials(id, name, unit)")
          .eq("product_id", productId);
      }
      const { data, error } = await query;
      if (error) throw error;
      return data as BomRow[];
    },
  });

  const materialRequirements = useMemo(() => {
    if (productionRequired <= 0 || bomMaterials.length === 0) return [];
    return bomMaterials.map((bm) => ({
      name: bm.raw_material?.name ?? "—",
      unit: bm.raw_material?.unit ?? "pcs",
      qtyPerUnit: bm.quantity,
      totalRequired: bm.quantity * productionRequired,
      rawMaterialId: bm.raw_material_id,
    }));
  }, [bomMaterials, productionRequired]);

  // Process 4: Raw Material Shortage
  type RawStockRow = { id: string; raw_material_id: string; quantity: number };
  const { data: rawStock = [] } = useQuery({
    queryKey: ["raw_material_stock_bom", branchId],
    enabled: !!branchId && materialRequirements.length > 0,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("raw_material_stock")
        .select("id, raw_material_id, quantity")
        .eq("branch_id", branchId!);
      if (error) throw error;
      return data as RawStockRow[];
    },
  });

  const materialShortages = useMemo(() => {
    if (materialRequirements.length === 0) return [];
    return materialRequirements.map((m) => {
      const stockRow = rawStock.find((s) => s.raw_material_id === m.rawMaterialId);
      const available = stockRow?.quantity ?? 0;
      const shortage = Math.max(0, m.totalRequired - available);
      return { ...m, available, shortage };
    });
  }, [materialRequirements, rawStock]);

  const hasShortages = materialShortages.some((m) => m.shortage > 0);

  const createPurchaseRequests = useMutation({
    mutationFn: async () => {
      if (!branchId) throw new Error("No branch selected.");
      const shortageItems = materialShortages.filter((m) => m.shortage > 0);
      if (shortageItems.length === 0) throw new Error("No shortages to request.");
      const user = (await supabase.auth.getUser()).data.user;
      const targetProductId = subProductId !== "ALL" ? subProductId : productId;
      const effectiveProductId = targetProductId !== "ALL" ? targetProductId : null;

      // Duplicate check: find existing active requests for same product + raw_material
      const { data: existingRows, error: requestError } = await (supabase as any)
        .from("purchase_requests")
        .select("raw_material_id, product_id, quantity, status")
        .eq("branch_id", branchId)
        .in("status", ["pending", "approved", "purchased"]);
      if (requestError) throw requestError;

      const existingSet = new Set(
        (existingRows ?? []).map((r: any) => `${r.raw_material_id}|||${r.product_id ?? ""}`),
      );

      const newItems = shortageItems.filter(
        (m) => !existingSet.has(`${m.rawMaterialId}|||${effectiveProductId ?? ""}`),
      );

      if (newItems.length === 0) {
        toast.info("Purchase requests already exist for all shortage items.");
        return;
      }

      const today = new Date();
      const weekStart = new Date(today);
      weekStart.setDate(today.getDate() - ((today.getDay() + 6) % 7));
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      const ws = toISO(weekStart);
      const we = toISO(weekEnd);

      const rows = newItems.map((m) => ({
        branch_id: branchId,
        raw_material_id: m.rawMaterialId,
        product_id: effectiveProductId,
        quantity: Math.ceil(m.shortage),
        unit: m.unit,
        week_start: ws,
        week_end: we,
        status: "pending",
        priority: "normal" as const,
        notes: `Auto-generated from Monthly Target — BOM: ${m.totalRequired} ${m.unit} (production: ${productionRequired} units) — Stock: ${m.available} ${m.unit}`,
        requested_by: user?.id ?? null,
      }));
      const { data: inserted, error } = await (supabase as any)
        .from("purchase_requests")
        .insert(rows)
        .select("id");
      if (error) throw error;

      // Send notification to Purchase role (non-blocking)
      // WhatsApp is auto-queued by database trigger on notifications table
      try {
        const materialList = newItems.map((m) => `${m.name} - ${Math.ceil(m.shortage)} ${m.unit}`).join("\n");
        const productName = filteredSubs.find((s) => s.id === subProductId)?.name ??
          products.find((p) => p.id === targetProduct)?.name ?? "Unknown";
        await (supabase as any).rpc("create_notification", {
          p_branch_id: branchId,
          p_type: "purchase_request",
          p_title: "New Raw Material Purchase Request",
          p_message: `Product: ${productName}\nProduction Required: ${productionRequired} units\nMaterials:\n${materialList}\n\nTotal: ${newItems.length} request(s) require action.`,
          p_reference_id: inserted?.[0]?.id ?? null,
          p_target_role: "purchase",
          p_priority: "WARNING",
          p_module: "purchase",
        });
      } catch (notifErr) {
        console.error("Notification failed (non-blocking):", notifErr);
      }

      const skipped = shortageItems.length - newItems.length;
      if (skipped > 0) {
        toast.success(`${newItems.length} purchase request(s) created. ${skipped} already exist.`);
      } else {
        toast.success(`${newItems.length} purchase request(s) created.`);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["purchase_requests"] });
      qc.invalidateQueries({ queryKey: ["workflow_stats"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to create purchase requests"),
  });

  // Sync customer requirement input when selection changes
  useEffect(() => {
    if (existingTarget) {
      setCustReqInput(String(existingTarget.customer_requirement ?? 0));
    } else {
      setCustReqInput("");
    }
  }, [existingTarget?.id, productId, subProductId]);

  // Production Updates totals per date (completed production source, §13)
  const { data: cfUpdateRows = [] } = useQuery({
    queryKey: ["carry_forward_updates", branchId, chainStart, monthEnd],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("production_updates")
        .select("product_id, entry_date, quantity")
        .gte("entry_date", chainStart)
        .lte("entry_date", monthEnd);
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

  // Weekly targets for this month
  const { data: weeklyTargets = [] } = useQuery({
    queryKey: ["weekly_targets", branchId, year, month],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("weekly_targets")
        .select("*")
        .eq("year", year)
        .eq("month", month);
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as WeeklyTargetRow[];
    },
  });

  // Calculate weeks in the selected month (sequential: Week 1, 2, 3, 4/5)
  const weeksInMonth = useMemo(() => {
    const weeks: {
      weekIndex: number;
      isoWeek: number;
      start: Date;
      end: Date;
      label: string;
    }[] = [];
    const totalDays = new Date(year, month, 0).getDate();
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month - 1, totalDays);

    // Group days by ISO week number
    const weekGroups = new Map<number, number[]>();
    for (let d = 1; d <= totalDays; d++) {
      const date = new Date(year, month - 1, d);
      const wn = getWeekNumber(date);
      if (!weekGroups.has(wn)) weekGroups.set(wn, []);
      weekGroups.get(wn)!.push(d);
    }

    let weekIndex = 1;
    for (const [isoWeek, days] of weekGroups) {
      const firstDay = new Date(year, month - 1, days[0]);
      const lastDay = new Date(year, month - 1, days[days.length - 1]);
      // Clamp to month boundaries
      const start = firstDay < monthStart ? monthStart : firstDay;
      const end = lastDay > monthEnd ? monthEnd : lastDay;
      weeks.push({
        weekIndex,
        isoWeek,
        start,
        end,
        label: `Week ${weekIndex} (${formatShortDate(start)} - ${formatShortDate(end)})`,
      });
      weekIndex++;
    }
    return weeks;
  }, [year, month]);

  // Sync selectedWeek when month changes
  useEffect(() => {
    if (weeksInMonth.length > 0 && !weeksInMonth.find((w) => w.isoWeek === selectedWeek)) {
      setSelectedWeek(weeksInMonth[0].isoWeek);
    }
  }, [weeksInMonth, selectedWeek]);

  // Upsert weekly target
  const upsertWeeklyTarget = useMutation({
    mutationFn: async () => {
      if (role?.role !== "manager") throw new Error("Only managers can edit targets.");
      if (!branchId) throw new Error("No active branch selected.");
      if (productId === "ALL")
        throw new Error("Select a specific product to save a weekly target.");
      const qty = Number(weeklyInputTarget);
      if (!Number.isFinite(qty) || qty < 0) throw new Error("Enter a valid target");
      const targetProductId = subProductId !== "ALL" ? subProductId : productId;
      const weekInfo = weeksInMonth.find((w) => w.isoWeek === selectedWeek);
      if (!weekInfo) throw new Error("Invalid week");

      // Ensure product exists in products table
      const { data: prodExists } = await supabase
        .from("products")
        .select("id")
        .eq("id", targetProductId)
        .maybeSingle();
      if (!prodExists) {
        const { data: sub } = await supabase
          .from("sub_products")
          .select("id, name, code, product_id, product:products(branch_id, unit)")
          .eq("id", targetProductId)
          .maybeSingle();
        if (sub) {
          await (supabase as any).from("products").insert({
            id: sub.id,
            name: sub.name,
            code: sub.code ?? null,
            branch_id: sub.product?.branch_id ?? branchId,
            unit: sub.product?.unit ?? "pcs",
            active: false,
          });
        }
      }

      // Full unique scope: branch, product, sub-product, year, month, ISO week
      // — so the update can never hit another branch's or another month's row
      // when identical products exist across branches/months.
      let lookupQ = (supabase as any)
        .from("weekly_targets")
        .select("id")
        .eq("product_id", productId)
        .eq("year", year)
        .eq("month", month)
        .eq("week_number", selectedWeek);
      lookupQ =
        subProductId !== "ALL"
          ? lookupQ.eq("sub_product_id", subProductId)
          : lookupQ.is("sub_product_id", null);
      lookupQ = lookupQ.eq("branch_id", branchId);
      const { data: existing, error: lookupError } = await lookupQ.maybeSingle();
      if (lookupError) throw lookupError;

      if (existing?.id) {
        const { error } = await (supabase as any)
          .from("weekly_targets")
          .update({ target_qty: Math.floor(qty) })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const { error } = await (supabase as any).from("weekly_targets").insert({
          product_id: productId,
          sub_product_id: subProductId !== "ALL" ? subProductId : null,
          year,
          month,
          week_number: selectedWeek,
          week_start: toISO(weekInfo.start),
          week_end: toISO(weekInfo.end),
          target_qty: Math.floor(qty),
          branch_id: branchId,
        });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      const weekInfo = weeksInMonth.find((w) => w.isoWeek === selectedWeek);
      toast.success(`Weekly target saved for ${weekInfo?.label ?? `week ${selectedWeek}`}`);
      qc.invalidateQueries({ queryKey: ["weekly_targets"] });
      setWeeklyModalOpen(false);
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to save weekly target"),
  });

  // Sync weekly input when selection changes
  useEffect(() => {
    const targetProductId = subProductId !== "ALL" ? subProductId : productId;
    if (targetProductId === "ALL") {
      setWeeklyInputTarget("");
      return;
    }
    // Calculate weekly target from entries
    const weekInfo = weeksInMonth.find((w) => w.isoWeek === selectedWeek);
    if (weekInfo) {
      const weekStartStr = toISO(weekInfo.start);
      const weekEndStr = toISO(weekInfo.end);
      const weekTotal = entries
        .filter((e) => {
          const matchProd =
            subProductId !== "ALL"
              ? e.product_id === subProductId
              : e.product_id === productId ||
                subProducts.some((s) => s.id === e.product_id && s.product_id === productId);
          return matchProd && e.entry_date >= weekStartStr && e.entry_date <= weekEndStr;
        })
        .reduce((sum, e) => sum + (e.target_qty || 0), 0);
      setWeeklyInputTarget(weekTotal > 0 ? String(weekTotal) : "");
    } else {
      setWeeklyInputTarget("");
    }
  }, [entries, selectedWeek, productId, subProductId, weeksInMonth, subProducts]);

  // Default monthly target (fallback for days that don't have a per-day override)
  const defaultDailyTarget = useMemo(() => {
    if (productId === "ALL") {
      return targets.reduce((sum, t) => sum + t.target_qty, 0);
    } else if (subProductId === "ALL") {
      return targets
        .filter((t) => t.product_id === productId)
        .reduce((sum, t) => sum + t.target_qty, 0);
    } else {
      const t = targets.find(
        (t) => t.product_id === productId && t.sub_product_id === subProductId,
      );
      return t ? t.target_qty : 0;
    }
  }, [targets, productId, subProductId]);

  const matchEntry = (e: EntryRow) =>
    matchesSelection(e.product_id, productId, subProductId, subProducts);

  // Carry-forward is CALCULATED from planned targets + completed production.
  // One chain per product (never crosses products), branch-scoped by the
  // queries above. Planned targets are never modified.
  const carryDays = useMemo(() => {
    const updatesByDay = new Map<string, number>();
    for (const u of cfUpdateRows) {
      const k = `${u.product_id}|||${u.entry_date}`;
      updatesByDay.set(k, (updatesByDay.get(k) ?? 0) + (u.quantity ?? 0));
    }
    const chainRows: CarryForwardRow[] = [];
    const seen = new Set<string>();
    for (const e of entries) {
      if (!matchesSelection(e.product_id, productId, subProductId, subProducts)) continue;
      const k = `${e.product_id}|||${e.entry_date}`;
      seen.add(k);
      chainRows.push({
        productId: e.product_id,
        date: e.entry_date,
        planned: e.target_qty || 0,
        completed: dayCompleted(e.completed_qty || 0),
      });
    }
    for (const [k, sum] of updatesByDay) {
      if (seen.has(k)) continue;
      const [pid, date] = k.split("|||");
      if (!matchesSelection(pid, productId, subProductId, subProducts)) continue;
      chainRows.push({ productId: pid, date, planned: 0, completed: dayCompleted(0) });
    }
    return computeCarryForward(chainRows);
  }, [entries, cfUpdateRows, productId, subProductId, subProducts]);

  // Per-day target for selected date (sum across matching entries on that date)
  const selectedDateISO = useMemo(() => toISO(selectedDate), [selectedDate]);
  const selectedDateTarget = useMemo(() => {
    const sum = entries
      .filter((e) => e.entry_date === selectedDateISO && matchEntry(e))
      .reduce((s, e) => s + (e.target_qty || 0), 0);
    return sum;
  }, [entries, selectedDateISO, productId, subProductId, subProducts]);

  // Sync input when selection changes
  useEffect(() => {
    const val = selectedDateTarget || 0;
    setInputDailyTarget(String(val));
  }, [selectedDateTarget, defaultDailyTarget, productId, subProductId, selectedDateISO]);

  const logActivity = useCreateActivityLog();

  // Save the monthly customer requirement only — daily and weekly targets are
  // scheduled separately by the manager and are never changed here.
  const saveCustReq = useMutation({
    mutationFn: async () => {
      if (role?.role !== "manager") throw new Error("Only managers can edit requirements.");
      if (productId === "ALL") throw new Error("Select a specific product.");
      const cr = Number(custReqInput);
      if (!Number.isFinite(cr) || cr < 0)
        throw new Error("Enter a valid customer requirement quantity.");

      const subId = subProductId !== "ALL" ? subProductId : null;
      let lookupQ = (supabase as any)
        .from("monthly_targets")
        .select("id")
        .eq("product_id", productId)
        .eq("year", year)
        .eq("month", month);
      if (subId) lookupQ = lookupQ.eq("sub_product_id", subId);
      else lookupQ = lookupQ.is("sub_product_id", null);
      if (branchId) lookupQ = lookupQ.eq("branch_id", branchId);
      else lookupQ = lookupQ.is("branch_id", null);
      const { data: existing, error: lookupError } = await lookupQ.maybeSingle();
      if (lookupError) throw lookupError;

      if (existing?.id) {
        const { error } = await (supabase as any)
          .from("monthly_targets")
          .update({ customer_requirement: Math.floor(cr) })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const user = (await supabase.auth.getUser()).data.user;
        const { error } = await (supabase as any).from("monthly_targets").insert({
          branch_id: branchId,
          product_id: productId,
          sub_product_id: subId,
          year,
          month,
          customer_requirement: Math.floor(cr),
          created_by: user?.id ?? null,
        });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success("Customer requirement saved.");
      setCustReqModalOpen(false);
      qc.invalidateQueries({ queryKey: ["monthly_targets"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to save"),
  });

  const upsertDailyTarget = useMutation({
    mutationFn: async () => {
      if (role?.role !== "manager") throw new Error("Only managers can edit targets.");
      if (productId === "ALL") throw new Error("Select a specific product to save a target.");
      const qty = Number(inputDailyTarget);
      if (!Number.isFinite(qty) || qty < 0) throw new Error("Enter a valid target");
      // Save against sub-product if chosen, otherwise against the product itself
      const targetProductId = subProductId !== "ALL" ? subProductId : productId;

      // Make sure the products row exists for this id (sub-product mirror)
      const { data: prodExists } = await supabase
        .from("products")
        .select("id")
        .eq("id", targetProductId)
        .maybeSingle();
      if (!prodExists) {
        const { data: sub } = await supabase
          .from("sub_products")
          .select("id, name, code, product_id, product:products(branch_id, unit)")
          .eq("id", targetProductId)
          .maybeSingle();
        if (sub) {
          await (supabase as any).from("products").insert({
            id: sub.id,
            name: sub.name,
            code: sub.code ?? null,
            branch_id: sub.product?.branch_id ?? branchId,
            unit: sub.product?.unit ?? "pcs",
            active: false,
          });
        }
      }

      const { data: existing } = await (supabase as any)
        .from("production_entries")
        .select("id")
        .eq("product_id", targetProductId)
        .eq("entry_date", selectedDateISO)
        .maybeSingle();

      if (existing?.id) {
        const { error } = await (supabase as any)
          .from("production_entries")
          .update({ target_qty: Math.floor(qty) })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const user = (await supabase.auth.getUser()).data.user;
        const { error } = await (supabase as any).from("production_entries").insert({
          product_id: targetProductId,
          entry_date: selectedDateISO,
          target_qty: Math.floor(qty),
          completed_qty: 0,
          branch_id: branchId,
          created_by: user?.id ?? null,
        });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      supabase.auth.getUser().then(({ data: userData }) => {
        logActivity.mutate({
          branch_id: branchId ?? undefined,
          product_id: subProductId !== "ALL" ? subProductId : productId,
          action: "target_set",
          description: `Daily target set to ${inputDailyTarget} for ${subProductId !== "ALL" ? "sub-product" : "product"} on ${format(selectedDate, "PPP")}`,
          user_name: userData?.user?.email?.split("@")[0] ?? "Unknown",
        });
      });
      toast.success(`Target saved for ${format(selectedDate, "PPP")}`);
      setDailyModalOpen(false);
      qc.invalidateQueries({ queryKey: ["monthly_entries_readonly"] });
      qc.invalidateQueries({ queryKey: ["entries"] });
      qc.invalidateQueries({ queryKey: ["carry_forward_entries"] });
      qc.invalidateQueries({ queryKey: ["weekly_targets"] });
      qc.invalidateQueries({ queryKey: ["monthly_targets"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to save target"),
  });

  // Sync weekly input when selection changes

  const autoMonthlyTarget = useMemo(() => {
    // Sum per-day targets across the month (use override if set, else default)
    let total = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const dayTarget = entries
        .filter((e) => e.entry_date === dateStr && matchEntry(e))
        .reduce((s, e) => s + (e.target_qty || 0), 0);
      total += dayTarget || 0;
    }
    return total;
  }, [daysInMonth, year, month, entries, productId, subProductId, subProducts, defaultDailyTarget]);

  const todayISOStr = toISO(new Date());

  const rows = useMemo(() => {
    const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);

    return days.map((day) => {
      const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const matching = entries.filter((e) => e.entry_date === dateStr && matchEntry(e));
      const hasEntry = matching.length > 0;
      const actualProd = matching.reduce((sum, e) => sum + (e.completed_qty || 0), 0);
      const dayTargetOverride = matching.reduce((sum, e) => sum + (e.target_qty || 0), 0);
      const dayTarget = dayTargetOverride || 0;
      const hasManpower = matching.some((e) => e.manpower != null);
      const manpower = matching.reduce((sum, e) => sum + (e.manpower || 0), 0);
      const delayReasons = matching
        .map((e) => e.delay_reason)
        .filter((r): r is string => r != null);
      const delayReason = delayReasons.length > 0 ? delayReasons.join("; ") : null;

      const isFuture = dateStr > todayISOStr;

      // Carry-forward / effective target (calculated — original plan untouched)
      const cfDay = carryDays.get(dateStr);
      const carryForward = cfDay?.carryForward ?? 0;
      const effective = cfDay?.effective ?? dayTarget;
      const remaining = cfDay?.remaining ?? 0;

      let status:
        | "Achieved"
        | "Not Achieved"
        | "Pending"
        | "No Target Set"
        | "No Data Set"
        | "Shortfall" = "Pending";
      if (!hasEntry && dayTarget === 0) status = "No Target Set";
      else if (hasEntry) {
        if (dayTarget > 0 && actualProd >= dayTarget) status = "Achieved";
        else if (dayTarget === 0 && actualProd > 0) status = "Achieved";
        else if (!hasManpower) status = "No Data Set";
        else status = "Not Achieved";
      }
      // Shortfall is measured against the EFFECTIVE target (planned + carry forward)
      if (remaining > 0 && (status === "Not Achieved" || status === "Achieved")) {
        status = "Shortfall";
      }

      return {
        day,
        dateStr,
        target: dayTarget,
        carryForward,
        effective,
        remaining,
        actual: actualProd,
        manpower,
        hasManpower,
        hasEntry,
        isFuture,
        status,
        delayReason,
      };
    });
  }, [
    daysInMonth,
    year,
    month,
    entries,
    carryDays,
    productId,
    subProductId,
    subProducts,
    defaultDailyTarget,
    todayISOStr,
  ]);

  type EditField = "completed" | "manpower";
  const [editingCell, setEditingCell] = useState<{ day: number; field: EditField } | null>(null);
  const [editValue, setEditValue] = useState<string>("");

  // Reason-for-delay modal
  const [reasonModal, setReasonModal] = useState<{
    dateStr: string;
    targetQty: number;
    completedQty: number;
  } | null>(null);
  const [delayReason, setDelayReason] = useState("");
  const [reasonError, setReasonError] = useState("");

  const upsertCompleted = useMutation({
    mutationFn: async (args: {
      dateStr: string;
      field: EditField;
      qty: number;
      delay_reason?: string | null;
    }) => {
      if (role?.role !== "manager") throw new Error("Only managers can edit.");
      if (productId === "ALL") throw new Error("Select a specific product to update.");
      const qty = args.qty;
      if (!Number.isFinite(qty) || qty < 0) throw new Error("Enter a valid number");
      const targetProductId = subProductId !== "ALL" ? subProductId : productId;

      const { data: prodExists } = await supabase
        .from("products")
        .select("id")
        .eq("id", targetProductId)
        .maybeSingle();
      if (!prodExists) {
        const { data: sub } = await supabase
          .from("sub_products")
          .select("id, name, code, product_id, product:products(branch_id, unit)")
          .eq("id", targetProductId)
          .maybeSingle();
        if (sub) {
          await (supabase as any).from("products").insert({
            id: sub.id,
            name: sub.name,
            code: sub.code ?? null,
            branch_id: sub.product?.branch_id ?? branchId,
            unit: sub.product?.unit ?? "pcs",
            active: false,
          });
        }
      }

      const { data: existing } = await (supabase as any)
        .from("production_entries")
        .select("id")
        .eq("product_id", targetProductId)
        .eq("entry_date", args.dateStr)
        .maybeSingle();

      const patch: Record<string, any> =
        args.field === "manpower"
          ? { manpower: Math.floor(qty) }
          : { completed_qty: Math.floor(qty) };
      if (args.delay_reason !== undefined) patch.delay_reason = args.delay_reason;

      if (existing?.id) {
        const { error } = await (supabase as any)
          .from("production_entries")
          .update(patch)
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const user = (await supabase.auth.getUser()).data.user;
        const insertRow: Record<string, any> = {
          product_id: targetProductId,
          entry_date: args.dateStr,
          target_qty: Math.floor(defaultDailyTarget || 0),
          completed_qty: 0,
          branch_id: branchId,
          created_by: user?.id ?? null,
          delay_reason: args.delay_reason ?? null,
          ...patch,
        };
        const { error } = await (supabase as any).from("production_entries").insert(insertRow);
        if (error) throw error;
      }
    },
    onSuccess: (_d, vars) => {
      const targetId = subProductId !== "ALL" ? subProductId : productId;
      const sub = subProducts.find((s) => s.id === targetId);
      const prod = products.find((p) => p.id === (sub?.product_id ?? targetId));
      const productName = sub ? `${prod?.name ?? ""} - ${sub.name}` : (prod?.name ?? targetId);
      logActivity.mutate({
        branch_id: branchId ?? undefined,
        product_id: targetId,
        action: vars.field === "manpower" ? "entry_updated" : "entry_updated",
        description: `${vars.field === "manpower" ? "Manpower" : "Completed"} updated to ${vars.qty} for ${productName} — ${format(new Date(vars.dateStr), "PPP")}`,
      });
      if (vars.delay_reason) {
        logActivity.mutate({
          branch_id: branchId ?? undefined,
          product_id: targetId,
          action: "delay_reason",
          description: `Delay reason for ${productName}: ${vars.delay_reason}`,
        });
      }
      toast.success(vars.field === "manpower" ? "Manpower updated" : "Completed updated");
      setEditingCell(null);
      qc.invalidateQueries({ queryKey: ["inventory", branchId] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock_bom", branchId] });
      qc.invalidateQueries({ queryKey: ["monthly_entries_readonly"] });
      qc.invalidateQueries({ queryKey: ["entries"] });
      qc.invalidateQueries({ queryKey: ["carry_forward_entries"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to update"),
  });

  const startEdit = (day: number, field: EditField, current: number, has: boolean) => {
    setEditingCell({ day, field });
    setEditValue(has ? String(current) : "");
  };

  const commitEdit = (dateStr: string, field: EditField) => {
    const n = Number(editValue);
    if (editValue === "" || !Number.isFinite(n)) {
      setEditingCell(null);
      return;
    }
    if (field === "completed") {
      const row = rows.find((r) => r.dateStr === dateStr);
      if (row && n < row.effective) {
        setReasonModal({ dateStr, targetQty: row.effective, completedQty: n });
        setDelayReason("");
        setReasonError("");
        return;
      }
    }
    upsertCompleted.mutate({ dateStr, field, qty: n });
  };

  const submitReason = async () => {
    const reason = delayReason.trim();
    if (!reason) {
      setReasonError("Please enter the reason for not achieving the target.");
      return;
    }
    if (!reasonModal) return;
    await upsertCompleted.mutateAsync({
      dateStr: reasonModal.dateStr,
      field: "completed",
      qty: reasonModal.completedQty,
      delay_reason: reason,
    });
    setReasonModal(null);
    setDelayReason("");
    setReasonError("");
    setEditingCell(null);
  };

  // Display-only planning figures (existing values, no new calculations).
  const unplannedUnits = Math.max(0, planTarget - autoMonthlyTarget);
  const plannedPct =
    planTarget > 0
      ? Math.min(100, Math.round((autoMonthlyTarget / planTarget) * 100))
      : autoMonthlyTarget > 0
        ? 100
        : 0;

  // Display-only: per-week planned totals for the summary card — prefers the saved
  // weekly target (existing query) so a saved edit reflects on the W1–W5 cards,
  // falling back to the existing entries-derived sum.
  const weeklyTotals = weeksInMonth.map((w) => {
    const weekStartStr = toISO(w.start);
    const weekEndStr = toISO(w.end);
    const entriesTotal = entries
      .filter((e) => {
        const matchProd =
          subProductId !== "ALL"
            ? e.product_id === subProductId
            : e.product_id === productId ||
              subProducts.some((s) => s.id === e.product_id && s.product_id === productId);
        return matchProd && e.entry_date >= weekStartStr && e.entry_date <= weekEndStr;
      })
      .reduce((sum, e) => sum + (e.target_qty || 0), 0);
    const savedTarget = weeklyTargets.find(
      (t) =>
        t.week_number === w.isoWeek &&
        (subProductId !== "ALL"
          ? t.sub_product_id === subProductId
          : t.product_id === productId && !t.sub_product_id),
    );
    const total = savedTarget ? savedTarget.target_qty : entriesTotal;
    return { ...w, total };
  });
  const weeklyPlannedTotal = weeklyTotals.reduce((sum, w) => sum + w.total, 0);

  // UI-only: static highlight — the week containing the selected production date.
  const highlightedWeek =
    weeksInMonth.find(
      (w) => toISO(selectedDate) >= toISO(w.start) && toISO(selectedDate) <= toISO(w.end),
    )?.weekIndex ?? null;

  // UI-only: keep the selected date's row on the visible page.
  useEffect(() => {
    const idx = rows.findIndex((r) => r.dateStr === selectedDateISO);
    if (idx >= 0) setDailyPage(Math.floor(idx / DAILY_PAGE_SIZE) + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDateISO]);

  // Display-only: pagination slice for the daily table.
  const totalDailyPages = Math.max(1, Math.ceil(rows.length / DAILY_PAGE_SIZE));
  const dailyPageSafe = Math.min(Math.max(dailyPage, 1), totalDailyPages);
  const pageRows = rows.slice(
    (dailyPageSafe - 1) * DAILY_PAGE_SIZE,
    dailyPageSafe * DAILY_PAGE_SIZE,
  );

  return (
    <AppShell>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 grid place-items-center rounded-lg bg-primary/15 text-primary">
            <TargetIcon className="h-4 w-4" />
          </div>
          <div>
            <PageTitle>
              Monthly <span className="text-gradient">Production Plan</span>
            </PageTitle>
            <p className="text-xs text-muted-foreground">
              Plan monthly production requirements and distribute targets across production dates.
            </p>
          </div>
        </div>

        {/* CONTROL BAR — Month | Date | Product | Sub Product | Planning Actions */}
        <Card className="p-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div>
              <Label className="mb-1 block text-xs">Month</Label>
              <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MONTHS.map((m, i) => (
                    <SelectItem key={m} value={String(i + 1)}>
                      {`${m} ${year}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="mb-1 block text-xs">Date</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      "w-full justify-start text-left font-normal",
                      !selectedDate && "text-muted-foreground",
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
                    {selectedDate ? format(selectedDate, "MMM d") : <span>Pick a date</span>}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={selectedDate}
                    onSelect={(d) => {
                      if (d) {
                        setSelectedDate(d);
                        setYear(d.getFullYear());
                        setMonth(d.getMonth() + 1);
                      }
                    }}
                    month={new Date(year, month - 1, 1)}
                    onMonthChange={(d) => {
                      setYear(d.getFullYear());
                      setMonth(d.getMonth() + 1);
                    }}
                    initialFocus
                    className={cn("p-3 pointer-events-auto")}
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div>
              <Label className="mb-1 block text-xs">Product</Label>
              <Select
                value={productId}
                onValueChange={(v) => {
                  setProductId(v);
                  setSubProductId("ALL");
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Products</SelectItem>
                  {products.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="mb-1 block text-xs">Sub Product</Label>
              <Select
                value={subProductId}
                onValueChange={setSubProductId}
                disabled={productId === "ALL" || filteredSubs.length === 0}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={
                      productId === "ALL"
                        ? "Select product first"
                        : filteredSubs.length === 0
                          ? "No sub products"
                          : "All Sub Products"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Sub Products</SelectItem>
                  {filteredSubs.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-end">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="w-full justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <Pencil className="h-3.5 w-3.5 text-primary" />
                      Planning Actions
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuItem onSelect={() => setCustReqModalOpen(true)}>
                    <TargetIcon />
                    Edit Customer Requirements
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setDailyModalOpen(true)}>
                    <CalendarIcon />
                    Edit Daily Targets
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setWeeklyModalOpen(true)}>
                    <CalendarWeek />
                    Edit Weekly Targets
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </Card>

        {/* PLANNING SUMMARY — three compact cards in one row */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* CUSTOMER REQUIREMENT */}
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-3">
              <TargetIcon className="h-4 w-4 text-primary" />
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Customer Requirement
              </h2>
            </div>

            {productId === "ALL" ? (
              <p className="text-xs text-muted-foreground py-6 text-center">
                Select a specific product above to enter customer requirement.
              </p>
            ) : (
              <>
                <div className="space-y-1.5 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Customer Requirement</span>
                    <span className="font-medium tabular-nums">
                      {(Number(custReqInput) || 0).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Completed this month</span>
                    <span className="font-medium tabular-nums">{completed.toLocaleString()}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Finished Stock</span>
                    <span className="font-medium tabular-nums">
                      {Number(currentStock).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-1.5">
                    <span className="font-medium">Production Required</span>
                    <span className="text-2xl font-bold leading-none text-primary tabular-nums">
                      {Number(productionRequired).toLocaleString()}
                    </span>
                  </div>
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {(Number(custReqInput) || 0).toLocaleString()} Required −{" "}
                  {completed.toLocaleString()} Completed{" "}
                  {extraStock > 0 && <>− {extraStock.toLocaleString()} Additional stock </>}
                  ={" "}
                  <span className="font-semibold text-primary">
                    {Number(productionRequired).toLocaleString()} To Produce
                  </span>
                </p>
              </>
            )}
          </Card>

          {/* MONTHLY PLANNING PROGRESS */}
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-3">
              <BarChart3 className="h-4 w-4 text-primary" />
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Monthly Planning Progress
              </h2>
            </div>

            <div className="flex items-center gap-3">
              {/* LEFT — circular progress */}
              <div className="relative h-[88px] w-[88px] shrink-0 rounded-full shadow-glow-primary">
                <svg viewBox="0 0 36 36" className="h-full w-full -rotate-90">
                  <circle
                    cx="18"
                    cy="18"
                    r="15.9155"
                    fill="none"
                    strokeWidth="3"
                    className="stroke-secondary/60"
                  />
                  <circle
                    cx="18"
                    cy="18"
                    r="15.9155"
                    fill="none"
                    strokeWidth="3"
                    strokeLinecap="round"
                    pathLength={100}
                    strokeDasharray={`${plannedPct} ${100 - plannedPct}`}
                    className="stroke-primary transition-[stroke-dasharray] duration-500"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-xl font-bold leading-none tabular-nums">{plannedPct}%</span>
                  <span className="mt-1 text-[8px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Planned
                  </span>
                </div>
              </div>

              {/* RIGHT — KPI blocks */}
              <div className="grid flex-1 grid-cols-3 gap-1.5 text-center">
                <div className="rounded-md border border-border/60 bg-background/50 py-2.5">
                  <p className="text-base font-bold tabular-nums leading-none">
                    {Number(planTarget).toLocaleString()}
                  </p>
                  <p className="mt-1 text-[9px] uppercase tracking-wider text-muted-foreground">
                    Required
                  </p>
                </div>
                <div className="rounded-md border border-primary/40 bg-primary/5 py-2.5">
                  <p className="text-base font-bold tabular-nums leading-none text-primary">
                    {Number(autoMonthlyTarget).toLocaleString()}
                  </p>
                  <p className="mt-1 text-[9px] uppercase tracking-wider text-primary">Planned</p>
                </div>
                <div
                  className={cn(
                    "rounded-md border py-2.5",
                    unplannedUnits > 0
                      ? "border-warning/30 bg-warning/5"
                      : "border-border/60 bg-background/50",
                  )}
                >
                  <p
                    className={cn(
                      "text-base font-bold tabular-nums leading-none",
                      unplannedUnits > 0 ? "text-warning" : "text-muted-foreground",
                    )}
                  >
                    {unplannedUnits.toLocaleString()}
                  </p>
                  <p className="mt-1 text-[9px] uppercase tracking-wider text-muted-foreground">
                    Unplanned
                  </p>
                </div>
              </div>
            </div>

            {/* Planning summary */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-[11px]">
              <span className="text-muted-foreground">
                <span className="font-semibold text-foreground">
                  {Number(autoMonthlyTarget).toLocaleString()} /{" "}
                  {Number(planTarget).toLocaleString()}
                </span>{" "}
                units planned
              </span>
              <span className="text-muted-foreground">
                <span className="font-semibold text-foreground">{plannedPct}%</span> of required
                production planned
              </span>
            </div>

            {/* Auto Monthly Target */}
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-2">
              <div>
                <p className="text-xs font-medium leading-tight">Auto Monthly Target</p>
                <p className="text-[10px] leading-tight text-muted-foreground">
                  Sum of daily targets
                </p>
              </div>
              <span className="text-sm font-bold tabular-nums text-primary">
                {Number(autoMonthlyTarget).toLocaleString()} units
              </span>
            </div>
          </Card>

          {/* WEEKLY PRODUCTION PLAN */}
          <Card className="p-4">
            <div className="flex items-center gap-2 mb-3">
              <CalendarWeek className="h-4 w-4 text-primary" />
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Weekly Production Plan
              </h2>
            </div>

            {productId !== "ALL" ? (
              <>
                <div className="space-y-1">
                  {weeklyTotals.map((w) => {
                    const isSelected = w.weekIndex === highlightedWeek;
                    return (
                      <div
                        key={w.weekIndex}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left",
                          isSelected ? "border-primary/40 bg-primary/10" : "border-transparent",
                        )}
                      >
                        <span className="text-xs">
                          <span className={cn("font-semibold", isSelected && "text-primary")}>
                            W{w.weekIndex}
                          </span>
                          <span className="ml-1.5 font-normal text-muted-foreground">
                            {formatShortDate(w.start)} - {formatShortDate(w.end)}
                          </span>
                        </span>
                        <span
                          className={cn(
                            "text-sm font-semibold tabular-nums",
                            isSelected ? "text-primary" : "text-foreground",
                          )}
                        >
                          {w.total.toLocaleString()}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2 text-xs">
                  <span className="text-muted-foreground">Total Planned:</span>
                  <span className="font-semibold tabular-nums">
                    {weeklyPlannedTotal.toLocaleString()} /{" "}
                    {Number(planTarget).toLocaleString()}
                  </span>
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground py-6 text-center">
                Select a specific product to view weekly plan.
              </p>
            )}
          </Card>
        </div>

        {/* Edit Customer Requirement modal */}
        <Dialog open={custReqModalOpen} onOpenChange={setCustReqModalOpen}>
          <DialogContent className="sm:max-w-sm gap-4 p-5">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <TargetIcon className="h-4 w-4 text-primary" />
                Edit Customer Requirement
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                saveCustReq.mutate();
              }}
            >
              <div>
                <Label htmlFor="cust-req-modal-input" className="mb-1 block text-xs">
                  Customer Requirement (units)
                </Label>
                <Input
                  id="cust-req-modal-input"
                  type="number"
                  min={0}
                  autoFocus
                  value={custReqInput}
                  onChange={(e) => setCustReqInput(e.target.value)}
                  disabled={role?.role !== "manager"}
                  placeholder="e.g. 500"
                  className="h-9"
                />
                {productId === "ALL" && (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    Select a specific product to edit customer requirement.
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCustReqModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="gap-1.5"
                  disabled={
                    saveCustReq.isPending || productId === "ALL" || role?.role !== "manager"
                  }
                >
                  {saveCustReq.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="h-4 w-4" />
                  )}
                  Save
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Edit Daily Target modal */}
        <Dialog open={dailyModalOpen} onOpenChange={setDailyModalOpen}>
          <DialogContent className="sm:max-w-sm gap-4 p-5">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <CalendarIcon className="h-4 w-4 text-primary" />
                Edit Daily Target
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                upsertDailyTarget.mutate();
              }}
            >
              <div>
                <Label htmlFor="daily-modal-date" className="mb-1 block text-xs">
                  Date
                </Label>
                <Select
                  value={String(selectedDate.getDate())}
                  onValueChange={(v) => setSelectedDate(new Date(year, month - 1, Number(v)))}
                >
                  <SelectTrigger id="daily-modal-date" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => (
                      <SelectItem key={d} value={String(d)}>
                        {format(new Date(year, month - 1, d), "MMM d, yyyy")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="daily-modal-target" className="mb-1 block text-xs">
                  Daily Target
                </Label>
                <Input
                  id="daily-modal-target"
                  type="number"
                  min={0}
                  autoFocus
                  value={inputDailyTarget}
                  onChange={(e) => setInputDailyTarget(e.target.value)}
                  disabled={productId === "ALL" || role?.role !== "manager"}
                  placeholder="e.g. 500"
                  className="h-9"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setDailyModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="gap-1.5"
                  disabled={
                    upsertDailyTarget.isPending || productId === "ALL" || role?.role !== "manager"
                  }
                >
                  {upsertDailyTarget.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="h-4 w-4" />
                  )}
                  Save Target
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Edit Weekly Target modal */}
        <Dialog open={weeklyModalOpen} onOpenChange={setWeeklyModalOpen}>
          <DialogContent className="sm:max-w-sm gap-4 p-5">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <CalendarWeek className="h-4 w-4 text-primary" />
                Edit Weekly Target
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                upsertWeeklyTarget.mutate();
              }}
            >
              <div>
                <Label htmlFor="weekly-modal-week" className="mb-1 block text-xs">
                  Week
                </Label>
                <Select
                  value={String(selectedWeek)}
                  onValueChange={(v) => setSelectedWeek(Number(v))}
                >
                  <SelectTrigger id="weekly-modal-week" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {weeksInMonth.map((w) => (
                      <SelectItem key={w.isoWeek} value={String(w.isoWeek)}>
                        {w.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="weekly-modal-target" className="mb-1 block text-xs">
                  Weekly Target
                </Label>
                <Input
                  id="weekly-modal-target"
                  type="number"
                  min={0}
                  autoFocus
                  value={weeklyInputTarget}
                  onChange={(e) => setWeeklyInputTarget(e.target.value)}
                  disabled={productId === "ALL" || role?.role !== "manager"}
                  placeholder="e.g. 500"
                  className="h-9"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setWeeklyModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="gap-1.5"
                  disabled={
                    upsertWeeklyTarget.isPending || productId === "ALL" || role?.role !== "manager"
                  }
                >
                  {upsertWeeklyTarget.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="h-4 w-4" />
                  )}
                  Save Target
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* DAILY PRODUCTION PLAN */}
        <Card className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <CalendarIcon className="h-5 w-5 text-primary" />
              <h2 className="text-base font-semibold">Daily Production Plan</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-1.5">
                <CalendarIcon className="h-4 w-4 text-primary" />
                <span className="text-xs text-muted-foreground">Date filter:</span>
                <span className="text-sm font-semibold text-foreground">
                  {format(selectedDate, "MMMM d, yyyy")}
                </span>
              </div>
            </div>
          </div>
          <div className="overflow-x-auto border border-border/60 rounded-md [&_td]:py-1 [&_th]:py-1.5">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead className="w-36">Date</TableHead>
                  <TableHead className="text-right">Planned</TableHead>
                  <TableHead className="text-right">Carry Forward</TableHead>
                  <TableHead className="text-right">Effective</TableHead>
                  <TableHead className="text-right">Completed</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead className="w-36 text-center">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.map((r) => {
                  const editable = !r.isFuture && productId !== "ALL";
                  const isEditingCompleted =
                    editingCell?.day === r.day && editingCell?.field === "completed";
                  const missing = !r.hasEntry && !r.isFuture;
                  return (
                    <TableRow
                      key={r.day}
                      className={cn(
                        "transition-colors",
                        r.dateStr === selectedDateISO
                          ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                          : missing
                            ? "bg-warning/5 hover:bg-warning/10"
                            : "hover:bg-secondary/40",
                      )}
                    >
                      <TableCell
                        className="font-semibold whitespace-nowrap"
                        title={`Manpower: ${r.hasManpower ? r.manpower.toLocaleString() : "—"}${
                          r.delayReason ? ` · Delay reason: ${r.delayReason}` : ""
                        }`}
                      >
                        {format(new Date(year, month - 1, r.day), "MMM d, yyyy")}
                        {missing && (
                          <span className="ml-2 text-[10px] uppercase tracking-wide text-warning">
                            Missing
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {r.target.toLocaleString()}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "text-right tabular-nums",
                          r.carryForward > 0
                            ? "text-amber-600 dark:text-amber-400 font-medium"
                            : "text-muted-foreground",
                        )}
                        title="Unresolved shortfall inherited from earlier production dates"
                      >
                        {r.carryForward.toLocaleString()}
                      </TableCell>
                      <TableCell
                        className="text-right tabular-nums font-medium"
                        title="Planned + Carry Forward"
                      >
                        {r.effective.toLocaleString()}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {isEditingCompleted ? (
                          <Input
                            type="number"
                            min={0}
                            autoFocus
                            value={editValue}
                            onChange={(e) => setEditValue(e.target.value)}
                            onBlur={() => commitEdit(r.dateStr, "completed")}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitEdit(r.dateStr, "completed");
                              if (e.key === "Escape") setEditingCell(null);
                            }}
                            className="h-8 w-24 ml-auto text-right"
                          />
                        ) : (
                          <button
                            type="button"
                            disabled={!editable}
                            onClick={() =>
                              editable && startEdit(r.day, "completed", r.actual, r.hasEntry)
                            }
                            className={cn(
                              "w-full text-right tabular-nums px-2 py-1 rounded",
                              editable && "hover:bg-muted/50 cursor-pointer",
                              !editable && "cursor-not-allowed opacity-70",
                            )}
                            title={
                              r.isFuture
                                ? "Future day — not editable"
                                : productId === "ALL"
                                  ? "Select a specific product to edit"
                                  : "Click to edit"
                            }
                          >
                            {r.hasEntry ? r.actual.toLocaleString() : "—"}
                          </button>
                        )}
                      </TableCell>
                      <TableCell>
                        <span
                          className={cn(
                            "block max-w-44 truncate text-xs",
                            r.delayReason ? "text-foreground/85" : "text-muted-foreground/60",
                          )}
                          title={r.delayReason || undefined}
                        >
                          {r.delayReason || "—"}
                        </span>
                      </TableCell>
                      <TableCell className="text-center">
                        {r.status === "Achieved" ? (
                          <Badge className="bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/20 font-medium border-transparent text-[11px] px-1.5">
                            Completed
                          </Badge>
                        ) : r.status === "Shortfall" ? (
                          <Badge className="bg-amber-500/15 text-amber-500 hover:bg-amber-500/20 font-medium border-transparent text-[11px] px-1.5">
                            Shortfall
                          </Badge>
                        ) : r.status === "Not Achieved" ? (
                          <Badge className="bg-destructive/15 text-destructive hover:bg-destructive/20 font-medium border-transparent text-[11px] px-1.5">
                            Not Achieved
                          </Badge>
                        ) : r.status === "No Target Set" ? (
                          <Badge className="bg-muted text-muted-foreground hover:bg-muted/80 font-medium border-transparent text-[11px] px-1.5">
                            No Target
                          </Badge>
                        ) : r.status === "No Data Set" ? (
                          <Badge className="bg-muted text-muted-foreground hover:bg-muted/80 font-medium border-transparent text-[11px] px-1.5">
                            No Data Set
                          </Badge>
                        ) : (
                          <Badge className="bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 font-medium border-transparent text-[11px] px-1.5">
                            Planned
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Showing {pageRows.length} of {rows.length} days
            </span>
            {totalDailyPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={dailyPageSafe <= 1}
                  onClick={() => setDailyPage(dailyPageSafe - 1)}
                  className="grid h-6 w-6 place-items-center rounded border border-border/60 hover:bg-muted/50 disabled:opacity-40"
                >
                  ‹
                </button>
                {Array.from({ length: totalDailyPages }, (_, i) => i + 1).map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-label={`Page ${p}`}
                    aria-current={p === dailyPageSafe ? "page" : undefined}
                    onClick={() => setDailyPage(p)}
                    className={cn(
                      "grid h-6 min-w-6 place-items-center rounded border px-1.5 tabular-nums transition-colors",
                      p === dailyPageSafe
                        ? "border-primary/50 bg-primary/15 font-semibold text-primary"
                        : "border-border/60 text-muted-foreground hover:bg-muted/50",
                    )}
                  >
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={dailyPageSafe >= totalDailyPages}
                  onClick={() => setDailyPage(dailyPageSafe + 1)}
                  className="grid h-6 w-6 place-items-center rounded border border-border/60 hover:bg-muted/50 disabled:opacity-40"
                >
                  ›
                </button>
              </div>
            )}
          </div>
        </Card>

        {/* MATERIAL READINESS */}
        <Card className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
            <div className="flex items-center gap-2">
              <Package className="h-5 w-5 text-primary" />
              <h2 className="text-base font-semibold">Material Readiness</h2>
            </div>
            {hasShortages && (
              <Button
                size="sm"
                onClick={() => createPurchaseRequests.mutate()}
                disabled={createPurchaseRequests.isPending}
                className="gap-1.5"
              >
                {createPurchaseRequests.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ShoppingCart className="h-4 w-4" />
                )}
                Create Purchase Requests ({materialShortages.filter((m) => m.shortage > 0).length})
              </Button>
            )}
          </div>

          <p className="text-xs text-muted-foreground mb-3">
            Based on Production Required:{" "}
            <span className="font-semibold text-foreground">{productionRequired} units</span>
          </p>

          {productId === "ALL" ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              Select a specific product above to view raw material requirements.
            </p>
          ) : productionRequired <= 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              {planTarget > 0 || extraStock > 0 ? "No additional production or materials required." : "Enter a Customer Requirement above to calculate raw material needs."}
            </p>
          ) : bomMaterials.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              No BOM (raw materials) defined for this product. Go to Bill of Materials to add them.
            </p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-muted-foreground">
                      <th className="text-left py-1.5 px-3">Material</th>
                      <th className="text-left py-1.5 px-3">Unit</th>
                      <th className="text-right py-1.5 px-3">Qty / Unit</th>
                      <th className="text-right py-1.5 px-3 font-semibold text-foreground">
                        Total Required
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {materialRequirements.map((m, idx) => (
                      <tr key={idx} className="border-b last:border-0 hover:bg-secondary/30">
                        <td className="py-1.5 px-3 font-medium">{m.name}</td>
                        <td className="py-1.5 px-3 text-muted-foreground">{m.unit}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{m.qtyPerUnit}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums font-semibold text-primary">
                          {m.totalRequired}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <Separator className="my-4" />

          {materialShortages.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              BOM material requirements will appear above. Add a Customer Requirement to see
              shortages.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <AlertTriangle className="h-4 w-4 text-warning" />
                <span className="text-xs font-semibold uppercase tracking-wider">
                  Stock Availability
                </span>
                <span className="text-xs text-muted-foreground">
                  · Shortage = Required Quantity − Available Stock
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-muted-foreground">
                      <th className="text-left py-1.5 px-3">Material</th>
                      <th className="text-right py-1.5 px-3">Required</th>
                      <th className="text-right py-1.5 px-3">Available</th>
                      <th className="text-right py-1.5 px-3">Shortage</th>
                      <th className="text-center py-1.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {materialShortages.map((m, idx) => (
                      <tr key={idx} className="border-b last:border-0 hover:bg-secondary/30">
                        <td className="py-1.5 px-3 font-medium">{m.name}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{m.totalRequired}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{m.available}</td>
                        <td
                          className={`py-1.5 px-3 text-right tabular-nums font-semibold ${m.shortage > 0 ? "text-red-600" : "text-emerald-600"}`}
                        >
                          {m.shortage}
                        </td>
                        <td className="py-1.5 px-3 text-center">
                          {m.shortage > 0 ? (
                            <Badge variant="destructive" className="text-[11px] px-1.5 uppercase">
                              Shortage
                            </Badge>
                          ) : (
                            <Badge
                              variant="secondary"
                              className="text-[11px] px-1.5 uppercase bg-emerald-100 text-emerald-700 border-emerald-200"
                            >
                              Ready
                            </Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      </div>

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
              Completed ({reasonModal?.completedQty}) is less than Target ({reasonModal?.targetQty}
              ). Please explain the reason for the shortfall.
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
                  submitReason();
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
              <Button onClick={submitReason} disabled={upsertCompleted.isPending}>
                {upsertCompleted.isPending ? "Saving…" : "Submit"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
