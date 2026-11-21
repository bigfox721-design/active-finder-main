import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { fmtNum } from "@/lib/format";
import {
  Pencil,
  Trash2,
  Plus,
  Save,
  Workflow,
  Target,
  CheckCircle2,
  Percent,
  MoreHorizontal,
  RotateCcw,
  BarChart3,
  Settings2,
  Filter,
  Calendar,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  ProcessDef,
  ProcessEntry,
  efficiency,
  loadEntries,
  loadProcesses,
  processAvailableForBranch,
  pruneProcessBranches,
  saveEntries,
  saveProcesses,
  uid,
} from "@/lib/processStore";
import { useBranch } from "@/hooks/useBranch";
import { useProducts } from "@/hooks/useProduction";
import { useRole } from "@/hooks/useRole";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const fmtDate = (iso: string) => {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

const CtxLabel = ({ children }: { children: ReactNode }) => (
  <div className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70">
    {children}
  </div>
);

const CtxPill = ({ children }: { children: ReactNode }) => (
  <div className="inline-flex h-8 max-w-[200px] items-center truncate rounded border border-border/60 bg-background/60 px-2 text-xs font-medium">
    {children}
  </div>
);

const ProcessKpi = ({
  label,
  value,
  sub,
  icon: Icon,
  accent,
}: {
  label: string;
  value: string | number;
  sub: string;
  icon: LucideIcon;
  accent: "cyan" | "green";
}) => {
  const display = typeof value === "number" ? fmtNum(value) : String(value);
  return (
    <div
      className={cn(
        "relative flex h-[104px] flex-col justify-between overflow-hidden rounded-lg border border-border/60 bg-card p-3.5",
        accent === "green"
          ? "shadow-[0_0_18px_-10px_hsl(152_100%_55%/0.55)]"
          : "shadow-[0_0_18px_-10px_hsl(190_100%_60%/0.55)]",
      )}
    >
      <div className="flex items-center gap-1.5">
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            accent === "green" ? "text-primary" : "text-accent",
          )}
        />
        <span className="truncate text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
      </div>
      <div className="min-w-0">
        <p
          className="truncate font-display text-3xl font-bold leading-none tabular-nums text-foreground"
          title={display}
        >
          {display}
        </p>
        <p className="mt-1.5 truncate text-[11px] leading-tight text-muted-foreground/80">{sub}</p>
      </div>
    </div>
  );
};

