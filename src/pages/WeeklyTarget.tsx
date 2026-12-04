import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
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
import { supabase } from "@/integrations/supabase/client";
import { useProducts } from "@/hooks/useProduction";
import { useBranch } from "@/hooks/useBranch";
import { toast } from "sonner";
import { Calendar, Loader2, Calculator, Save } from "lucide-react";

type SubProduct = { id: string; product_id: string; name: string; code: string | null };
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
type MonthlyTargetRow = {
  id: string;
  product_id: string;
  sub_product_id: string | null;
  year: number;
  month: number;
  target_qty: number;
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

// Get ISO week number from date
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

// Get week start/end dates
const getWeekDates = (year: number, weekNumber: number): { start: Date; end: Date } => {
  const jan4 = new Date(year, 0, 4);
  const startOfWeek1 = new Date(jan4.getTime() - ((jan4.getDay() + 6) % 7) * 86400000);
  const weekStart = new Date(startOfWeek1.getTime() + (weekNumber - 1) * 7 * 86400000);
  const weekEnd = new Date(weekStart.getTime() + 6 * 86400000);
  return { start: weekStart, end: weekEnd };
};

// Local calendar date (yyyy-mm-dd). toISOString() would serialize in UTC and
// shift the day back for UTC+ timezones.
const formatDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// ISO weeks in the year (52 or 53), from the distance between ISO week 1 of
// this year and of the next.
const isoWeeksInYear = (year: number): number => {
  const week1Start = (y: number) => {
    const jan4 = new Date(y, 0, 4);
    return new Date(jan4.getTime() - ((jan4.getDay() + 6) % 7) * 86400000);
  };
  return Math.round((week1Start(year + 1).getTime() - week1Start(year).getTime()) / (7 * 86400000));
};

export default function WeeklyTarget() {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const { data: products = [] } = useProducts();

  const now = new Date();
  const [year, setYear] = useState<number>(now.getFullYear());
  const [weekNumber, setWeekNumber] = useState<number>(getWeekNumber(now));
  const [selectedProduct, setSelectedProduct] = useState<string>("ALL");
  const [inputTarget, setInputTarget] = useState<string>("");

  const { start: weekStart, end: weekEnd } = getWeekDates(year, weekNumber);
  // Stored rows live under the (year, month) of the week's Monday — the same
  // convention as the month backfill in 20260804000001 (month = month of
  // week_start). Scoping queries by this key keeps this page aligned with the
  // MonthlyTarget rows for the same week.
  const homeYear = weekStart.getFullYear();
  const homeMonth = weekStart.getMonth() + 1;

  // Keep the selected week valid for the chosen year (some years have 53).
  useEffect(() => {
    const maxWeek = isoWeeksInYear(year);
    if (weekNumber > maxWeek) setWeekNumber(maxWeek);
  }, [year, weekNumber]);

  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products", "weekly-target"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sub_products")
        .select("id, product_id, name, code")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as SubProduct[];
    },
  });

  // Fetch weekly targets for the selected week (full unique scope:
  // branch, product grid is filtered client-side, year, month, week)
  const { data: weeklyTargets = [], isLoading } = useQuery({
    queryKey: ["weekly_targets", branchId, homeYear, homeMonth, weekNumber],
    enabled: !!branchId,
    queryFn: async () => {
      let q = supabase
        .from("weekly_targets")
        .select("*")
        .eq("year", homeYear)
        .eq("month", homeMonth)
        .eq("week_number", weekNumber);
      q = q.eq("branch_id", branchId!);
      const { data, error } = await q.order("created_at", { ascending: true });
      if (error) throw error;
      return data as WeeklyTargetRow[];
    },
  });

  // Monthly target belonging to the same scope as the week's stored rows
  const selectedMonth = homeMonth;

  const { data: monthlyTargets = [] } = useQuery({
    queryKey: ["monthly_targets", branchId, homeYear, selectedMonth],
    enabled: !!branchId,
    queryFn: async () => {
      let q = supabase
        .from("monthly_targets")
        .select("*")
        .eq("year", homeYear)
        .eq("month", selectedMonth);
      q = q.eq("branch_id", branchId!);
      const { data, error } = await q;
      if (error) throw error;
      return data as MonthlyTargetRow[];
    },
  });

  // Save weekly target: look up by the full unique scope first so re-submits
  // and double-clicks update one row instead of racing to create a duplicate
  // (uq_weekly_targets_scope is the final backstop against races).
  const upsertMutation = useMutation({
    mutationFn: async (input: {
      product_id: string;
      sub_product_id: string | null;
      target_qty: number;
    }) => {
      if (!branchId) throw new Error("No active branch selected.");
      const qty = Math.floor(input.target_qty);
      let lookupQ = supabase
        .from("weekly_targets")
        .select("id")
        .eq("product_id", input.product_id)
        .eq("year", homeYear)
        .eq("month", homeMonth)
        .eq("week_number", weekNumber);
      lookupQ = input.sub_product_id
        ? lookupQ.eq("sub_product_id", input.sub_product_id)
        : lookupQ.is("sub_product_id", null);
      lookupQ = lookupQ.eq("branch_id", branchId);
      const { data: existing, error: lookupError } = await lookupQ.maybeSingle();
      if (lookupError) throw lookupError;

      if (existing?.id) {
        const { error } = await supabase
          .from("weekly_targets")
          .update({ target_qty: qty })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("weekly_targets").insert({
          branch_id: branchId,
          product_id: input.product_id,
          sub_product_id: input.sub_product_id,
          year: homeYear,
          month: homeMonth,
          week_number: weekNumber,
          week_start: formatDate(weekStart),
          week_end: formatDate(weekEnd),
          target_qty: qty,
        });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["weekly_targets"] });
      toast.success("Weekly target saved");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Auto-calculate from monthly targets
  const autoCalculateMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("calculate_all_weekly_targets", {
        p_year: homeYear,
        p_month: selectedMonth,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["weekly_targets"] });
      toast.success("Weekly targets calculated from monthly");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Build product grid with targets
  const productGrid = useMemo(() => {
    const items: Array<{
      productId: string;
      productName: string;
      productCode: string | null;
      subProductId: string | null;
      subProductName: string | null;
      weeklyTarget: number;
      monthlyTarget: number;
    }> = [];

    for (const p of products) {
      // Parent product
      const wt = weeklyTargets.find((t) => t.product_id === p.id && !t.sub_product_id);
      const mt = monthlyTargets.find((t) => t.product_id === p.id && !t.sub_product_id);
      items.push({
        productId: p.id,
        productName: p.name,
        productCode: p.code,
        subProductId: null,
        subProductName: null,
        weeklyTarget: wt?.target_qty ?? 0,
        monthlyTarget: mt?.target_qty ?? 0,
      });

      // Sub products
      const subs = subProducts.filter((s) => s.product_id === p.id);
      for (const s of subs) {
        const swt = weeklyTargets.find((t) => t.sub_product_id === s.id);
        const smt = monthlyTargets.find((t) => t.sub_product_id === s.id);
        items.push({
          productId: p.id,
          productName: p.name,
          productCode: p.code,
          subProductId: s.id,
          subProductName: s.name,
          weeklyTarget: swt?.target_qty ?? 0,
          monthlyTarget: smt?.target_qty ?? 0,
        });
      }
    }

    if (selectedProduct !== "ALL") {
      return items.filter((i) => i.productId === selectedProduct);
    }
    return items;
  }, [products, subProducts, weeklyTargets, monthlyTargets, selectedProduct]);

  const handleSaveTarget = (item: (typeof productGrid)[0]) => {
    const qty = Number(inputTarget);
    if (inputTarget.trim() === "" || !Number.isFinite(qty) || qty < 0) {
      toast.error("Enter a valid target");
      return;
    }
    upsertMutation.mutate({
      product_id: item.productId,
      sub_product_id: item.subProductId,
      target_qty: qty,
    });
    setInputTarget("");
  };

  const totalWeeklyTarget = productGrid.reduce((s, i) => s + i.weeklyTarget, 0);
  const totalMonthlyTarget = productGrid.reduce((s, i) => s + i.monthlyTarget, 0);

  return (
    <AppShell>
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
          <Calendar className="h-5 w-5" />
        </div>
        <div>
          <PageTitle>
            Weekly <span className="text-gradient">Targets</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground">Set and manage weekly production targets</p>
        </div>
      </div>

      {/* Filters */}
      <Card className="p-5 mb-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <Label>Year</Label>
            <Select value={year.toString()} onValueChange={(v) => setYear(Number(v))}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[year - 1, year, year + 1].map((y) => (
                  <SelectItem key={y} value={y.toString()}>
                    {y}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Week Number</Label>
            <Select value={weekNumber.toString()} onValueChange={(v) => setWeekNumber(Number(v))}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: isoWeeksInYear(year) }, (_, i) => i + 1).map((w) => {
                  const { start, end } = getWeekDates(year, w);
                  return (
                    <SelectItem key={w} value={w.toString()}>
                      Week {w} ({formatDate(start)} to {formatDate(end)})
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Product</Label>
            <Select value={selectedProduct} onValueChange={setSelectedProduct}>
              <SelectTrigger>
                <SelectValue placeholder="All products" />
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
          <div className="flex items-end">
            <Button
              onClick={() => autoCalculateMutation.mutate()}
              disabled={autoCalculateMutation.isPending}
              variant="outline"
              className="w-full"
            >
              {autoCalculateMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Calculator className="h-4 w-4 mr-2" />
              )}
              Auto-Calculate from Monthly
            </Button>
          </div>
        </div>

        <div className="mt-4 flex items-center gap-4 text-sm text-muted-foreground">
          <span>
            Week: <Badge variant="outline">{formatDate(weekStart)}</Badge> to{" "}
            <Badge variant="outline">{formatDate(weekEnd)}</Badge>
          </span>
          <span>
            Total Weekly Target:{" "}
            <Badge variant="secondary" className="font-bold">
              {totalWeeklyTarget}
            </Badge>
          </span>
          <span>
            Monthly Target:{" "}
            <Badge variant="secondary" className="font-bold">
              {totalMonthlyTarget}
            </Badge>
          </span>
        </div>
      </Card>

      {/* Targets Grid */}
      <Card className="p-5">
        <h2 className="text-base font-semibold mb-4">
          Weekly Targets — Week {weekNumber}, {year}
        </h2>

        {isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>Sub Product</TableHead>
                  <TableHead className="text-right">Monthly Target</TableHead>
                  <TableHead className="text-right">Weekly Target</TableHead>
                  <TableHead className="text-right w-40">Set Target</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {productGrid.map((item) => {
                  const key = item.subProductId ?? item.productId;
                  return (
                    <TableRow key={key}>
                      <TableCell className="font-medium">
                        {item.productName}
                        {item.productCode && (
                          <span className="ml-2 text-xs text-muted-foreground">
                            ({item.productCode})
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        {item.subProductName ?? <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="text-right">
                        <Badge variant="outline">{item.monthlyTarget}</Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <Badge variant="secondary" className="font-bold">
                          {item.weeklyTarget}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Input
                            type="number"
                            min={0}
                            placeholder="Target"
                            value={inputTarget}
                            onChange={(e) => setInputTarget(e.target.value)}
                            className="w-24 text-right"
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleSaveTarget(item);
                            }}
                          />
                          <Button
                            size="sm"
                            onClick={() => handleSaveTarget(item)}
                            disabled={upsertMutation.isPending}
                          >
                            <Save className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {productGrid.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                      No products found. Add products first.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>
    </AppShell>
  );
}
