import { useState } from "react";
import { PageHeading } from "@/components/PageHeading";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  useZohoSync,
  useZohoSyncStatus,
  useZohoTestConnection,
  useZohoInvoices,
  useZohoReconciliation,
  useZohoSyncLog,
  useZohoVoidInvoice,
  useZohoSyncItems,
  useZohoCredentials,
  useZohoSaveCredentials,
  useZohoPushInvoice,
  useZohoRetrySync,
  useOutboundInvoices,
  useZohoWebhookLogs,
  useZohoWebhookStats,
  useZohoRetryWebhook,
  useZohoReverseInvoice,
  useZohoWebhookEndpoint,
} from "@/hooks/useZoho";
import { useRole } from "@/hooks/useRole";
import { toast } from "sonner";
import {
  RefreshCw,
  Plug,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  Package,
  FileText,
  RotateCcw,
  ChevronDown,
  ChevronRight,
  BarChart3,
  History,
  Eye,
  EyeOff,
  Save,
  PackageSearch,
  CloudUpload,
  CloudOff,
  Webhook,
  Undo2,
  ArrowDownCircle,
} from "lucide-react";

type CredentialForm = {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  org_id: string;
  domain: string;
  redirect_uri: string;
};

export default function ZohoIntegration() {
  const { role } = useRole();
  const isManager = role?.role === "manager";

  const syncStatus = useZohoSyncStatus();
  const sync = useZohoSync();
  const testConn = useZohoTestConnection();
  const invoices = useZohoInvoices();
  const reconciliation = useZohoReconciliation();
  const syncLog = useZohoSyncLog();
  const voidInvoice = useZohoVoidInvoice();
  const syncItems = useZohoSyncItems();
  const credentials = useZohoCredentials(isManager);
  const saveCreds = useZohoSaveCredentials();

  const [expandedInvoice, setExpandedInvoice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<
    "invoices" | "outbound" | "reconciliation" | "log" | "webhook"
  >("invoices");
  const [showCredentials, setShowCredentials] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [showRefreshToken, setShowRefreshToken] = useState(false);
  const [form, setForm] = useState<CredentialForm>({
    client_id: "",
    client_secret: "",
    refresh_token: "",
    org_id: "",
    domain: "com",
    redirect_uri: "",
  });

  const status = syncStatus.data;
  const creds = credentials.data;
  const hasCredentials = isManager ? (creds?.hasCredentials ?? false) : true;

  const handleSaveCredentials = async () => {
    if (!form.client_secret.trim() || (!creds?.hasCredentials && (!form.client_id.trim() || !form.refresh_token.trim()))) {
      toast.error("Client ID, Client Secret, and Refresh Token are required");
      return;
    }
    try {
      await saveCreds.mutateAsync({
        client_id: form.client_id.trim(),
        client_secret: form.client_secret.trim(),
        refresh_token: form.refresh_token.trim(),
        org_id: form.org_id.trim() || undefined,
        redirect_uri: form.redirect_uri.trim() || undefined,
        domain: form.domain,
      });
      const result = await testConn.mutateAsync();
      if (!result.success) {
        toast.error(result.error || "Could not connect to Zoho Books.");
        return;
      }
      setShowCredentials(false);
      setForm({ ...form, client_secret: "", refresh_token: "" });
      toast.success(`Connected to Zoho Books: ${result.orgName}`);
    } catch (err) {
      toast.error(`Save failed: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  const handleTestConnection = async () => {
    try {
      const result = await testConn.mutateAsync();
      if (result.success) {
        toast.success(`Connected to Zoho Books: ${result.orgName}`);
      } else {
        toast.error(`Connection failed: ${result.error}`);
      }
    } catch (err) {
      toast.error(
        `Connection test failed: ${err instanceof Error ? err.message : "Unknown error"}`,
      );
    }
  };

  const handleSync = async () => {
    try {
      const result = await sync.mutateAsync();
      if (result.errors.length > 0) {
        toast.warning(`Sync completed with ${result.errors.length} errors`);
      } else {
        toast.success(`Synced ${result.processed} invoices, ${result.stock_updates} stock updates`);
      }
    } catch (err) {
      toast.error(`Sync failed: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  const handleSyncItems = async () => {
    try {
      const result = await syncItems.mutateAsync();
      toast.success(
        `Found ${result.totalItems} Zoho items. ${result.mapped} mapped to website products. ${result.unmapped} unmapped.`,
      );
    } catch (err) {
      toast.error(`Items sync failed: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  const handleVoidInvoice = async (invoiceId: string) => {
    if (!confirm("Void this invoice? Stock will be restored for all line items.")) return;
    try {
      const result = await voidInvoice.mutateAsync(invoiceId);
      if (result.success) {
        toast.success(`Invoice voided. ${result.itemsRestored ?? 0} items stock restored.`);
      } else {
        toast.error(result.error ?? "Failed to void invoice");
      }
    } catch (err) {
      toast.error(`Void failed: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  return (
    <AppShell>
      <div className="mb-6">
        <PageHeading icon={<Plug />}>
          <PageTitle className="flex-wrap gap-y-0">
            Zoho Books <span className="text-gradient">Integration</span>
          </PageTitle>
        </PageHeading>
      </div>

      {/* Connection Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Connection</p>
          <p className="text-lg font-semibold flex items-center gap-2">
            {status?.isActive ? (
              <>
                <CheckCircle2 className="h-5 w-5 text-green-500" /> Connected
              </>
            ) : (
              <>
                <XCircle className="h-5 w-5 text-red-500" /> Not Connected
              </>
            )}
          </p>
          {status?.orgName && (
            <p className="text-xs text-muted-foreground mt-1">Org: {status.orgName}</p>
          )}
        </Card>

        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Last Sync</p>
          <p className="text-lg font-semibold">
            {status?.lastSync ? new Date(status.lastSync).toLocaleString() : "Never"}
          </p>
        </Card>

        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Products Mapped</p>
          <p className="text-lg font-semibold flex items-center gap-2">
            <Package className="h-4 w-4 text-primary" />
            {status?.productsMapped ?? 0}
          </p>
        </Card>

        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Invoices Synced</p>
          <p className="text-lg font-semibold flex items-center gap-2">
            <FileText className="h-4 w-4 text-primary" />
            {status?.total ?? 0}
          </p>
          {(status?.recentErrors ?? 0) > 0 && (
            <p className="text-xs text-red-500 mt-1 flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" />
              {status?.recentErrors} errors
            </p>
          )}
        </Card>
      </div>

      {/* Action Buttons */}
      <div className="flex flex-wrap gap-3 mb-6">
        {!hasCredentials ? (
          isManager && (
            <Button onClick={() => setShowCredentials(true)}>
              <Plug className="h-4 w-4 mr-2" />
              Configure Zoho Credentials
            </Button>
          )
        ) : (
          <>
            {isManager && (
              <>
                <Button onClick={() => {
                  setForm({
                    client_id: "", client_secret: "", refresh_token: "",
                    org_id: creds?.orgId ?? "", domain: creds?.domain ?? "com",
                    redirect_uri: creds?.redirectUri ?? "",
                  });
                  setShowCredentials(!showCredentials);
                }} variant="outline">
                  <Save className="h-4 w-4 mr-2" />
                  Edit Credentials
                </Button>
                <Button
                  onClick={handleTestConnection}
                  disabled={testConn.isPending}
                  variant="outline"
                >
                  {testConn.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  ) : (
                    <Plug className="h-4 w-4 mr-2" />
                  )}
                  Test Connection
                </Button>
              </>
            )}
            <Button onClick={handleSyncItems} disabled={syncItems.isPending} variant="outline">
              {syncItems.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <PackageSearch className="h-4 w-4 mr-2" />
              )}
              Sync Items
            </Button>
            <Button onClick={handleSync} disabled={sync.isPending}>
              {sync.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <RefreshCw className="h-4 w-4 mr-2" />
              )}
              Sync Now
            </Button>
          </>
        )}
      </div>

      {/* Credentials Form */}
      {isManager && showCredentials && (
        <Card className="p-5 mb-6">
          <h3 className="text-sm font-semibold mb-4 flex items-center gap-2">
            <Plug className="h-4 w-4" />
            Zoho Books Credentials
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label className="text-xs">Client ID *</Label>
              <Input
                placeholder={creds?.clientId ? "Saved ••••" + creds.clientId : "e.g. 1000.XXXXXXXXXX"}
                value={form.client_id}
                onChange={(e) => setForm({ ...form, client_id: e.target.value })}
                className="h-9 mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">Client Secret *</Label>
              <div className="relative">
                <Input
                  type={showSecret ? "text" : "password"}
                  placeholder="Enter client secret"
                  value={form.client_secret}
                  onChange={(e) => setForm({ ...form, client_secret: e.target.value })}
                  className="h-9 mt-1 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret(!showSecret)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div>
              <Label className="text-xs">Refresh Token *</Label>
              <div className="relative">
                <Input
                  type={showRefreshToken ? "text" : "password"}
                  placeholder={creds?.hasCredentials ? "Leave blank to keep the saved token" : "Enter refresh token"}
                  value={form.refresh_token}
                  onChange={(e) => setForm({ ...form, refresh_token: e.target.value })}
                  className="h-9 mt-1 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowRefreshToken(!showRefreshToken)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showRefreshToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div>
              <Label className="text-xs">Organization ID</Label>
              <Input
                placeholder="Optional — auto-detected on connect"
                value={form.org_id}
                onChange={(e) => setForm({ ...form, org_id: e.target.value })}
                className="h-9 mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">Zoho Domain</Label>
              <select
                value={form.domain}
                onChange={(e) => setForm({ ...form, domain: e.target.value })}
                className="w-full h-9 mt-1 rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="com">zoho.com (US)</option>
                <option value="in">zoho.in (India)</option>
                <option value="eu">zoho.eu (Europe)</option>
                <option value="com.au">zoho.com.au (Australia)</option>
                <option value="jp">zoho.jp (Japan)</option>
                <option value="ca">zoho.ca (Canada)</option>
                <option value="sa">zoho.sa (Saudi Arabia)</option>
                <option value="com.cn">zoho.com.cn (China)</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Redirect URI (for OAuth)</Label>
              <Input
                placeholder="e.g. https://yourapp.com/zoho-callback"
                value={form.redirect_uri}
                onChange={(e) => setForm({ ...form, redirect_uri: e.target.value })}
                className="h-9 mt-1"
              />
            </div>
          </div>
          <div className="flex gap-3 mt-4">
            <Button onClick={handleSaveCredentials} disabled={saveCreds.isPending || testConn.isPending}>
              {saveCreds.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Save className="h-4 w-4 mr-2" />
              )}
              Save & Connect
            </Button>
            <Button variant="outline" onClick={() => setShowCredentials(false)}>
              Cancel
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground mt-3">
            The server stores your Zoho credentials in MySQL.
          </p>
        </Card>
      )}

      {/* Tab Switcher */}
      <div className="flex gap-2 mb-4">
        <button
          onClick={() => setActiveTab("invoices")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === "invoices"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <FileText className="h-4 w-4" />
          Invoices
        </button>
        <button
          onClick={() => setActiveTab("reconciliation")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === "reconciliation"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <BarChart3 className="h-4 w-4" />
          Reconciliation
        </button>
        <button
          onClick={() => setActiveTab("log")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === "log"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <History className="h-4 w-4" />
          Sync Log
        </button>
        <button
          onClick={() => setActiveTab("outbound")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === "outbound"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <CloudUpload className="h-4 w-4" />
          Outbound
        </button>
        <button
          onClick={() => setActiveTab("webhook")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            activeTab === "webhook"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <Webhook className="h-4 w-4" />
          Webhook
        </button>
      </div>

      {/* Invoices Tab */}
      {activeTab === "invoices" && (
        <Card className="p-5">
          <h3 className="text-sm font-semibold mb-3">Processed Invoices</h3>
          {!invoices.data?.length ? (
            <p className="text-muted-foreground text-sm py-4">
              {hasCredentials
                ? 'No invoices processed yet. Click "Sync Now" to start.'
                : "Configure Zoho credentials first."}
            </p>
          ) : (
            <div className="space-y-2">
              {invoices.data.map((inv) => (
                <div key={inv.id} className="border rounded-lg overflow-hidden">
                  <button
                    onClick={() => setExpandedInvoice(expandedInvoice === inv.id ? null : inv.id)}
                    className="w-full flex items-center justify-between px-4 py-3 hover:bg-secondary/30 transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      {expandedInvoice === inv.id ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span className="font-medium text-sm">
                        {inv.invoice_number || inv.invoice_id}
                      </span>
                      <Badge
                        variant={
                          inv.status === "success"
                            ? "default"
                            : inv.status === "voided"
                              ? "destructive"
                              : "secondary"
                        }
                        className="text-xs"
                      >
                        {inv.status}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-4 text-xs text-muted-foreground">
                      {inv.customer_name && <span>{inv.customer_name}</span>}
                      {inv.total_amount && <span>₹{inv.total_amount.toLocaleString()}</span>}
                      <span>{new Date(inv.processed_at).toLocaleDateString()}</span>
                      {inv.status !== "voided" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs text-destructive"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleVoidInvoice(inv.invoice_id);
                          }}
                        >
                          <RotateCcw className="h-3 w-3 mr-1" />
                          Void
                        </Button>
                      )}
                    </div>
                  </button>
                  {expandedInvoice === inv.id && (
                    <div className="px-4 pb-3 border-t">
                      <table className="w-full text-xs mt-2">
                        <thead>
                          <tr className="text-muted-foreground">
                            <th className="text-left py-1">Item</th>
                            <th className="text-left py-1">SKU</th>
                            <th className="text-right py-1">Qty</th>
                            <th className="text-right py-1">Before</th>
                            <th className="text-right py-1">After</th>
                            <th className="text-center py-1">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {inv.line_items.map((li) => (
                            <tr key={li.id} className="border-t">
                              <td className="py-1.5">{li.item_name}</td>
                              <td className="py-1.5 text-muted-foreground">{li.sku ?? "—"}</td>
                              <td className="py-1.5 text-right">{li.quantity}</td>
                              <td className="py-1.5 text-right">{li.previous_stock ?? "—"}</td>
                              <td className="py-1.5 text-right font-medium">
                                {li.new_stock ?? "—"}
                              </td>
                              <td className="py-1.5 text-center">
                                <Badge
                                  variant={li.status === "processed" ? "default" : "destructive"}
                                  className="text-[10px]"
                                >
                                  {li.status}
                                </Badge>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {inv.error_message && (
                        <p className="text-xs text-destructive mt-2">{inv.error_message}</p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Outbound Invoices Tab */}
      {activeTab === "outbound" && <OutboundInvoicesTab />}

      {/* Webhook Tab */}
      {activeTab === "webhook" && <WebhookTab />}

      {/* Reconciliation Tab */}
      {activeTab === "reconciliation" && (
        <Card className="p-5">
          <h3 className="text-sm font-semibold mb-3">Stock Reconciliation</h3>
          <p className="text-xs text-muted-foreground mb-4">
            Compare website stock vs Zoho stock on hand
          </p>
          {!reconciliation.data?.length ? (
            <p className="text-muted-foreground text-sm py-4">
              {hasCredentials
                ? "No products with Zoho sync enabled. Enable sync on Products page."
                : "Configure Zoho credentials first."}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs font-medium text-muted-foreground">
                    <th className="text-left py-2 px-2">Product</th>
                    <th className="text-left py-2 px-2">SKU</th>
                    <th className="text-left py-2 px-2">Zoho Item ID</th>
                    <th className="text-right py-2 px-2">Website Stock</th>
                    <th className="text-right py-2 px-2">Zoho Stock</th>
                    <th className="text-center py-2 px-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {reconciliation.data.map((item) => (
                    <tr key={item.product_id} className="border-b last:border-0">
                      <td className="py-2 px-2 font-medium">{item.product_name}</td>
                      <td className="py-2 px-2 text-muted-foreground">{item.sku ?? "—"}</td>
                      <td className="py-2 px-2 text-muted-foreground font-mono text-xs">
                        {item.zoho_item_id ?? "—"}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">{item.website_stock}</td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {item.zoho_stock ?? "—"}
                      </td>
                      <td className="py-2 px-2 text-center">
                        {item.zoho_stock === null ? (
                          <Badge variant="secondary" className="text-xs">
                            No Zoho Data
                          </Badge>
                        ) : item.mismatch ? (
                          <Badge variant="destructive" className="text-xs">
                            Mismatch ({item.website_stock > (item.zoho_stock ?? 0) ? "+" : ""}
                            {item.website_stock - (item.zoho_stock ?? 0)})
                          </Badge>
                        ) : (
                          <Badge variant="default" className="text-xs">
                            Matched
                          </Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Sync Log Tab */}
      {activeTab === "log" && (
        <Card className="p-5">
          <h3 className="text-sm font-semibold mb-3">Sync History</h3>
          {!syncLog.data?.length ? (
            <p className="text-muted-foreground text-sm py-4">No sync operations logged yet.</p>
          ) : (
            <div className="space-y-2">
              {syncLog.data.map((log: any) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between px-4 py-3 border rounded-lg"
                >
                  <div className="flex items-center gap-3">
                    {log.status === "success" ? (
                      <CheckCircle2 className="h-4 w-4 text-green-500" />
                    ) : log.status === "error" ? (
                      <XCircle className="h-4 w-4 text-red-500" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-yellow-500" />
                    )}
                    <div>
                      <p className="text-sm font-medium capitalize">
                        {log.sync_type?.replace("_", " ")}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {log.invoices_processed} invoices, {log.stock_updates} stock updates
                        {log.duration_ms && ` • ${(log.duration_ms / 1000).toFixed(1)}s`}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-muted-foreground">
                      {new Date(log.started_at).toLocaleString()}
                    </p>
                    {log.errors?.length > 0 && (
                      <p className="text-xs text-destructive">{log.errors.length} errors</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </AppShell>
  );
}

function WebhookTab() {
  const stats = useZohoWebhookStats();
  const logs = useZohoWebhookLogs();
  const endpoint = useZohoWebhookEndpoint();
  const retryWebhook = useZohoRetryWebhook();
  const reverseInvoice = useZohoReverseInvoice();
  const [expandedLog, setExpandedLog] = useState<string | null>(null);

  const statusColor = (s: string) => {
    if (s === "synced") return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
    if (s === "failed") return "bg-red-500/15 text-red-400 border-red-500/30";
    if (s === "needs_attention") return "bg-amber-500/15 text-amber-400 border-amber-500/30";
    if (s === "reversed") return "bg-purple-500/15 text-purple-400 border-purple-500/30";
    return "bg-sky-500/15 text-sky-400 border-sky-500/30";
  };

  return (
    <div className="space-y-4">
      {/* Endpoint Config */}
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-3">
          <Webhook className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold">Webhook Endpoint Configuration</h3>
        </div>
        {endpoint.data && (
          <div className="space-y-3">
            <div className="bg-secondary/50 p-3 rounded-lg">
              <p className="text-[10px] text-muted-foreground mb-1">Webhook URL</p>
              <code className="text-xs font-mono text-primary break-all">{endpoint.data.url}</code>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-semibold">Setup Instructions:</p>
              {endpoint.data.instructions.map((inst: string, i: number) => (
                <div key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
                  <span className="font-bold text-primary mt-0.5">{i + 1}.</span>
                  <span>{inst.replace(/^\d+\.\s*/, "")}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Card className="p-3 text-center">
          <p className="text-2xl font-bold">{stats.data?.total ?? 0}</p>
          <p className="text-[10px] text-muted-foreground">Total Webhooks</p>
        </Card>
        <Card className="p-3 text-center border-emerald-500/30">
          <p className="text-2xl font-bold text-emerald-400">{stats.data?.synced ?? 0}</p>
          <p className="text-[10px] text-muted-foreground">Synced</p>
        </Card>
        <Card className="p-3 text-center border-amber-500/30">
          <p className="text-2xl font-bold text-amber-400">{stats.data?.needs_attention ?? 0}</p>
          <p className="text-[10px] text-muted-foreground">Needs Attention</p>
        </Card>
        <Card className="p-3 text-center border-red-500/30">
          <p className="text-2xl font-bold text-red-400">{stats.data?.failed ?? 0}</p>
          <p className="text-[10px] text-muted-foreground">Failed</p>
        </Card>
        <Card className="p-3 text-center border-purple-500/30">
          <p className="text-2xl font-bold text-purple-400">{stats.data?.reversed ?? 0}</p>
          <p className="text-[10px] text-muted-foreground">Reversed</p>
        </Card>
        <Card className="p-3 text-center">
          <p className="text-2xl font-bold text-sky-400">{stats.data?.total_products ?? 0}</p>
          <p className="text-[10px] text-muted-foreground">Products Deducted</p>
        </Card>
      </div>

      {/* Webhook Log */}
      <Card className="p-5">
        <h3 className="text-sm font-semibold mb-3">Webhook Event Log</h3>
        {!logs.data?.length ? (
          <p className="text-muted-foreground text-sm py-4">
            No webhook events received yet. Configure the webhook in Zoho Books to start receiving
            invoice events.
          </p>
        ) : (
          <div className="space-y-2">
            {logs.data.map((log: any) => (
              <div key={log.id} className="border rounded-lg overflow-hidden">
                <button
                  onClick={() => setExpandedLog(expandedLog === log.id ? null : log.id)}
                  className="w-full flex items-center justify-between p-3 hover:bg-secondary/50 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    {expandedLog === log.id ? (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    )}
                    <div>
                      <p className="text-xs font-medium">
                        {log.zoho_invoice_number || log.zoho_invoice_id}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {log.customer_name || "Unknown"} — {log.products_processed ?? 0} products
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge className={`text-[10px] ${statusColor(log.status)}`}>
                      {log.status.replace(/_/g, " ").toUpperCase()}
                    </Badge>
                    <span className="text-[10px] text-muted-foreground">
                      {new Date(log.created_at).toLocaleDateString()}
                    </span>
                  </div>
                </button>

                {expandedLog === log.id && (
                  <div className="border-t p-3 space-y-3 bg-secondary/30">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                      <div>
                        <span className="text-muted-foreground">Invoice ID: </span>
                        <span className="font-mono">{log.zoho_invoice_id}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Invoice Total: </span>
                        <span>₹{log.invoice_total ?? 0}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Products: </span>
                        <span>{log.products_processed ?? 0}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Retries: </span>
                        <span>{log.retry_count ?? 0}</span>
                      </div>
                    </div>
                    {log.error_message && (
                      <div className="bg-red-500/10 border border-red-500/30 p-2 rounded text-xs text-red-400">
                        {typeof log.error_message === "string"
                          ? log.error_message
                          : JSON.stringify(log.error_message)}
                      </div>
                    )}
                    <div className="flex gap-2">
                      {(log.status === "failed" || log.status === "needs_attention") && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              await retryWebhook.mutateAsync(log.id);
                              toast.success("Webhook processed");
                            } catch (e: any) {
                              toast.error(e?.message || "Retry failed");
                            }
                          }}
                          disabled={retryWebhook.isPending}
                        >
                          <RefreshCw className="h-3 w-3 mr-1" />
                          Retry
                        </Button>
                      )}
                      {log.status === "synced" && (
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={async () => {
                            if (
                              !confirm(
                                `Reverse invoice ${log.zoho_invoice_id}? This will restore stock.`,
                              )
                            )
                              return;
                            try {
                              const result = await reverseInvoice.mutateAsync(log.zoho_invoice_id);
                              toast.success(`Reversed ${result.products_reversed ?? 0} products`);
                            } catch (e: any) {
                              toast.error(e?.message || "Reversal failed");
                            }
                          }}
                          disabled={reverseInvoice.isPending}
                        >
                          <Undo2 className="h-3 w-3 mr-1" />
                          Reverse
                        </Button>
                      )}
                    </div>
                    {log.raw_payload?.items && (
                      <div>
                        <p className="text-[10px] text-muted-foreground mb-1">Line Items:</p>
                        <div className="space-y-1">
                          {(Array.isArray(log.raw_payload.items) ? log.raw_payload.items : []).map(
                            (item: any, i: number) => (
                              <div
                                key={i}
                                className="flex items-center justify-between text-xs bg-secondary/50 p-2 rounded"
                              >
                                <span className="font-mono">{item.zoho_item_id}</span>
                                <span>Qty: {item.quantity}</span>
                                {item.name && (
                                  <span className="text-muted-foreground">{item.name}</span>
                                )}
                              </div>
                            ),
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function OutboundInvoicesTab() {
  const outboundInvoices = useOutboundInvoices();
  const zohoPush = useZohoPushInvoice();
  const zohoRetry = useZohoRetrySync();

  const handlePush = async (inv: any) => {
    try {
      const result = await zohoPush.mutateAsync({
        sale_id: inv.id,
        product_name: inv.product_name,
        quantity: inv.quantity,
        sale_date: inv.sale_date,
        reference_no: inv.reference_no,
        branch_id: inv.branch_id,
        sku: inv.sku,
        zoho_item_id: inv.zoho_item_id,
      });
      if (result.success) {
        toast.success(`Synced — Invoice #${result.zoho_invoice_number ?? result.zoho_invoice_id}`);
      } else {
        toast.error(result.error ?? "Sync failed");
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Sync failed");
    }
  };

  const handleRetry = async (saleId: string) => {
    try {
      const result = await zohoRetry.mutateAsync(saleId);
      if (result.success) {
        toast.success(
          `Retry succeeded — Invoice #${result.zoho_invoice_number ?? result.zoho_invoice_id}`,
        );
      } else {
        toast.error(result.error ?? "Retry failed");
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Retry failed");
    }
  };

  const syncStatusBadge = (status: string) => {
    if (status === "synced") {
      return (
        <span className="text-xs px-2 py-0.5 rounded-full bg-green-500/10 text-green-600 font-medium inline-flex items-center gap-1">
          <CloudUpload className="h-3 w-3" />
          Synced
        </span>
      );
    }
    if (status === "failed") {
      return (
        <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/10 text-red-500 font-medium inline-flex items-center gap-1">
          <CloudOff className="h-3 w-3" />
          Failed
        </span>
      );
    }
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-secondary text-muted-foreground">
        Pending
      </span>
    );
  };

  if (outboundInvoices.isLoading) {
    return (
      <Card className="p-5">
        <div className="flex justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      </Card>
    );
  }

  const invoices = outboundInvoices.data ?? [];
  const syncedCount = invoices.filter((i: any) => i.zoho_sync_status === "synced").length;
  const failedCount = invoices.filter((i: any) => i.zoho_sync_status === "failed").length;
  const pendingCount = invoices.filter((i: any) => i.zoho_sync_status === "pending").length;

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-sm font-semibold">Outbound Invoices — Push to Zoho Books</h3>
          <p className="text-xs text-muted-foreground mt-1">
            Confirmed invoices from the Sales page. Push to create invoices in Zoho Books.
          </p>
        </div>
        <div className="flex gap-2 text-xs">
          {syncedCount > 0 && (
            <span className="px-2 py-1 rounded bg-green-500/10 text-green-600">
              {syncedCount} synced
            </span>
          )}
          {pendingCount > 0 && (
            <span className="px-2 py-1 rounded bg-secondary text-muted-foreground">
              {pendingCount} pending
            </span>
          )}
          {failedCount > 0 && (
            <span className="px-2 py-1 rounded bg-red-500/10 text-red-500">
              {failedCount} failed
            </span>
          )}
        </div>
      </div>

      {invoices.length === 0 ? (
        <p className="text-muted-foreground text-sm py-4">
          No confirmed invoices yet. Create and confirm invoices in the Sales page first.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="text-left py-2 px-3">Date</th>
                <th className="text-left py-2 px-3">Product</th>
                <th className="text-right py-2 px-3">Qty</th>
                <th className="text-left py-2 px-3">Reference</th>
                <th className="text-center py-2 px-3">Zoho Status</th>
                <th className="text-right py-2 px-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv: any) => (
                <tr key={inv.id} className="border-b last:border-0 hover:bg-secondary/30">
                  <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                    {new Date(inv.sale_date).toLocaleDateString()}
                  </td>
                  <td className="py-2.5 px-3 font-medium">
                    {inv.product_name}
                    {inv.sku && (
                      <span className="text-xs text-muted-foreground ml-1">({inv.sku})</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums">{inv.quantity}</td>
                  <td className="py-2.5 px-3 text-muted-foreground">{inv.reference_no ?? "—"}</td>
                  <td className="py-2.5 px-3 text-center">
                    {syncStatusBadge(inv.zoho_sync_status)}
                    {inv.zoho_sync_error && (
                      <p
                        className="text-xs text-destructive mt-1 max-w-[200px] truncate"
                        title={inv.zoho_sync_error}
                      >
                        {inv.zoho_sync_error}
                      </p>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    {inv.zoho_sync_status === "pending" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1"
                        disabled={zohoPush.isPending}
                        onClick={() => handlePush(inv)}
                      >
                        {zohoPush.isPending ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <CloudUpload className="h-3 w-3" />
                        )}
                        Push
                      </Button>
                    )}
                    {inv.zoho_sync_status === "failed" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1 text-amber-600 border-amber-200 hover:bg-amber-50"
                        disabled={zohoRetry.isPending}
                        onClick={() => handleRetry(inv.id)}
                      >
                        {zohoRetry.isPending ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        Retry
                      </Button>
                    )}
                    {inv.zoho_sync_status === "synced" && (
                      <span className="text-xs text-muted-foreground">
                        {inv.zoho_invoice_id ? `#${inv.zoho_invoice_id.slice(-8)}` : "—"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