export default function Processes() {
  const { branches } = useBranch();
  const { role } = useRole();
  const branchNames = useMemo(() => branches.map((b) => b.name), [branches]);
  const { data: products = [] } = useProducts();

  const [processes, setProcesses] = useState<ProcessDef[]>([]);
  const [entries, setEntries] = useState<ProcessEntry[]>([]);

  useEffect(() => {
    setProcesses(loadProcesses());
    setEntries(loadEntries());
  }, []);

  // When branches change in the Branch Management module, prune removed branches
  // from every process's availability list.
  useEffect(() => {
    if (!branchNames.length) return;
    setProcesses((prev) => {
      const pruned = pruneProcessBranches(prev, branchNames);
      const changed = pruned.some(
        (p, i) => p.availableBranches.length !== prev[i].availableBranches.length,
      );
      if (changed) saveProcesses(pruned);
      return pruned;
    });
  }, [branchNames]);

  const persistProcesses = (next: ProcessDef[]) => {
    setProcesses(next);
    saveProcesses(next);
  };
  const persistEntries = (next: ProcessEntry[]) => {
    setEntries(next);
    saveEntries(next);
  };

  // ===== Entry form =====
  const [form, setForm] = useState({
    date: todayISO(),
    branch: "",
    productId: "",
    subProductId: "",
    processId: "",
    target: "",
    manpower: "",
    output: "",
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [entryModalOpen, setEntryModalOpen] = useState(false);

  // Default the form branch to the first known branch once loaded.
  useEffect(() => {
    if (!form.branch && branchNames.length) {
      setForm((f) => ({ ...f, branch: branchNames[0] }));
    }
  }, [branchNames, form.branch]);

  // useProducts already filters by the current branch context, so use it as-is.
  const formProducts = products;

  // Sub-products for the currently selected product in the form.
  const { data: formSubProducts = [] } = useQuery({
    queryKey: ["sub_products", form.productId],
    enabled: !!form.productId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("id, name, code, product_id")
        .eq("product_id", form.productId)
        .order("name");
      if (error) throw error;
      return data as Array<{ id: string; name: string; code: string | null; product_id: string }>;
    },
  });

  const availableProcesses = useMemo(
    () => processes.filter((p) => processAvailableForBranch(p, form.branch)),
    [processes, form.branch],
  );

  useEffect(() => {
    // Reset processId if switching branch makes current one invalid
    if (form.processId && !availableProcesses.find((p) => p.id === form.processId)) {
      setForm((f) => ({ ...f, processId: "" }));
    }
  }, [availableProcesses, form.processId]);

  // Reset subProductId when product changes and current sub-product no longer matches
  useEffect(() => {
    if (form.subProductId && !formSubProducts.find((s) => s.id === form.subProductId)) {
      setForm((f) => ({ ...f, subProductId: "" }));
    }
  }, [formSubProducts, form.subProductId]);

  const resetForm = () => {
    setForm({
      date: todayISO(),
      branch: branchNames[0] ?? "",
      productId: "",
      subProductId: "",
      processId: "",
      target: "",
      manpower: "",
      output: "",
    });
    setEditingId(null);
  };

  const submitEntry = () => {
    if (role?.role !== "manager") return toast.error("Only managers can add or edit entries.");
    if (!form.branch) return toast.error("Select a branch");
    if (!form.productId) return toast.error("Select a product");
    if (!form.processId) return toast.error("Select a process");
    const target = Number(form.target) || 0;
    const manpower = Number(form.manpower) || 0;
    const output = Number(form.output) || 0;

    const subProdId = form.subProductId || undefined;
    const productName = formProducts.find((p) => p.id === form.productId)?.name ?? "";
    const subProductName = subProdId
      ? (formSubProducts.find((s) => s.id === subProdId)?.name ?? "")
      : "";

    // Uniqueness key now includes product + subproduct + process + date + branch
    const existing = entries.find(
      (e) =>
        e.date === form.date &&
        e.branch === form.branch &&
        e.processId === form.processId &&
        (e.productId ?? "") === form.productId &&
        (e.subProductId ?? "") === (subProdId ?? "") &&
        e.id !== editingId,
    );

    if (editingId) {
      const next = entries.map((e) =>
        e.id === editingId
          ? {
              ...e,
              date: form.date,
              branch: form.branch,
              processId: form.processId,
              productId: form.productId,
              productName,
              subProductId: subProdId,
              subProductName,
              target,
              manpower,
              output,
            }
          : e,
      );
      persistEntries(next);
      toast.success("Entry updated");
    } else if (existing) {
      const next = entries.map((e) =>
        e.id === existing.id ? { ...e, target, manpower, output } : e,
      );
      persistEntries(next);
      toast.success("Existing entry updated (no duplicate created)");
    } else {
      const newEntry: ProcessEntry = {
        id: uid(),
        date: form.date,
        branch: form.branch,
        processId: form.processId,
        productId: form.productId,
        productName,
        subProductId: subProdId,
        subProductName,
        target,
        manpower,
        output,
      };
      persistEntries([newEntry, ...entries]);
      toast.success("Entry added");
    }
    resetForm();
    setEntryModalOpen(false);
  };

  const editEntry = (e: ProcessEntry) => {
    setEditingId(e.id);
    setForm({
      date: e.date,
      branch: e.branch,
      productId: e.productId ?? "",
      subProductId: e.subProductId ?? "",
      processId: e.processId,
      target: String(e.target),
      manpower: String(e.manpower),
      output: String(e.output),
    });
    setEntryModalOpen(true);
  };

  const openAddEntry = () => {
    resetForm();
    setForm((f) => {
      let branch = fBranch !== "__all" ? fBranch : (branchNames[0] ?? "");
      if (fBranch === "__all" && fProcess !== "__all") {
        const proc = processes.find((p) => p.id === fProcess);
        const usable = proc ? branchNames.filter((b) => processAvailableForBranch(proc, b)) : [];
        branch = usable[0] ?? branch;
      }
      return {
        ...f,
        date: fDate || f.date,
        branch,
        productId: fProduct !== "__all" ? fProduct : f.productId,
        subProductId: fSubProduct !== "__all" ? fSubProduct : f.subProductId,
        processId: fProcess !== "__all" ? fProcess : f.processId,
      };
    });
    setEntryModalOpen(true);
  };

  const closeEntryModal = () => {
    setEntryModalOpen(false);
    resetForm();
  };

  const deleteEntry = (id: string) => {
    if (role?.role !== "manager") {
      toast.error("Only managers can delete entries.");
      return;
    }
    persistEntries(entries.filter((e) => e.id !== id));
    toast.success("Entry deleted");
  };

  // ===== Process management =====
  const [newProcName, setNewProcName] = useState("");
  const [newProcBranches, setNewProcBranches] = useState<string[]>([]);
  const [editProcId, setEditProcId] = useState<string | null>(null);
  const [editProcName, setEditProcName] = useState("");
  const [editProcBranches, setEditProcBranches] = useState<string[]>([]);
  const [addProcModalOpen, setAddProcModalOpen] = useState(false);
  const [editProcModalOpen, setEditProcModalOpen] = useState(false);
  const [deleteProcTarget, setDeleteProcTarget] = useState<ProcessDef | null>(null);

  const toggleBranch = (list: string[], name: string): string[] =>
    list.includes(name) ? list.filter((b) => b !== name) : [...list, name];

  const openAddProcess = () => {
    setNewProcName("");
    setNewProcBranches([]);
    setAddProcModalOpen(true);
  };

  const addProcess = () => {
    if (role?.role !== "manager") {
      toast.error("Only managers can add processes.");
      return;
    }
    const name = newProcName.trim();
    if (!name) return toast.error("Process name required");
    if (!newProcBranches.length) return toast.error("Select at least one branch");
    persistProcesses([...processes, { id: uid(), name, availableBranches: newProcBranches }]);
    setNewProcName("");
    setNewProcBranches([]);
    setAddProcModalOpen(false);
    toast.success("Process added");
  };

  const startEditProcess = (p: ProcessDef) => {
    setEditProcId(p.id);
    setEditProcName(p.name);
    setEditProcBranches(p.availableBranches);
    setEditProcModalOpen(true);
  };

  const closeEditProcess = () => {
    setEditProcModalOpen(false);
    setEditProcId(null);
  };

  const saveEditProcess = () => {
    if (role?.role !== "manager") {
      toast.error("Only managers can edit processes.");
      return;
    }
    if (!editProcName.trim() || !editProcId) return;
    if (!editProcBranches.length) return toast.error("Select at least one branch");
    persistProcesses(
      processes.map((p) =>
        p.id === editProcId
          ? { ...p, name: editProcName.trim(), availableBranches: editProcBranches }
          : p,
      ),
    );
    setEditProcId(null);
    setEditProcModalOpen(false);
    toast.success("Process updated");
  };

  const confirmDeleteProcess = () => {
    if (!deleteProcTarget) return;
    if (role?.role !== "manager") {
      toast.error("Only managers can delete processes.");
      return;
    }
    persistProcesses(processes.filter((p) => p.id !== deleteProcTarget.id));
    setDeleteProcTarget(null);
    toast.success("Process deleted");
  };

  // ===== Filters =====
  const [fDate, setFDate] = useState("");
  const [fBranch, setFBranch] = useState("__all");
  const [fProduct, setFProduct] = useState("__all");
  const [fSubProduct, setFSubProduct] = useState("__all");
  const [fProcess, setFProcess] = useState("__all");

  const resetFilters = () => {
    setFDate("");
    setFBranch("__all");
    setFProduct("__all");
    setFSubProduct("__all");
    setFProcess("__all");
  };

  // Sub-products for the filter (depends on selected product filter)
  const { data: filterSubProducts = [] } = useQuery({
    queryKey: ["sub_products", fProduct],
    enabled: fProduct !== "__all" && !!fProduct,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("id, name, product_id")
        .eq("product_id", fProduct)
        .order("name");
      if (error) throw error;
      return data as Array<{ id: string; name: string; product_id: string }>;
    },
  });

  // Reset dependent filters when their parent changes.
  useEffect(() => {
    if (fProduct === "__all") {
      if (fSubProduct !== "__all") setFSubProduct("__all");
      return;
    }
    if (fSubProduct !== "__all" && !filterSubProducts.find((s) => s.id === fSubProduct)) {
      setFSubProduct("__all");
    }
  }, [fProduct, filterSubProducts, fSubProduct]);

  // Which processes are valid given the current product/subproduct filter:
  // a process is "relevant" if at least one entry exists for that subproduct (or product)
  // referencing it. When no product/subproduct is chosen, all processes are listed.
  const relevantProcessIds = useMemo(() => {
    if (fProduct === "__all" && fSubProduct === "__all") return null;
    const ids = new Set<string>();
    entries.forEach((e) => {
      if (fProduct !== "__all" && (e.productId ?? "") !== fProduct) return;
      if (fSubProduct !== "__all" && (e.subProductId ?? "") !== fSubProduct) return;
      ids.add(e.processId);
    });
    return ids;
  }, [entries, fProduct, fSubProduct]);

  const filtered = useMemo(() => {
    // Require specific values on date, branch, product, and process before showing data
    if (!fDate || fBranch === "__all" || fProduct === "__all" || fProcess === "__all") return [];
    return entries.filter(
      (e) =>
        e.date === fDate &&
        e.branch === fBranch &&
        (e.productId ?? "") === fProduct &&
        (fSubProduct === "__all" || (e.subProductId ?? "") === fSubProduct) &&
        e.processId === fProcess,
    );
  }, [entries, fDate, fBranch, fProduct, fSubProduct, fProcess]);

  const procName = (id: string) => processes.find((p) => p.id === id)?.name || "(deleted)";

  // ===== Insights =====
  const totals = useMemo(() => {
    const t = filtered.reduce((s, e) => s + e.target, 0);
    const o = filtered.reduce((s, e) => s + e.output, 0);
    const eff = filtered.length
      ? Math.round(
          filtered.reduce((s, e) => s + efficiency(e.target, e.output), 0) / filtered.length,
        )
      : 0;
    return { t, o, eff };
  }, [filtered]);

  // Branch checkbox group used in the Add/Edit Process modals.
  const BranchCheckboxes = ({
    selected,
    onChange,
    processName,
  }: {
    selected: string[];
    onChange: (next: string[]) => void;
    processName: string;
  }) => {
    return (
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {branchNames.length === 0 && (
          <span className="text-xs text-muted-foreground">No branches configured</span>
        )}
        {branchNames.map((b) => {
          const id = `chk-${processName}-${b}`;
          return (
            <label
              key={b}
              htmlFor={id}
              className="inline-flex items-center gap-2 text-sm cursor-pointer"
            >
              <Checkbox
                id={id}
                checked={selected.includes(b)}
                onCheckedChange={() => onChange(toggleBranch(selected, b))}
              />
              <span>{b}</span>
            </label>
          );
        })}
      </div>
    );
  };

  return (
    <AppShell>
      <div className="flex flex-col gap-4">
        {/* HEADER */}
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 grid place-items-center rounded-lg bg-primary/15 text-primary">
            <Workflow className="h-4 w-4" />
          </div>
          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight">Processes</h1>
            <p className="text-xs text-muted-foreground">
              Track daily production performance by process
            </p>
          </div>
        </div>

        {/* KPI CARDS */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <ProcessKpi
            label="Total Target"
            value={totals.t}
            sub="Planned across entries"
            icon={Target}
            accent="cyan"
          />
          <ProcessKpi
            label="Total Output"
            value={totals.o}
            sub="Produced across entries"
            icon={CheckCircle2}
            accent="green"
          />
          <ProcessKpi
            label="Average Efficiency"
            value={`${totals.eff}%`}
            sub="Mean entry efficiency"
            icon={Percent}
            accent={totals.eff >= 80 ? "green" : "cyan"}
          />
          <ProcessKpi
            label="Processes Tracked"
            value={processes.length}
            sub="Configured processes"
            icon={Workflow}
            accent="cyan"
          />
        </div>

        {/* FILTER / ACTION BAR */}
        <Card className="p-3">
          <div className="flex flex-wrap items-end gap-2.5">
            <div className="grid flex-1 grid-cols-2 md:grid-cols-[160px_repeat(4,minmax(0,1fr))] gap-2.5 min-w-0">
              <div>
                <Label className="mb-1 block text-xs">Date</Label>
                <div className="relative">
                  <Input
                    type="date"
                    value={fDate}
                    onChange={(e) => setFDate(e.target.value)}
                    onClick={(e) => e.currentTarget.showPicker?.()}
                    className="w-full pr-9 text-sm [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0"
                  />
                  <Calendar className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                </div>
              </div>
              <div>
                <Label className="mb-1 block text-xs">Branch</Label>
                <Select value={fBranch} onValueChange={setFBranch}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all">All branches</SelectItem>
                    {branchNames.map((b) => (
                      <SelectItem key={b} value={b}>
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="mb-1 block text-xs">Product</Label>
                <Select
                  value={fProduct}
                  onValueChange={(v) => {
                    setFProduct(v);
                    setFSubProduct("__all");
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all">All products</SelectItem>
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
                  value={fSubProduct}
                  onValueChange={setFSubProduct}
                  disabled={fProduct === "__all"}
                >
                  <SelectTrigger>
                    <SelectValue
                      placeholder={fProduct === "__all" ? "Pick product first" : "All subproducts"}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all">All subproducts</SelectItem>
                    {filterSubProducts.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="mb-1 block text-xs">Process</Label>
                <Select value={fProcess} onValueChange={setFProcess}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all">All processes</SelectItem>
                    {processes
                      .filter((p) => fBranch === "__all" || processAvailableForBranch(p, fBranch))
                      .filter((p) => !relevantProcessIds || relevantProcessIds.has(p.id))
                      .map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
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
              <Button
                onClick={openAddEntry}
                disabled={role?.role !== "manager"}
                className="gap-1.5"
              >
                <Plus className="h-4 w-4" /> Add Process Entry
              </Button>
            </div>
          </div>
        </Card>

        {/* PROCESS PERFORMANCE */}
        <Card className="p-4">
          <div className="flex items-center gap-2 mb-3">
            <BarChart3 className="h-5 w-5 text-primary" />
            <h2 className="text-base font-semibold">Process Performance</h2>
          </div>
          <div className="overflow-x-auto border border-border/60 rounded-md [&_td]:py-1.5 [&_th]:py-2">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead>Process</TableHead>
                  <TableHead className="text-right">Target</TableHead>
                  <TableHead className="text-right">Output</TableHead>
                  <TableHead className="text-right">Manpower</TableHead>
                  <TableHead className="text-right">Efficiency</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-10">
                      <div className="flex flex-col items-center gap-3 text-center">
                        <p className="text-sm text-muted-foreground">
                          No process entries for the selected filters
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={openAddEntry}
                          disabled={role?.role !== "manager"}
                          className="gap-1.5"
                        >
                          <Plus className="h-3.5 w-3.5" /> Add Process Entry
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {filtered.map((e) => {
                  const eff = efficiency(e.target, e.output);
                  const lag = eff < 80;
                  return (
                    <TableRow key={e.id} className={lag ? "bg-red-500/5" : ""}>
                      <TableCell className="font-medium">
                        <span className="flex items-center gap-2">
                          <Workflow className="h-4 w-4 text-primary" />
                          {procName(e.processId)}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{e.target}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.output}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.manpower}</TableCell>
                      <TableCell
                        className={`text-right font-semibold ${lag ? "text-red-500" : "text-emerald-500"}`}
                      >
                        {eff}%
                      </TableCell>
                      <TableCell>
                        <Badge
                          className={`border-transparent text-[11px] px-1.5 font-medium ${
                            lag
                              ? "bg-red-500/15 text-red-500 hover:bg-red-500/20"
                              : "bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/20"
                          }`}
                        >
                          {lag ? "Lagging" : "Good"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={role?.role !== "manager"}
                              aria-label="Entry actions"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => editEntry(e)}>
                              <Pencil />
                              Edit Entry
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => deleteEntry(e.id)}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash2 />
                              Delete Entry
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </Card>

        {/* PROCESS CONFIGURATION */}
        <Card className="p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Settings2 className="h-5 w-5 text-primary" />
              <h2 className="text-base font-semibold">Process Configuration</h2>
            </div>
            <Button
              size="sm"
              className="gap-1.5"
              onClick={openAddProcess}
              disabled={role?.role !== "manager"}
            >
              <Plus className="h-4 w-4" /> Add Process
            </Button>
          </div>
          <div className="overflow-x-auto border border-border/60 rounded-md [&_td]:py-1.5 [&_th]:py-2">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead>Process</TableHead>
                  <TableHead>Available Branches</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {processes.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={3} className="text-center text-muted-foreground py-8">
                      No processes configured yet.
                    </TableCell>
                  </TableRow>
                )}
                {processes.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">
                      <span className="flex items-center gap-2">
                        <Workflow className="h-4 w-4 text-primary" /> {p.name}
                      </span>
                    </TableCell>
                    <TableCell>
                      {p.availableBranches.length === 0 ? (
                        <span className="text-xs text-muted-foreground">— none —</span>
                      ) : p.availableBranches.length === branchNames.length &&
                        branchNames.length > 0 ? (
                        <span className="text-sm">All branches</span>
                      ) : (
                        <span className="text-sm">{p.availableBranches.join(", ")}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => startEditProcess(p)}
                        disabled={role?.role !== "manager"}
                        aria-label="Edit process"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDeleteProcTarget(p)}
                        disabled={role?.role !== "manager"}
                        aria-label="Delete process"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Card>
      </div>

      {/* ADD / EDIT PROCESS ENTRY MODAL */}
      <Dialog
        open={entryModalOpen}
        onOpenChange={(open) => {
          if (!open) closeEntryModal();
        }}
      >
        <DialogContent className={`gap-4 p-5 ${editingId ? "sm:max-w-lg" : "sm:max-w-md"}`}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              {editingId ? (
                <Pencil className="h-4 w-4 text-primary" />
              ) : (
                <Plus className="h-4 w-4 text-primary" />
              )}
              {editingId ? "Edit Process Entry" : "Add Process Entry"}
            </DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              submitEntry();
            }}
          >
            {editingId ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="pe-date" className="mb-1 block text-xs">
                    Date
                  </Label>
                  <Input
                    id="pe-date"
                    type="date"
                    value={form.date}
                    onChange={(e) => setForm({ ...form, date: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="pe-branch" className="mb-1 block text-xs">
                    Branch
                  </Label>
                  <Select
                    value={form.branch || undefined}
                    onValueChange={(v) => setForm({ ...form, branch: v })}
                  >
                    <SelectTrigger id="pe-branch">
                      <SelectValue placeholder="Select" />
                    </SelectTrigger>
                    <SelectContent>
                      {branchNames.map((b) => (
                        <SelectItem key={b} value={b}>
                          {b}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="pe-product" className="mb-1 block text-xs">
                    Product
                  </Label>
                  <Select
                    value={form.productId || undefined}
                    onValueChange={(v) => setForm({ ...form, productId: v, subProductId: "" })}
                  >
                    <SelectTrigger id="pe-product">
                      <SelectValue placeholder="Select" />
                    </SelectTrigger>
                    <SelectContent>
                      {formProducts.length === 0 && (
                        <SelectItem value="__none" disabled>
                          No products
                        </SelectItem>
                      )}
                      {formProducts.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="pe-subproduct" className="mb-1 block text-xs">
                    Sub Product
                  </Label>
                  <Select
                    value={form.subProductId || undefined}
                    onValueChange={(v) => setForm({ ...form, subProductId: v })}
                    disabled={!form.productId}
                  >
                    <SelectTrigger id="pe-subproduct">
                      <SelectValue placeholder={form.productId ? "Select" : "Pick product first"} />
                    </SelectTrigger>
                    <SelectContent>
                      {formSubProducts.length === 0 && (
                        <SelectItem value="__none" disabled>
                          No subproducts
                        </SelectItem>
                      )}
                      {formSubProducts.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="pe-process" className="mb-1 block text-xs">
                    Process
                  </Label>
                  <Select
                    value={form.processId}
                    onValueChange={(v) => setForm({ ...form, processId: v })}
                  >
                    <SelectTrigger id="pe-process">
                      <SelectValue placeholder="Select" />
                    </SelectTrigger>
                    <SelectContent>
                      {availableProcesses.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="pe-target" className="mb-1 block text-xs">
                    Target
                  </Label>
                  <Input
                    id="pe-target"
                    type="number"
                    min="0"
                    value={form.target}
                    onChange={(e) => setForm({ ...form, target: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="pe-manpower" className="mb-1 block text-xs">
                    Manpower
                  </Label>
                  <Input
                    id="pe-manpower"
                    type="number"
                    min="0"
                    value={form.manpower}
                    onChange={(e) => setForm({ ...form, manpower: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="pe-output" className="mb-1 block text-xs">
                    Output
                  </Label>
                  <Input
                    id="pe-output"
                    type="number"
                    min="0"
                    value={form.output}
                    onChange={(e) => setForm({ ...form, output: e.target.value })}
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="rounded-md border border-border/60 bg-muted/30 p-3">
                  <div className="mb-2 flex items-center gap-1.5">
                    <Filter className="h-3.5 w-3.5 text-primary" />
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Entry Context
                    </span>
                    <span className="text-[10px] text-muted-foreground/60">from your filters</span>
                  </div>
                  <div className="flex flex-wrap items-end gap-x-4 gap-y-2.5">
                    <div>
                      <CtxLabel>Date</CtxLabel>
                      {fDate ? (
                        <CtxPill>{fmtDate(form.date)}</CtxPill>
                      ) : (
                        <Input
                          type="date"
                          value={form.date}
                          onChange={(e) => setForm({ ...form, date: e.target.value })}
                          className="h-8 w-[150px] text-xs"
                        />
                      )}
                    </div>
                    <div>
                      <CtxLabel>Branch</CtxLabel>
                      {fBranch !== "__all" ? (
                        <CtxPill>{form.branch}</CtxPill>
                      ) : (
                        <Select
                          value={form.branch || undefined}
                          onValueChange={(v) => setForm({ ...form, branch: v })}
                        >
                          <SelectTrigger className="h-8 min-w-[150px] text-xs">
                            <SelectValue placeholder="Select" />
                          </SelectTrigger>
                          <SelectContent>
                            {branchNames.map((b) => (
                              <SelectItem key={b} value={b}>
                                {b}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                    <div>
                      <CtxLabel>Product</CtxLabel>
                      {fProduct !== "__all" && form.productId ? (
                        <CtxPill>
                          {formProducts.find((p) => p.id === form.productId)?.name ?? "—"}
                        </CtxPill>
                      ) : (
                        <Select
                          value={form.productId || undefined}
                          onValueChange={(v) =>
                            setForm({ ...form, productId: v, subProductId: "" })
                          }
                        >
                          <SelectTrigger className="h-8 min-w-[150px] text-xs">
                            <SelectValue placeholder="Select" />
                          </SelectTrigger>
                          <SelectContent>
                            {formProducts.length === 0 && (
                              <SelectItem value="__none" disabled>
                                No products
                              </SelectItem>
                            )}
                            {formProducts.map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                    <div>
                      <CtxLabel>Sub Product</CtxLabel>
                      <CtxPill>
                        {form.subProductId
                          ? (formSubProducts.find((s) => s.id === form.subProductId)?.name ?? "—")
                          : "All Sub Products"}
                      </CtxPill>
                    </div>
                    <div>
                      <CtxLabel>Process</CtxLabel>
                      {fProcess !== "__all" && form.processId ? (
                        <CtxPill>
                          {processes.find((p) => p.id === form.processId)?.name ?? "—"}
                        </CtxPill>
                      ) : (
                        <Select
                          value={form.processId || undefined}
                          onValueChange={(v) => setForm({ ...form, processId: v })}
                        >
                          <SelectTrigger className="h-8 min-w-[150px] text-xs">
                            <SelectValue placeholder="Select" />
                          </SelectTrigger>
                          <SelectContent>
                            {availableProcesses.length === 0 && (
                              <SelectItem value="__none" disabled>
                                No processes
                              </SelectItem>
                            )}
                            {availableProcesses.map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <Label htmlFor="pe-target" className="mb-1 block text-xs">
                      Target
                    </Label>
                    <Input
                      id="pe-target"
                      type="number"
                      min="0"
                      autoFocus
                      value={form.target}
                      onChange={(e) => setForm({ ...form, target: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="pe-manpower" className="mb-1 block text-xs">
                      Manpower
                    </Label>
                    <Input
                      id="pe-manpower"
                      type="number"
                      min="0"
                      value={form.manpower}
                      onChange={(e) => setForm({ ...form, manpower: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="pe-output" className="mb-1 block text-xs">
                      Output
                    </Label>
                    <Input
                      id="pe-output"
                      type="number"
                      min="0"
                      value={form.output}
                      onChange={(e) => setForm({ ...form, output: e.target.value })}
                    />
                  </div>
                </div>
              </>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={closeEntryModal}>
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="gap-1.5"
                disabled={role?.role !== "manager"}
              >
                <Save className="h-4 w-4" /> Save Entry
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* ADD PROCESS MODAL */}
      <Dialog open={addProcModalOpen} onOpenChange={setAddProcModalOpen}>
        <DialogContent className="sm:max-w-md gap-4 p-5">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Plus className="h-4 w-4 text-primary" />
              Add Process
            </DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              addProcess();
            }}
          >
            <div>
              <Label htmlFor="ap-name" className="mb-1 block text-xs">
                Process Name
              </Label>
              <Input
                id="ap-name"
                autoFocus
                value={newProcName}
                onChange={(e) => setNewProcName(e.target.value)}
                placeholder="e.g. Quality Check"
              />
            </div>
            <div>
              <Label className="mb-1 block text-xs">Available Branches</Label>
              <div className="rounded-md border border-border/60 bg-background/40 p-3">
                <BranchCheckboxes
                  selected={newProcBranches}
                  onChange={setNewProcBranches}
                  processName={newProcName}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAddProcModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="gap-1.5"
                disabled={role?.role !== "manager"}
              >
                <Plus className="h-4 w-4" /> Add Process
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* EDIT PROCESS MODAL */}
      <Dialog
        open={editProcModalOpen}
        onOpenChange={(open) => {
          if (!open) closeEditProcess();
        }}
      >
        <DialogContent className="sm:max-w-md gap-4 p-5">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Pencil className="h-4 w-4 text-primary" />
              Edit Process
            </DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              saveEditProcess();
            }}
          >
            <div>
              <Label htmlFor="ep-name" className="mb-1 block text-xs">
                Process Name
              </Label>
              <Input
                id="ep-name"
                autoFocus
                value={editProcName}
                onChange={(e) => setEditProcName(e.target.value)}
              />
            </div>
            <div>
              <Label className="mb-1 block text-xs">Available Branches</Label>
              <div className="rounded-md border border-border/60 bg-background/40 p-3">
                <BranchCheckboxes
                  selected={editProcBranches}
                  onChange={setEditProcBranches}
                  processName={editProcName}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={closeEditProcess}>
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="gap-1.5"
                disabled={role?.role !== "manager"}
              >
                <Save className="h-4 w-4" /> Save Changes
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* DELETE PROCESS CONFIRMATION MODAL */}
      <Dialog
        open={deleteProcTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteProcTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm gap-4 p-5">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Trash2 className="h-4 w-4 text-destructive" />
              Delete Process
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">
              This action cannot be undone. Existing entries that reference this process will
              remain.
            </p>
            <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
              <span className="font-semibold">{deleteProcTarget?.name}</span>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setDeleteProcTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              className="gap-1.5"
              onClick={confirmDeleteProcess}
              disabled={role?.role !== "manager"}
            >
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
