import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { toast } from "sonner";
import { useNotifications } from "@/hooks/useNotifications";
import {
  Package,
  ShoppingCart,
  AlertTriangle,
  CheckCircle,
  Clock,
  TrendingUp,
  Plus,
  Search,
  X,
  Truck,
  Users,
  Factory,
  FileText,
  RefreshCw,
  Filter,
  Edit,
  Ban,
  Eye,
  ChevronDown,
  ChevronUp,
  Building2,
  Hash,
  IndianRupee,
  CheckCircle2,
  XCircle,
  PackageCheck,
  PackageX,
  Timer,
  BarChart3,
  AlertCircle,
  ClipboardList,
  Send,
  ArrowRight,
} from "lucide-react";

interface Customer {
  id: string;
  name: string;
  contact_person?: string;
  phone?: string;
  email?: string;
  gst_number?: string;
  status: string;
}

interface Product {
  id: string;
  name: string;
  code?: string;
  unit?: string;
}

interface SubProduct {
  id: string;
  name: string;
  product_id: string;
}

interface CustomerRequirement {
  id: string;
  customer_id: string;
  product_id: string;
  sub_product_id?: string;
  required_qty: number;
  requirement_month: number;
  requirement_year: number;
  status: string;
  fulfilled_qty: number;
  remaining_qty: number;
  production_required: number;
  approved_stock_snapshot: number;
  created_at: string;
  customer_name?: string;
  product_name?: string;
  product_unit?: string;
  product_code?: string;
  sub_product_name?: string;
  created_by_name?: string;
  current_approved_stock?: number;
  produced_approved_qty?: number;
  is_overdue?: boolean;
}

interface Fulfillment {
  id: string;
  requirement_id: string;
  customer_id: string;
  product_id: string;
  fulfilled_qty: number;
  batch_number?: string;
  finished_goods_id?: string;
  sale_id?: string;
  invoice_number?: string;
  status: string;
  fulfilled_by?: string;
  fulfilled_at?: string;
  created_at: string;
  customer_name?: string;
  product_name?: string;
  product_unit?: string;
  product_code?: string;
  requirement_qty?: number;
  requirement_month?: number;
  requirement_year?: number;
  requirement_status?: string;
  fulfilled_by_name?: string;
  invoice_created_at?: string;
  invoice_status?: string;
}

const MONTH_NAMES = [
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

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800 border-yellow-300",
  partially_fulfilled: "bg-blue-100 text-blue-800 border-blue-300",
  fulfilled: "bg-green-100 text-green-800 border-green-300",
  cancelled: "bg-gray-100 text-gray-800 border-gray-300",
  confirmed: "bg-green-100 text-green-800 border-green-300",
  draft: "bg-yellow-100 text-yellow-800 border-yellow-300",
};

