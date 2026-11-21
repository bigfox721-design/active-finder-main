import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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

  return (
    <AppShell>
      <PageTitle>
        Bill of <span className="text-gradient">Materials</span>
      </PageTitle>

      {/* Product Selector */}
      <Card className="p-5 mb-6">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-[250px]">
            <Label className="text-sm font-medium mb-1.5 block">Select Product</Label>
            <Select value={selectedProductId} onValueChange={setSelectedProductId}>
              <SelectTrigger>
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
            <div className="text-sm text-muted-foreground">
              <span className="font-medium">{productMaterials.length}</span> materials
              {productSubs.length > 0 && (
                <>
                  {" "}
                  · <span className="font-medium">{productSubs.length}</span> sub-products
                </>
              )}
            </div>
          )}
        </div>
      </Card>

      {!selectedProductId && (
        <Card className="p-10 text-center text-muted-foreground">
          <Boxes className="h-10 w-10 mx-auto mb-3 opacity-40" />
          <p className="text-sm">Select a product above to manage its Bill of Materials</p>
        </Card>
      )}

      {selectedProductId && isLoading && (
        <div className="flex justify-center py-10">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      )}

      {selectedProductId && !isLoading && (
        <div className="space-y-6">
          {/* ── Product-Level BOM ── */}
          <Card className="p-5">
            <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
              <Package className="h-4.5 w-4.5 text-primary" />
              {selectedProduct?.name} — Raw Materials
            </h2>

            {/* Add Material Form */}
            <div className="flex flex-col sm:flex-row gap-2 mb-4">
              <Select value={newMatId} onValueChange={setNewMatId}>
                <SelectTrigger className="sm:w-[220px]">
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
                className="sm:w-[120px]"
              />
              <Button onClick={addProductMaterial} className="gap-1">
                <Plus className="h-4 w-4" /> Add
              </Button>
            </div>

            {/* Materials Table */}
            {productMaterials.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4 text-center">
                No raw materials defined for this product. Add one above.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-muted-foreground">
                      <th className="text-left py-2 px-3">#</th>
                      <th className="text-left py-2 px-3">Raw Material</th>
                      <th className="text-left py-2 px-3">Unit</th>
                      <th className="text-right py-2 px-3">Qty per Unit</th>
                      <th className="w-24 text-right py-2 px-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productMaterials.map((m, idx) => (
                      <tr key={m.id} className="border-b last:border-0 hover:bg-secondary/30">
                        <td className="py-2.5 px-3 text-muted-foreground">{idx + 1}</td>
                        <td className="py-2.5 px-3 font-medium">{m.raw_material?.name ?? "—"}</td>
                        <td className="py-2.5 px-3 text-muted-foreground">
                          {m.raw_material?.unit ?? "pcs"}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {editingId === m.id ? (
                            <Input
                              type="number"
                              min={0}
                              value={editQty}
                              onChange={(e) => setEditQty(e.target.value)}
                              className="h-8 w-20 text-right inline-block"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === "Enter") saveProductMaterialQty(m.id);
                                if (e.key === "Escape") setEditingId(null);
                              }}
                            />
                          ) : (
                            <span
                              className="tabular-nums font-semibold cursor-pointer hover:text-primary"
                              onClick={() => {
                                setEditingId(m.id);
                                setEditQty(String(m.quantity));
                              }}
                            >
                              {m.quantity}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right">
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
            <Card className="p-5">
              <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
                <Package className="h-4.5 w-4.5 text-primary" />
                Sub-Products ({productSubs.length})
              </h2>
              <div className="space-y-3">
                {productSubs.map((sub) => {
                  const subMats = subProductMaterials.filter((sm) => sm.sub_product_id === sub.id);
                  const isExpanded = !!expandedSubs[sub.id];
                  return (
                    <div key={sub.id} className="border rounded-lg overflow-hidden">
                      <button
                        type="button"
                        onClick={() => toggleSub(sub.id)}
                        className="w-full flex items-center gap-2 px-4 py-3 text-sm font-medium hover:bg-secondary/50 transition-colors"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                        <span>{sub.name}</span>
                        {sub.code && <span className="text-muted-foreground">({sub.code})</span>}
                        <span className="ml-auto text-xs text-muted-foreground">
                          {subMats.length} materials
                        </span>
                      </button>
                      {isExpanded && (
                        <div className="px-4 pb-4 border-t">
                          {/* Add sub-product material */}
                          <div className="flex flex-col sm:flex-row gap-2 my-3">
                            <Select
                              value={newSubMatId[sub.id] || ""}
                              onValueChange={(v) =>
                                setNewSubMatId((prev) => ({ ...prev, [sub.id]: v }))
                              }
                            >
                              <SelectTrigger className="sm:w-[200px]">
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
                              className="sm:w-[100px]"
                            />
                            <Button
                              size="sm"
                              onClick={() => addSubProductMaterial(sub.id)}
                              className="gap-1"
                            >
                              <Plus className="h-3.5 w-3.5" /> Add
                            </Button>
                          </div>

                          {subMats.length === 0 ? (
                            <p className="text-xs text-muted-foreground py-2 text-center">
                              No materials defined
                            </p>
                          ) : (
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="border-b text-muted-foreground">
                                  <th className="text-left py-1.5 px-2">Raw Material</th>
                                  <th className="text-left py-1.5 px-2">Unit</th>
                                  <th className="text-right py-1.5 px-2">Qty</th>
                                  <th className="w-20 text-right py-1.5 px-2">Actions</th>
                                </tr>
                              </thead>
                              <tbody>
                                {subMats.map((m) => (
                                  <tr key={m.id} className="border-b last:border-0">
                                    <td className="py-1.5 px-2 font-medium">
                                      {m.raw_material?.name ?? "—"}
                                    </td>
                                    <td className="py-1.5 px-2 text-muted-foreground">
                                      {m.raw_material?.unit ?? "pcs"}
                                    </td>
                                    <td className="py-1.5 px-2 text-right">
                                      {editingSubMatId === m.id ? (
                                        <Input
                                          type="number"
                                          min={0}
                                          value={editSubMatQty}
                                          onChange={(e) => setEditSubMatQty(e.target.value)}
                                          className="h-7 w-16 text-right inline-block"
                                          autoFocus
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") saveSubProductMaterialQty(m.id);
                                            if (e.key === "Escape") setEditingSubMatId(null);
                                          }}
                                        />
                                      ) : (
                                        <span
                                          className="tabular-nums font-semibold cursor-pointer hover:text-primary"
                                          onClick={() => {
                                            setEditingSubMatId(m.id);
                                            setEditSubMatQty(String(m.quantity));
                                          }}
                                        >
                                          {m.quantity}
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-1.5 px-2 text-right">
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
