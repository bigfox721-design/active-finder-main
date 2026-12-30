import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import styles from "./Suppliers.module.css";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import type { Supplier } from "@/lib/types";
import {
  Users,
  Loader2,
  Plus,
  Pencil,
  CheckCircle2,
  CirclePause,
  Search,
  Building2,
  ContactRound,
  Phone,
  Mail,
} from "lucide-react";

export default function SuppliersPage() {
  const qc = useQueryClient();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);

  const [formName, setFormName] = useState("");
  const [formContact, setFormContact] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [formStatus, setFormStatus] = useState<"active" | "inactive">("active");

  const {
    data: suppliers = [],
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["suppliers", statusFilter],
    queryFn: async () => {
      let q = supabase.from("suppliers").select("*").order("name", { ascending: true });
      if (statusFilter === "active" || statusFilter === "inactive") {
        q = q.eq("status", statusFilter);
      }
      const { data, error } = await q;
      if (error) throw error;
      return data as Supplier[];
    },
  });

  const filtered = useMemo(() => {
    if (!search.trim()) return suppliers;
    const s = search.toLowerCase();
    return suppliers.filter(
      (sup) =>
        sup.name.toLowerCase().includes(s) ||
        (sup.contact_person ?? "").toLowerCase().includes(s) ||
        (sup.phone ?? "").includes(s) ||
        (sup.email ?? "").toLowerCase().includes(s),
    );
  }, [suppliers, search]);

  const resetForm = () => {
    setFormName("");
    setFormContact("");
    setFormPhone("");
    setFormEmail("");
    setFormAddress("");
    setFormStatus("active");
    setEditingSupplier(null);
  };

  const openCreate = () => {
    resetForm();
    setDialogOpen(true);
  };

  const openEdit = (sup: Supplier) => {
    setEditingSupplier(sup);
    setFormName(sup.name);
    setFormContact(sup.contact_person ?? "");
    setFormPhone(sup.phone ?? "");
    setFormEmail(sup.email ?? "");
    setFormAddress(sup.address ?? "");
    setFormStatus(sup.status);
    setDialogOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!formName.trim()) throw new Error("Supplier name is required");

      const payload = {
        name: formName.trim(),
        contact_person: formContact.trim() || null,
        phone: formPhone.trim() || null,
        email: formEmail.trim() || null,
        address: formAddress.trim() || null,
        status: formStatus,
      };

      if (editingSupplier) {
        const { data, error } = await supabase
          .from("suppliers")
          .update(payload)
          .eq("id", editingSupplier.id)
          .select("id, name")
          .maybeSingle();
        if (error) throw error;
        if (!data)
          throw new Error(
            "Supplier was not updated. Check your edit access or refresh the supplier list.",
          );
        if (data.name !== payload.name)
          throw new Error("The supplier name was not saved. Please refresh and retry.");
      } else {
        const { error } = await supabase.from("suppliers").insert(payload);
        if (error) throw error;
      }
    },
    onSuccess: async () => {
      if (editingSupplier && editingSupplier.name !== formName.trim()) setSearch("");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["suppliers"] }),
        qc.invalidateQueries({ queryKey: ["purchase_orders"] }),
      ]);
      toast.success(editingSupplier ? "Supplier updated" : "Supplier created");
      setDialogOpen(false);
      resetForm();
    },
    onError: (e) => toast.error(e?.message ?? "Failed to save supplier"),
  });

  const stats = useMemo(() => {
    const active = suppliers.filter((s) => s.status === "active").length;
    const inactive = suppliers.filter((s) => s.status === "inactive").length;
    return { total: suppliers.length, active, inactive };
  }, [suppliers]);

  return (
    <AppShell>
      <div className={styles.page}>
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
              <Users className="size-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <PageTitle className="flex-wrap gap-y-0">
                Supplier <span className="text-gradient">Management</span>
              </PageTitle>
              <p className="text-sm text-muted-foreground">
                Manage your suppliers and vendor contacts
              </p>
            </div>
          </div>
          <Button className="gap-1.5" onClick={openCreate}>
            <Plus className="size-4" />
            Add Supplier
          </Button>
        </header>
        <dl className={styles.stats}>
          {(
            [
              ["Total suppliers", stats.total, Building2, "bg-accent/10 text-accent"],
              ["Active", stats.active, CheckCircle2, "bg-primary/10 text-primary"],
              ["Inactive", stats.inactive, CirclePause, "bg-secondary text-muted-foreground"],
            ] as const
          ).map(([label, value, Icon, tone]) => (
            <div key={label} className={styles.metric + " glass rounded-2xl"}>
              <dt className="text-muted-foreground">
                <span className={styles.metricIcon + " " + tone}>
                  <Icon size={19} aria-hidden="true" />
                </span>
                {label}
              </dt>
              <dd className="font-display font-semibold tabular-nums">
                {isLoading || isError ? "\u2014" : value}
              </dd>
            </div>
          ))}
        </dl>
        <Card className="glass overflow-hidden rounded-2xl">
          <div className={styles.toolbar}>
            <h2 className="mr-auto flex items-center gap-2 font-display text-base font-semibold">
              <ContactRound className="size-5 text-primary" aria-hidden="true" />
              Supplier directory
              {!isLoading && !isError && (
                <span className="rounded-full bg-secondary px-2 py-0.5 text-xs tabular-nums text-muted-foreground">
                  {filtered.length}
                </span>
              )}
            </h2>
            <div className={styles.search}>
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                type="search"
                aria-label="Search suppliers"
                placeholder="Search suppliers or contacts"
                className="pl-9"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger aria-label="Filter suppliers by status" className="w-[140px]">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {isError ? (
            <p role="alert" className="p-6 text-sm text-destructive">
              Could not load suppliers. Please refresh and try again.
            </p>
          ) : isLoading ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : (
            <Table className={styles.directory} aria-label="Supplier directory">
              <TableHeader>
                <TableRow>
                  <TableHead>Supplier</TableHead>
                  <TableHead>Contact person</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((sup) => (
                  <TableRow key={sup.id} className={styles.supplier}>
                    <TableCell>
                      <div className={styles.identity}>
                        <span aria-hidden="true" className={styles.initials}>
                          {sup.name
                            .trim()
                            .split(/\s+/)
                            .slice(0, 2)
                            .map((word) => word[0])
                            .join("")
                            .toUpperCase()}
                        </span>
                        <strong className="min-w-0 font-semibold">{sup.name}</strong>
                      </div>
                    </TableCell>
                    <TableCell data-label="Contact">{sup.contact_person || "\u2014"}</TableCell>
                    <TableCell data-label="Phone" className="tabular-nums">
                      {sup.phone ? (
                        <a className={styles.contact} href={"tel:" + sup.phone}>
                          <Phone size={14} aria-hidden="true" />
                          {sup.phone}
                        </a>
                      ) : (
                        "\u2014"
                      )}
                    </TableCell>
                    <TableCell data-label="Email">
                      {sup.email ? (
                        <a className={styles.contact} href={"mailto:" + sup.email}>
                          <Mail size={14} aria-hidden="true" />
                          {sup.email}
                        </a>
                      ) : (
                        "\u2014"
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={
                          sup.status === "active"
                            ? "gap-1.5 rounded-full bg-success/10 text-success border-success/20 light:text-emerald-800"
                            : "gap-1.5 rounded-full bg-muted text-muted-foreground border-border"
                        }
                      >
                        <span className="size-1.5 rounded-full bg-current" />
                        {sup.status === "active" ? "Active" : "Inactive"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={"Edit " + sup.name}
                        className="h-8 text-xs gap-1.5 rounded-lg bg-transparent hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                        onClick={() => openEdit(sup)}
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {filtered.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                      No suppliers found.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>
      {/* Create/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingSupplier ? "Edit Supplier" : "Add Supplier"}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4 py-2">
            <div className="col-span-2">
              <Label className="mb-1.5 block">Supplier Name *</Label>
              <Input
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. ABC Materials Pvt Ltd"
              />
            </div>
            <div>
              <Label className="mb-1.5 block">Contact Person</Label>
              <Input
                value={formContact}
                onChange={(e) => setFormContact(e.target.value)}
                placeholder="e.g. John Doe"
              />
            </div>
            <div>
              <Label className="mb-1.5 block">Phone</Label>
              <Input
                value={formPhone}
                onChange={(e) => setFormPhone(e.target.value)}
                placeholder="e.g. +91 98765 43210"
              />
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Email</Label>
              <Input
                type="email"
                value={formEmail}
                onChange={(e) => setFormEmail(e.target.value)}
                placeholder="e.g. sales@abc.com"
              />
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Address</Label>
              <Textarea
                value={formAddress}
                onChange={(e) => setFormAddress(e.target.value)}
                placeholder="Full address"
                rows={2}
              />
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Status</Label>
              <Select
                value={formStatus}
                onValueChange={(v) => setFormStatus(v as "active" | "inactive")}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => saveMutation.mutate()}
              disabled={!formName.trim() || saveMutation.isPending}
            >
              {saveMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
              {editingSupplier ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