export default function CustomerRequirements() {
  const { branchId } = useBranch();
  const queryClient = useQueryClient();
  const { refetch: refetchNotifications } = useNotifications();

  const [searchQuery, setSearchQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterMonth, setFilterMonth] = useState<string>("all");
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showFulfillDialog, setShowFulfillDialog] = useState(false);
  const [showDetailsDialog, setShowDetailsDialog] = useState(false);
  const [selectedRequirement, setSelectedRequirement] = useState<CustomerRequirement | null>(null);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [reqForm, setReqForm] = useState({
    customer_id: "",
    product_id: "",
    sub_product_id: "",
    required_qty: "",
    requirement_month: new Date().getMonth() + 1,
    requirement_year: new Date().getFullYear(),
  });

  // Fulfillment form
  const [fulfillForm, setFulfillForm] = useState({
    fulfilled_qty: "",
    batch_number: "",
    invoice_number: "",
    sale_id: "",
  });

  // Fetch customers
  const { data: customers = [] } = useQuery<Customer[]>({
    queryKey: ["customers", branchId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("customers")
        .select("*")
        .eq("branch_id", branchId!)
        .eq("status", "active")
        .order("name");
      if (error) throw error;
      return data || [];
    },
    enabled: !!branchId,
  });

  // Fetch products
  const { data: products = [] } = useQuery<Product[]>({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("products").select("*").order("name");
      if (error) throw error;
      return data || [];
    },
  });

  // Fetch sub-products
  const { data: subProducts = [] } = useQuery<SubProduct[]>({
    queryKey: ["sub_products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("sub_products").select("id, name, product_id");
      if (error) throw error;
      return (data || []) as SubProduct[];
    },
  });

  // Fetch requirements
  const { data: requirements = [], isLoading } = useQuery<CustomerRequirement[]>({
    queryKey: ["customer_requirements", branchId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("customer_requirements_view")
        .select("*")
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as unknown as CustomerRequirement[];
    },
    enabled: !!branchId,
  });

  // Fetch fulfillments
  const { data: fulfillments = [] } = useQuery<Fulfillment[]>({
    queryKey: ["customer_fulfillments", branchId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("customer_fulfillments_view")
        .select("*")
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as unknown as Fulfillment[];
    },
    enabled: !!branchId,
  });

  // Create requirement mutation
  const createMutation = useMutation({
    mutationFn: async (formData: typeof reqForm) => {
      const { data, error } = await supabase.rpc("create_customer_requirement" as any, {
        p_customer_id: formData.customer_id,
        p_product_id: formData.product_id,
        p_sub_product_id: formData.sub_product_id || null,
        p_required_qty: parseInt(formData.required_qty),
        p_requirement_month: formData.requirement_month,
        p_requirement_year: formData.requirement_year,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      toast.success(
        `Requirement Created - Production required: ${data?.production_required || 0} units`,
      );
      queryClient.invalidateQueries({ queryKey: ["customer_requirements"] });
      setShowCreateDialog(false);
      setReqForm({
        customer_id: "",
        product_id: "",
        sub_product_id: "",
        required_qty: "",
        requirement_month: new Date().getMonth() + 1,
        requirement_year: new Date().getFullYear(),
      });
      refetchNotifications();
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to create requirement");
    },
  });

  // Cancel requirement mutation
  const cancelMutation = useMutation({
    mutationFn: async (requirementId: string) => {
      const { data, error } = await supabase.rpc("cancel_customer_requirement" as any, {
        p_requirement_id: requirementId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Requirement Cancelled");
      queryClient.invalidateQueries({ queryKey: ["customer_requirements"] });
      queryClient.invalidateQueries({ queryKey: ["customer_fulfillments"] });
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  // Create fulfillment mutation
  const fulfillMutation = useMutation({
    mutationFn: async (formData: typeof fulfillForm) => {
      const { data, error } = await supabase.rpc("create_customer_fulfillment" as any, {
        p_requirement_id: selectedRequirement?.id,
        p_fulfilled_qty: parseInt(formData.fulfilled_qty),
        p_batch_number: formData.batch_number || null,
        p_invoice_number: formData.invoice_number || null,
        p_sale_id: formData.sale_id || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Fulfillment Created");
      queryClient.invalidateQueries({ queryKey: ["customer_fulfillments"] });
      setShowFulfillDialog(false);
      setFulfillForm({ fulfilled_qty: "", batch_number: "", invoice_number: "", sale_id: "" });
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  // KPI calculations
  const kpis = useMemo(() => {
    const total = requirements.length;
    const pending = requirements.filter((r) => r.status === "pending").length;
    const partiallyFulfilled = requirements.filter(
      (r) => r.status === "partially_fulfilled",
    ).length;
    const fulfilled = requirements.filter((r) => r.status === "fulfilled").length;
    const cancelled = requirements.filter((r) => r.status === "cancelled").length;
    const overdue = requirements.filter(
      (r) => r.is_overdue && r.status !== "fulfilled" && r.status !== "cancelled",
    ).length;
    const totalRequired = requirements.reduce((s, r) => s + r.required_qty, 0);
    const totalFulfilled = requirements.reduce((s, r) => s + r.fulfilled_qty, 0);
    const totalRemaining = requirements.reduce((s, r) => s + r.remaining_qty, 0);
    const totalProductionRequired = requirements.reduce((s, r) => s + r.production_required, 0);
    return {
      total,
      pending,
      partiallyFulfilled,
      fulfilled,
      cancelled,
      overdue,
      totalRequired,
      totalFulfilled,
      totalRemaining,
      totalProductionRequired,
    };
  }, [requirements]);

  // Filtered requirements
  const filteredRequirements = useMemo(() => {
    return requirements.filter((r) => {
      const matchesSearch =
        !searchQuery ||
        r.customer_name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        r.product_name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        r.product_code?.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus = filterStatus === "all" || r.status === filterStatus;
      const matchesMonth =
        filterMonth === "all" || `${r.requirement_year}-${r.requirement_month}` === filterMonth;
      return matchesSearch && matchesStatus && matchesMonth;
    });
  }, [requirements, searchQuery, filterStatus, filterMonth]);

  const toggleRow = (id: string) => {
    const next = new Set(expandedRows);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedRows(next);
  };

  const filteredSubProducts = useMemo(
    () =>
      reqForm.product_id
        ? subProducts.filter((sp) => sp.product_id === reqForm.product_id)
        : subProducts,
    [subProducts, reqForm.product_id],
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900 flex items-center gap-2">
            <ShoppingCart className="h-8 w-8 text-blue-600" />
            Customer Requirements
          </h1>
          <p className="text-gray-600 mt-1">
            Track customer demand, calculate production needs, manage fulfillment
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            onClick={() => queryClient.invalidateQueries({ queryKey: ["customer_requirements"] })}
            variant="outline"
            size="sm"
          >
            <RefreshCw className="h-4 w-4 mr-2" /> Refresh
          </Button>
          <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
            <DialogTrigger asChild>
              <Button size="sm">
                <Plus className="h-4 w-4 mr-2" /> New Requirement
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>Create Customer Requirement</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 mt-4">
                <div>
                  <Label>Customer *</Label>
                  <Select
                    value={reqForm.customer_id}
                    onValueChange={(v) => setReqForm((f) => ({ ...f, customer_id: v }))}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select customer" />
                    </SelectTrigger>
                    <SelectContent>
                      {customers.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.name}
                          {c.gst_number ? ` (${c.gst_number})` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Product *</Label>
                  <Select
                    value={reqForm.product_id}
                    onValueChange={(v) =>
                      setReqForm((f) => ({ ...f, product_id: v, sub_product_id: "" }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select product" />
                    </SelectTrigger>
                    <SelectContent>
                      {products.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                          {p.code ? ` (${p.code})` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {filteredSubProducts.length > 0 && (
                  <div>
                    <Label>Sub Product (optional)</Label>
                    <Select
                      value={reqForm.sub_product_id}
                      onValueChange={(v) => setReqForm((f) => ({ ...f, sub_product_id: v }))}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select sub-product" />
                      </SelectTrigger>
                      <SelectContent>
                        {filteredSubProducts.map((sp) => (
                          <SelectItem key={sp.id} value={sp.id}>
                            {sp.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <Label>Required Qty *</Label>
                    <Input
                      type="number"
                      min="1"
                      value={reqForm.required_qty}
                      onChange={(e) => setReqForm((f) => ({ ...f, required_qty: e.target.value }))}
                    />
                  </div>
                  <div>
                    <Label>Month *</Label>
                    <Select
                      value={reqForm.requirement_month.toString()}
                      onValueChange={(v) =>
                        setReqForm((f) => ({ ...f, requirement_month: parseInt(v) }))
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MONTH_NAMES.map((m, i) => (
                          <SelectItem key={i + 1} value={(i + 1).toString()}>
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Year *</Label>
                    <Input
                      type="number"
                      min="2020"
                      max="2100"
                      value={reqForm.requirement_year}
                      onChange={(e) =>
                        setReqForm((f) => ({ ...f, requirement_year: parseInt(e.target.value) }))
                      }
                    />
                  </div>
                </div>
                <Button
                  onClick={() => createMutation.mutate(reqForm)}
                  disabled={
                    !reqForm.customer_id ||
                    !reqForm.product_id ||
                    !reqForm.required_qty ||
                    createMutation.isPending
                  }
                  className="w-full"
                >
                  {createMutation.isPending ? "Creating..." : "Create Requirement"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card className="border-l-4 border-l-blue-500">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Total Requirements</p>
                <p className="text-2xl font-bold text-gray-900">{kpis.total}</p>
              </div>
              <ClipboardList className="h-8 w-8 text-blue-500" />
            </div>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-orange-500">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Production Required</p>
                <p className="text-2xl font-bold text-orange-600">{kpis.totalProductionRequired}</p>
              </div>
              <Factory className="h-8 w-8 text-orange-500" />
            </div>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-yellow-500">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Pending</p>
                <p className="text-2xl font-bold text-yellow-600">{kpis.pending}</p>
              </div>
              <Clock className="h-8 w-8 text-yellow-500" />
            </div>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-green-500">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Fulfilled</p>
                <p className="text-2xl font-bold text-green-600">{kpis.fulfilled}</p>
              </div>
              <CheckCircle className="h-8 w-8 text-green-500" />
            </div>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-red-500">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Overdue</p>
                <p className="text-2xl font-bold text-red-600">{kpis.overdue}</p>
              </div>
              <AlertTriangle className="h-8 w-8 text-red-500" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <Input
                placeholder="Search by customer, product, or code..."
                className="pl-10"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger className="w-full md:w-40">
                <Filter className="h-4 w-4 mr-2" />
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="partially_fulfilled">Partially Fulfilled</SelectItem>
                <SelectItem value="fulfilled">Fulfilled</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
            <Select value={filterMonth} onValueChange={setFilterMonth}>
              <SelectTrigger className="w-full md:w-44">
                <SelectValue placeholder="Month" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Months</SelectItem>
                {MONTH_NAMES.map((m, i) => {
                  const val = `${new Date().getFullYear()}-${i + 1}`;
                  return (
                    <SelectItem key={i} value={val}>
                      {m} {new Date().getFullYear()}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
            {(searchQuery || filterStatus !== "all" || filterMonth !== "all") && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearchQuery("");
                  setFilterStatus("all");
                  setFilterMonth("all");
                }}
              >
                <X className="h-4 w-4 mr-1" /> Clear
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Requirements Table */}
      <Card>
        <CardHeader>
          <CardTitle>Requirements ({filteredRequirements.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="text-center py-8 text-gray-500">Loading...</div>
          ) : filteredRequirements.length === 0 ? (
            <div className="text-center py-8 text-gray-400">
              <ShoppingCart className="h-12 w-12 mx-auto mb-4" />
              <p>No requirements found</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200">
                    <th className="text-left py-3 px-2">Customer</th>
                    <th className="text-left py-3 px-2">Product</th>
                    <th className="text-right py-3 px-2">Required</th>
                    <th className="text-right py-3 px-2">Prod. Required</th>
                    <th className="text-right py-3 px-2">Fulfilled</th>
                    <th className="text-right py-3 px-2">Remaining</th>
                    <th className="text-center py-3 px-2">Status</th>
                    <th className="text-center py-3 px-2">Month</th>
                    <th className="text-center py-3 px-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRequirements.map((req) => (
                    <tr
                      key={req.id}
                      className={`border-b border-gray-100 hover:bg-gray-50 ${req.is_overdue ? "bg-red-50" : ""}`}
                    >
                      <td className="py-3 px-2">
                        <div className="flex items-center gap-2">
                          <Building2 className="h-4 w-4 text-gray-400" />
                          <div>
                            <div className="font-medium">{req.customer_name}</div>
                            {(req as any).customer_gst && (
                              <div className="text-xs text-gray-500">
                                GST: {(req as any).customer_gst}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-2">
                        <div>
                          <div className="font-medium">{req.product_name}</div>
                          {req.sub_product_name && (
                            <div className="text-xs text-gray-500">{req.sub_product_name}</div>
                          )}
                          {req.product_code && (
                            <div className="text-xs text-gray-400">Code: {req.product_code}</div>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-2 text-right font-medium">{req.required_qty}</td>
                      <td className="py-3 px-2 text-right">
                        {req.production_required > 0 ? (
                          <span className="text-orange-600 font-medium">
                            {req.production_required}
                          </span>
                        ) : (
                          <span className="text-green-600">0</span>
                        )}
                      </td>
                      <td className="py-3 px-2 text-right">
                        <span
                          className={
                            req.fulfilled_qty > 0 ? "text-green-600 font-medium" : "text-gray-400"
                          }
                        >
                          {req.fulfilled_qty}
                        </span>
                      </td>
                      <td className="py-3 px-2 text-right">
                        <span
                          className={
                            req.remaining_qty > 0 ? "text-red-600 font-medium" : "text-gray-400"
                          }
                        >
                          {req.remaining_qty}
                        </span>
                      </td>
                      <td className="py-3 px-2 text-center">
                        <Badge className={STATUS_COLORS[req.status]}>
                          {req.status === "partially_fulfilled"
                            ? "Partial"
                            : req.status.charAt(0).toUpperCase() + req.status.slice(1)}
                        </Badge>
                        {req.is_overdue &&
                          req.status !== "fulfilled" &&
                          req.status !== "cancelled" && (
                            <div className="mt-1">
                              <Badge variant="destructive" className="text-xs">
                                Overdue
                              </Badge>
                            </div>
                          )}
                      </td>
                      <td className="py-3 px-2 text-center text-gray-600">
                        {MONTH_NAMES[req.requirement_month - 1]} {req.requirement_year}
                      </td>
                      <td className="py-3 px-2 text-center">
                        <div className="flex gap-1 justify-center">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setSelectedRequirement(req);
                              setShowDetailsDialog(true);
                            }}
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          {(req.status === "pending" || req.status === "partially_fulfilled") && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setSelectedRequirement(req);
                                  setShowFulfillDialog(true);
                                }}
                              >
                                <Truck className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => cancelMutation.mutate(req.id)}
                              >
                                <Ban className="h-4 w-4 text-red-500" />
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Details Dialog */}
      <Dialog open={showDetailsDialog} onOpenChange={setShowDetailsDialog}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Requirement Details</DialogTitle>
          </DialogHeader>
          {selectedRequirement && (
            <div className="space-y-4 mt-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="text-sm text-gray-500">Customer</div>
                  <div className="font-medium">{selectedRequirement.customer_name}</div>
                  {(selectedRequirement as any).customer_gst && (
                    <div className="text-xs text-gray-500">
                      GST: {(selectedRequirement as any).customer_gst}
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  <div className="text-sm text-gray-500">Product</div>
                  <div className="font-medium">{selectedRequirement.product_name}</div>
                  {selectedRequirement.sub_product_name && (
                    <div className="text-xs text-gray-500">
                      {selectedRequirement.sub_product_name}
                    </div>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="bg-blue-50 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-blue-600">
                    {selectedRequirement.required_qty}
                  </div>
                  <div className="text-xs text-gray-500">Required</div>
                </div>
                <div className="bg-orange-50 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-orange-600">
                    {selectedRequirement.production_required}
                  </div>
                  <div className="text-xs text-gray-500">Prod. Required</div>
                </div>
                <div className="bg-green-50 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-green-600">
                    {selectedRequirement.fulfilled_qty}
                  </div>
                  <div className="text-xs text-gray-500">Fulfilled</div>
                </div>
                <div className="bg-red-50 rounded-lg p-3 text-center">
                  <div className="text-2xl font-bold text-red-600">
                    {selectedRequirement.remaining_qty}
                  </div>
                  <div className="text-xs text-gray-500">Remaining</div>
                </div>
              </div>
              <div>
                <h4 className="font-medium mb-2">Fulfillment History</h4>
                {fulfillments.filter((f) => f.requirement_id === selectedRequirement.id).length ===
                0 ? (
                  <p className="text-gray-400 text-sm">No fulfillments yet</p>
                ) : (
                  <div className="space-y-2">
                    {fulfillments
                      .filter((f) => f.requirement_id === selectedRequirement.id)
                      .map((f) => (
                        <div
                          key={f.id}
                          className="flex items-center justify-between p-2 bg-gray-50 rounded"
                        >
                          <div>
                            <span className="font-medium">{f.fulfilled_qty} units</span>
                            {f.batch_number && (
                              <span className="text-sm text-gray-500 ml-2">
                                Batch: {f.batch_number}
                              </span>
                            )}
                            {f.invoice_number && (
                              <span className="text-sm text-gray-500 ml-2">
                                Invoice: {f.invoice_number}
                              </span>
                            )}
                          </div>
                          <Badge className={STATUS_COLORS[f.status]}>{f.status}</Badge>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Fulfill Dialog */}
      <Dialog open={showFulfillDialog} onOpenChange={setShowFulfillDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Fulfillment</DialogTitle>
          </DialogHeader>
          {selectedRequirement && (
            <div className="space-y-4 mt-4">
              <div className="bg-blue-50 rounded-lg p-4">
                <div className="text-sm text-gray-500">Fulfilling requirement for</div>
                <div className="font-medium">
                  {selectedRequirement.customer_name} - {selectedRequirement.product_name}
                </div>
                <div className="text-sm text-gray-500 mt-1">
                  Remaining:{" "}
                  <span className="font-medium text-red-600">
                    {selectedRequirement.remaining_qty}
                  </span>{" "}
                  units
                </div>
              </div>
              <div>
                <Label>Fulfilled Qty *</Label>
                <Input
                  type="number"
                  min="1"
                  max={selectedRequirement.remaining_qty}
                  value={fulfillForm.fulfilled_qty}
                  onChange={(e) => setFulfillForm((f) => ({ ...f, fulfilled_qty: e.target.value }))}
                />
              </div>
              <div>
                <Label>Batch Number</Label>
                <Input
                  value={fulfillForm.batch_number}
                  onChange={(e) => setFulfillForm((f) => ({ ...f, batch_number: e.target.value }))}
                />
              </div>
              <div>
                <Label>Invoice Number</Label>
                <Input
                  value={fulfillForm.invoice_number}
                  onChange={(e) =>
                    setFulfillForm((f) => ({ ...f, invoice_number: e.target.value }))
                  }
                />
              </div>
              <Button
                onClick={() => fulfillMutation.mutate(fulfillForm)}
                disabled={!fulfillForm.fulfilled_qty || fulfillMutation.isPending}
                className="w-full"
              >
                {fulfillMutation.isPending ? "Creating..." : "Create Fulfillment"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
