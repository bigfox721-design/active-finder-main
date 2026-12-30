import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeading } from "@/components/PageHeading";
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
import { supabase } from "@/integrations/supabase/client";
import { useProducts } from "@/hooks/useProduction";
import { toast } from "sonner";
import {
  Package,
  Plus,
  Trash2,
  Pencil,
  Check,
  X,
  Loader2,
  ChevronDown,
  ChevronRight,
  Boxes,
  Layers,
  FlaskConical,
  Calculator,
  ClipboardList,
} from "lucide-react";

type SubProduct = { id: string; product_id: string; name: string; code: string | null };
type RawMaterial = { id: string; name: string; unit: string | null };
type ProductMaterial = {
  id: string;
  product_id: string;
  raw_material_id: string;
  quantity: number;
  raw_material?: RawMaterial | null;
};
type SubProductMaterial = {
  id: string;
  sub_product_id: string;
  raw_material_id: string;
  quantity: number;
  raw_material?: RawMaterial | null;
};

export default function BOMManagement() {
  const { data: products = [] } = useProducts();
  const qc = useQueryClient();

  const [selectedProductId, setSelectedProductId] = useState<string>("");
  const [expandedSubs, setExpandedSubs] = useState<Record<string, boolean>>({});

  // Add material state (product level)
  const [newMatId, setNewMatId] = useState("");
  const [newMatQty, setNewMatQty] = useState("");

  // Edit material state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState("");

  // Add material state (sub-product level)
  const [newSubMatId, setNewSubMatId] = useState<Record<string, string>>({});
  const [newSubMatQty, setNewSubMatQty] = useState<Record<string, string>>({});
  const [editingSubMatId, setEditingSubMatId] = useState<string | null>(null);
  const [editSubMatQty, setEditSubMatQty] = useState("");

  const { data: rawMaterials = [] } = useQuery({
    queryKey: ["raw_materials"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("raw_materials")
        .select("id, name, unit")
        .order("name", { ascending: true });
      if (error) throw error;
      return data as RawMaterial[];
    },
  });

  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as SubProduct[];
    },
  });

  const { data: productMaterials = [], isLoading: pmLoading } = useQuery({
    queryKey: ["product_materials", selectedProductId],
    enabled: !!selectedProductId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("product_materials")
        .select("*, raw_material:raw_materials(id, name, unit)")
        .eq("product_id", selectedProductId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as ProductMaterial[];
    },
  });

  const { data: subProductMaterials = [], isLoading: spmLoading } = useQuery({
    queryKey: ["sub_product_materials", selectedProductId],
    enabled: !!selectedProductId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_product_materials")
        .select("*, raw_material:raw_materials(id, name, unit)")
        .in(
          "sub_product_id",
          subProducts.filter((s) => s.product_id === selectedProductId).map((s) => s.id),
        );
      if (error) throw error;
      return data as SubProductMaterial[];
    },
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["product_materials"] });
    qc.invalidateQueries({ queryKey: ["sub_product_materials"] });
  };

  const selectedProduct = products.find((p) => p.id === selectedProductId);
  const productSubs = subProducts.filter((s) => s.product_id === selectedProductId);

  // ── Product-level BOM ──

  const addProductMaterial = async () => {
    if (!selectedProductId) return toast.error("Select a product first");
    if (!newMatId) return toast.error("Select a raw material");
    const qty = Number(newMatQty || 1);
    if (qty <= 0) return toast.error("Enter valid quantity");

    const existing = productMaterials.find((pm) => pm.raw_material_id === newMatId);
    if (existing) {
      const { error } = await (supabase as any)
        .from("product_materials")
        .update({ quantity: qty })
        .eq("id", existing.id);
      if (error) return toast.error(error.message);
    } else {
      const { error } = await (supabase as any).from("product_materials").insert({
        product_id: selectedProductId,
        raw_material_id: newMatId,
        quantity: qty,
      });
      if (error) return toast.error(error.message);
    }
    toast.success("Material added to BOM");
    setNewMatId("");
    setNewMatQty("");
    refresh();
  };

  const removeProductMaterial = async (id: string) => {
    const { error } = await (supabase as any).from("product_materials").delete().eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Material removed");
    refresh();
  };

  const saveProductMaterialQty = async (id: string) => {
    const qty = Number(editQty);
    if (!Number.isFinite(qty) || qty <= 0) return toast.error("Enter valid quantity");
    const { error } = await (supabase as any)
      .from("product_materials")
      .update({ quantity: qty })
      .eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Quantity updated");
    setEditingId(null);
    setEditQty("");
    refresh();
  };

  // ── Sub-product-level BOM ──

  const addSubProductMaterial = async (subId: string) => {
    const matId = newSubMatId[subId];
    const qty = Number(newSubMatQty[subId] || 1);
    if (!matId) return toast.error("Select a raw material");
    if (qty <= 0) return toast.error("Enter valid quantity");

    const existing = subProductMaterials.find(
      (sm) => sm.sub_product_id === subId && sm.raw_material_id === matId,
    );
    if (existing) {
      const { error } = await (supabase as any)
        .from("sub_product_materials")
        .update({ quantity: qty })
        .eq("id", existing.id);
      if (error) return toast.error(error.message);
    } else {
      const { error } = await (supabase as any).from("sub_product_materials").insert({
        sub_product_id: subId,
        raw_material_id: matId,
        quantity: qty,
      });
      if (error) return toast.error(error.message);
    }
    toast.success("Material added to sub-product BOM");
    setNewSubMatId((prev) => ({ ...prev, [subId]: "" }));
    setNewSubMatQty((prev) => ({ ...prev, [subId]: "" }));
    refresh();
  };

  const removeSubProductMaterial = async (id: string) => {
    const { error } = await (supabase as any).from("sub_product_materials").delete().eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Material removed");
    refresh();
  };

  const saveSubProductMaterialQty = async (id: string) => {
    const qty = Number(editSubMatQty);
    if (!Number.isFinite(qty) || qty <= 0) return toast.error("Enter valid quantity");
    const { error } = await (supabase as any)
      .from("sub_product_materials")
      .update({ quantity: qty })
      .eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Quantity updated");
    setEditingSubMatId(null);
    setEditSubMatQty("");
    refresh();
  };

  const toggleSub = (subId: string) =>
    setExpandedSubs((prev) => ({ ...prev, [subId]: !prev[subId] }));

  const isLoading = pmLoading || spmLoading;
  const totalProductQty =
    Math.round(productMaterials.reduce((sum, m) => sum + (Number(m.quantity) || 0), 0) * 1000) /
    1000;

  const statCards = [
    {
      label: "Raw Materials",
      value: productMaterials.length,
      hint: "Product level",
      icon: FlaskConical,
    },
    {
      label: "Qty per Unit",
      value: totalProductQty,
      hint: "Total material quantity",
      icon: Calculator,
    },
    {
      label: "Sub-Products",
      value: productSubs.length,
      hint: "Linked components",
      icon: Layers,
    },
    {
      label: "Sub BOM Items",
      value: subProductMaterials.length,
      hint: "Across all sub-products",
      icon: ClipboardList,
    },
  ];

  return (
    <AppShell>
      <div className="mb-6">
        <PageHeading icon={<Boxes />}>
          <PageTitle className="flex-wrap gap-y-0">
            Bill of <span className="text-gradient">Materials</span>
          </PageTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Configure raw material requirements for products and their sub-products.
          </p>
        </PageHeading>
      </div>

      {/* Product Selector */}
      <Card className="glass rounded-2xl p-5 mb-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="w-full max-w-xl">
            <Label className="mb-1.5 flex items-center gap-2 text-sm font-medium">
              <Package className="h-4 w-4 text-primary" />
              Select Product
            </Label>
            <Select value={selectedProductId} onValueChange={setSelectedProductId}>
              <SelectTrigger className="h-10 bg-background/50">
                <SelectValue placeholder="Choose a product to view/edit its BOM" />
              </SelectTrigger>
              <SelectContent>
                {products.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name} {p.code ? `(${p.code})` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {selectedProduct && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 font-medium text-primary">
                <FlaskConical className="h-3.5 w-3.5" />
                {productMaterials.length} materials
              </span>
              {productSubs.length > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-secondary/60 px-3 py-1 font-medium text-muted-foreground">
                  <Layers className="h-3.5 w-3.5" />
                  {productSubs.length} sub-products
                </span>
              )}
            </div>
          )}
        </div>
      </Card>

      {!selectedProductId && (
        <Card className="glass rounded-2xl p-10 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Boxes className="h-8 w-8" />
          </div>
          <h2 className="font-display text-lg font-semibold">No product selected</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Select a product above to manage its Bill of Materials.
          </p>
        </Card>
      )}

      {selectedProductId && isLoading && (
        <Card className="glass rounded-2xl p-10">
          <div className="flex flex-col items-center justify-center gap-3">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Loading Bill of Materials…</p>
          </div>
        </Card>
      )}

      {selectedProductId && !isLoading && (
        <div className="space-y-6">
          {/* Summary stats */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {statCards.map((stat) => (
              <Card key={stat.label} className="glass rounded-2xl p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      {stat.label}
                    </p>
                    <p className="mt-1 font-display text-2xl font-bold tabular-nums leading-none">
                      {stat.value}
                    </p>
                    <p className="mt-1.5 truncate text-[11px] text-muted-foreground">{stat.hint}</p>
                  </div>
                  <span className="shrink-0 rounded-xl bg-primary/10 p-2.5 text-primary">
                    <stat.icon className="h-5 w-5" />
                  </span>
                </div>
              </Card>
            ))}
          </div>

          {/* ── Product-Level BOM ── */}
          <Card className="glass rounded-2xl p-5 md:p-6">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="rounded-xl bg-primary/10 p-2.5 text-primary">
                  <Package className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="text-base font-semibold">
                    {selectedProduct?.name} — Raw Materials
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Materials needed to manufacture one unit
                  </p>
                </div>
              </div>
              {selectedProduct?.code && (
                <span className="rounded-md bg-primary/10 px-2.5 py-1 font-mono text-xs text-primary">
                  {selectedProduct.code}
                </span>
              )}
            </div>

            {/* Add Material Form */}
            <div className="mb-4 flex flex-col gap-2 rounded-xl border border-border/50 bg-secondary/30 p-3 sm:flex-row sm:items-center">
              <Select value={newMatId} onValueChange={setNewMatId}>
                <SelectTrigger className="bg-background/60 sm:w-[240px]">
                  <SelectValue placeholder="Select raw material" />
                </SelectTrigger>
                <SelectContent>
                  {rawMaterials.map((rm) => (
                    <SelectItem key={rm.id} value={rm.id}>
                      {rm.name} ({rm.unit ?? "pcs"})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                type="number"
                min={0}
                placeholder="Qty per unit"
                value={newMatQty}
                onChange={(e) => setNewMatQty(e.target.value)}
                className="bg-background/60 sm:w-[130px]"
              />
              <Button onClick={addProductMaterial} className="gap-1.5 bg-gradient-primary">
                <Plus className="h-4 w-4" /> Add Material
              </Button>
            </div>

            {/* Materials Table */}
            {productMaterials.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border/60 py-10 text-center">
                <FlaskConical className="mx-auto mb-2 h-7 w-7 text-muted-foreground/50" />
                <p className="text-sm font-medium">No raw materials yet</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Add the first material using the form above.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border/50">
                <table className="w-full text-sm">
                  <thead className="bg-secondary/50">
                    <tr className="border-b border-border/50 text-xs uppercase tracking-wider text-muted-foreground">
                      <th className="px-4 py-2.5 text-left font-medium">S.No</th>
                      <th className="px-4 py-2.5 text-left font-medium">Raw Material</th>
                      <th className="px-4 py-2.5 text-left font-medium">Unit</th>
                      <th className="px-4 py-2.5 text-right font-medium">Qty per Unit</th>
                      <th className="w-24 px-4 py-2.5 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productMaterials.map((m, idx) => (
                      <tr
                        key={m.id}
                        className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/30"
                      >
                        <td className="px-4 py-3 text-xs text-muted-foreground">{idx + 1}</td>
                        <td className="px-4 py-3 font-medium">{m.raw_material?.name ?? "—"}</td>
                        <td className="px-4 py-3">
                          <span className="rounded-md bg-muted/70 px-2 py-0.5 text-xs text-muted-foreground">
                            {m.raw_material?.unit ?? "pcs"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {editingId === m.id ? (
                            <Input
                              type="number"
                              min={0}
                              value={editQty}
                              onChange={(e) => setEditQty(e.target.value)}
                              className="inline-block h-8 w-20 text-right"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === "Enter") saveProductMaterialQty(m.id);
                                if (e.key === "Escape") setEditingId(null);
                              }}
                            />
                          ) : (
                            <span
                              className="cursor-pointer font-semibold tabular-nums hover:text-primary"
                              onClick={() => {
                                setEditingId(m.id);
                                setEditQty(String(m.quantity));
                              }}
                            >
                              {m.quantity}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {editingId === m.id ? (
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7 text-emerald-600"
                                onClick={() => saveProductMaterialQty(m.id)}
                              >
                                <Check className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                onClick={() => setEditingId(null)}
                              >
                                <X className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7 text-primary hover:text-primary"
                                onClick={() => {
                                  setEditingId(m.id);
                                  setEditQty(String(m.quantity));
                                }}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7 text-destructive hover:text-destructive"
                                onClick={() => removeProductMaterial(m.id)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* ── Sub-Product BOMs ── */}
          {productSubs.length > 0 && (
            <Card className="glass rounded-2xl p-5 md:p-6">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="rounded-xl bg-primary/10 p-2.5 text-primary">
                    <Layers className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="text-base font-semibold">Sub-Product BOMs</h2>
                    <p className="text-xs text-muted-foreground">
                      Material requirements for each component
                    </p>
                  </div>
                </div>
                <span className="rounded-full bg-secondary/70 px-3 py-1 text-xs font-medium text-muted-foreground">
                  {productSubs.length} sub-products
                </span>
              </div>
              <div className="space-y-3">
                {productSubs.map((sub) => {
                  const subMats = subProductMaterials.filter((sm) => sm.sub_product_id === sub.id);
                  const isExpanded = !!expandedSubs[sub.id];
                  return (
                    <div
                      key={sub.id}
                      className="overflow-hidden rounded-xl border border-border/50 bg-secondary/20"
                    >
                      <button
                        type="button"
                        onClick={() => toggleSub(sub.id)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium transition-colors hover:bg-secondary/50"
                      >
                        <span className="rounded-lg bg-background/60 p-1.5 text-primary">
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                        </span>
                        <span className="truncate">{sub.name}</span>
                        {sub.code && (
                          <span className="rounded-md bg-primary/10 px-2 py-0.5 font-mono text-xs text-primary">
                            {sub.code}
                          </span>
                        )}
                        <span className="ml-auto shrink-0 rounded-full bg-background/60 px-2.5 py-1 text-xs font-normal text-muted-foreground">
                          {subMats.length} {subMats.length === 1 ? "material" : "materials"}
                        </span>
                      </button>
                      {isExpanded && (
                        <div className="border-t border-border/40 bg-background/20 px-4 pb-4">
                          {/* Add sub-product material */}
                          <div className="my-3 flex flex-col gap-2 rounded-lg border border-border/50 bg-secondary/30 p-2.5 sm:flex-row sm:items-center">
                            <Select
                              value={newSubMatId[sub.id] || ""}
                              onValueChange={(v) =>
                                setNewSubMatId((prev) => ({ ...prev, [sub.id]: v }))
                              }
                            >
                              <SelectTrigger className="bg-background/60 sm:w-[220px]">
                                <SelectValue placeholder="Select raw material" />
                              </SelectTrigger>
                              <SelectContent>
                                {rawMaterials.map((rm) => (
                                  <SelectItem key={rm.id} value={rm.id}>
                                    {rm.name} ({rm.unit ?? "pcs"})
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Input
                              type="number"
                              min={0}
                              placeholder="Qty"
                              value={newSubMatQty[sub.id] || ""}
                              onChange={(e) =>
                                setNewSubMatQty((prev) => ({ ...prev, [sub.id]: e.target.value }))
                              }
                              className="bg-background/60 sm:w-[110px]"
                            />
                            <Button
                              size="sm"
                              onClick={() => addSubProductMaterial(sub.id)}
                              className="gap-1.5 bg-gradient-primary"
                            >
                              <Plus className="h-3.5 w-3.5" /> Add Material
                            </Button>
                          </div>

                          {subMats.length === 0 ? (
                            <div className="rounded-lg border border-dashed border-border/60 py-6 text-center">
                              <FlaskConical className="mx-auto mb-1.5 h-5 w-5 text-muted-foreground/50" />
                              <p className="text-xs text-muted-foreground">
                                No materials defined for this sub-product.
                              </p>
                            </div>
                          ) : (
                            <div className="overflow-x-auto rounded-lg border border-border/50">
                              <table className="w-full text-sm">
                                <thead className="bg-secondary/50">
                                  <tr className="border-b border-border/50 text-xs uppercase tracking-wider text-muted-foreground">
                                    <th className="px-3 py-2 text-left font-medium">
                                      Raw Material
                                    </th>
                                    <th className="px-3 py-2 text-left font-medium">Unit</th>
                                    <th className="px-3 py-2 text-right font-medium">Qty</th>
                                    <th className="w-20 px-3 py-2 text-right font-medium">
                                      Actions
                                    </th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {subMats.map((m) => (
                                    <tr
                                      key={m.id}
                                      className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/30"
                                    >
                                      <td className="px-3 py-2.5 font-medium">
                                        {m.raw_material?.name ?? "—"}
                                      </td>
                                      <td className="px-3 py-2.5">
                                        <span className="rounded-md bg-muted/70 px-2 py-0.5 text-xs text-muted-foreground">
                                          {m.raw_material?.unit ?? "pcs"}
                                        </span>
                                      </td>
                                      <td className="px-3 py-2.5 text-right">
                                        {editingSubMatId === m.id ? (
                                          <Input
                                            type="number"
                                            min={0}
                                            value={editSubMatQty}
                                            onChange={(e) => setEditSubMatQty(e.target.value)}
                                            className="inline-block h-7 w-16 text-right"
                                            autoFocus
                                            onKeyDown={(e) => {
                                              if (e.key === "Enter")
                                                saveSubProductMaterialQty(m.id);
                                              if (e.key === "Escape") setEditingSubMatId(null);
                                            }}
                                          />
                                        ) : (
                                          <span
                                            className="cursor-pointer font-semibold tabular-nums hover:text-primary"
                                            onClick={() => {
                                              setEditingSubMatId(m.id);
                                              setEditSubMatQty(String(m.quantity));
                                            }}
                                          >
                                            {m.quantity}
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-3 py-2.5 text-right">
                                        {editingSubMatId === m.id ? (
                                          <div className="flex items-center justify-end gap-1">
                                            <Button
                                              size="icon"
                                              variant="ghost"
                                              className="h-6 w-6 text-emerald-600"
                                              onClick={() => saveSubProductMaterialQty(m.id)}
                                            >
                                              <Check className="h-3 w-3" />
                                            </Button>
                                            <Button
                                              size="icon"
                                              variant="ghost"
                                              className="h-6 w-6"
                                              onClick={() => setEditingSubMatId(null)}
                                            >
                                              <X className="h-3 w-3" />
                                            </Button>
                                          </div>
                                        ) : (
                                          <div className="flex items-center justify-end gap-1">
                                            <Button
                                              size="icon"
                                              variant="ghost"
                                              className="h-6 w-6 text-primary hover:text-primary"
                                              onClick={() => {
                                                setEditingSubMatId(m.id);
                                                setEditSubMatQty(String(m.quantity));
                                              }}
                                            >
                                              <Pencil className="h-3 w-3" />
                                            </Button>
                                            <Button
                                              size="icon"
                                              variant="ghost"
                                              className="h-6 w-6 text-destructive hover:text-destructive"
                                              onClick={() => removeSubProductMaterial(m.id)}
                                            >
                                              <Trash2 className="h-3 w-3" />
                                            </Button>
                                          </div>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </div>
      )}
    </AppShell>
  );
}
