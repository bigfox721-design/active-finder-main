import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SyncResult,
  SyncStatus,
  ReconciliationItem,
  InvoiceRecord,
  OutboundSyncResult,
} from "@/lib/zoho.functions";

async function triggerSync(): Promise<SyncResult> {
  const mod = await import("@/lib/zoho.functions");
  return mod.syncZohoInvoices();
}

async function fetchStatus(): Promise<SyncStatus> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getZohoSyncStatus();
}

async function testConnection(): Promise<{ success: boolean; orgName?: string; error?: string }> {
  const mod = await import("@/lib/zoho.functions");
  return mod.testZohoConnection();
}

async function fetchInvoices(): Promise<InvoiceRecord[]> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getZohoInvoices();
}

async function fetchReconciliation(): Promise<ReconciliationItem[]> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getZohoReconciliation();
}

async function fetchSyncLog(): Promise<Array<Record<string, unknown>>> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getZohoSyncLog();
}

async function voidInvoice(
  invoiceId: string,
): Promise<{ success: boolean; error?: string; itemsRestored?: number }> {
  const mod = await import("@/lib/zoho.functions");
  return mod.handleInvoiceVoid({ data: { invoice_id: invoiceId } });
}

async function syncItems(): Promise<{
  totalItems: number;
  mapped: number;
  updated: number;
  unmapped: number;
}> {
  const mod = await import("@/lib/zoho.functions");
  return mod.syncZohoItems();
}

async function fetchCredentials(): Promise<{
  hasCredentials: boolean;
  orgName: string | null;
  orgId: string | null;
  isActive: boolean;
  clientId: string;
  domain: string;
  redirectUri: string;
}> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getZohoCredentials();
}

async function saveCredentials(data: {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  org_id?: string;
  redirect_uri?: string;
  domain?: string;
}): Promise<{ success: boolean }> {
  const mod = await import("@/lib/zoho.functions");
  return mod.saveZohoCredentials({ data });
}

async function pushToZoho(input: {
  sale_id: string;
  product_name: string;
  quantity: number;
  sale_date: string;
  reference_no: string | null;
  branch_id: string;
  branch_name?: string;
  product_rate?: number;
  sku?: string | null;
  zoho_item_id?: string | null;
}): Promise<OutboundSyncResult> {
  const mod = await import("@/lib/zoho.functions");
  return mod.pushInvoiceToZoho({ data: input });
}

async function retrySync(saleId: string): Promise<OutboundSyncResult> {
  const mod = await import("@/lib/zoho.functions");
  return mod.retryZohoSync({ data: { sale_id: saleId } });
}

async function fetchOutboundInvoices(opts?: {
  branch_id?: string;
  status?: string;
  limit?: number;
}): Promise<Array<Record<string, unknown>>> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getOutboundInvoices({ data: opts ?? {} });
}

export const useZohoSync = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: triggerSync,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-sync-status"] });
      qc.invalidateQueries({ queryKey: ["zoho-invoices"] });
      qc.invalidateQueries({ queryKey: ["zoho-reconciliation"] });
      qc.invalidateQueries({ queryKey: ["zoho-sync-log"] });
    },
  });
};

export const useZohoSyncStatus = () =>
  useQuery({
    queryKey: ["zoho-sync-status"],
    queryFn: fetchStatus,
    refetchInterval: 30_000,
  });

export const useZohoTestConnection = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: testConnection,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-sync-status"] });
      qc.invalidateQueries({ queryKey: ["zoho-credentials"] });
    },
  });
};

export const useZohoInvoices = () =>
  useQuery({
    queryKey: ["zoho-invoices"],
    queryFn: fetchInvoices,
  });

export const useZohoReconciliation = () =>
  useQuery({
    queryKey: ["zoho-reconciliation"],
    queryFn: fetchReconciliation,
  });

export const useZohoSyncLog = () =>
  useQuery({
    queryKey: ["zoho-sync-log"],
    queryFn: fetchSyncLog,
  });

export const useZohoVoidInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (invoiceId: string) => voidInvoice(invoiceId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-invoices"] });
      qc.invalidateQueries({ queryKey: ["zoho-sync-status"] });
      qc.invalidateQueries({ queryKey: ["zoho-reconciliation"] });
    },
  });
};

export const useZohoSyncItems = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: syncItems,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-sync-status"] });
    },
  });
};

export const useZohoCredentials = (enabled = true) =>
  useQuery({
    queryKey: ["zoho-credentials"],
    queryFn: fetchCredentials,
    enabled,
  });

export const useZohoSaveCredentials = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: saveCredentials,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-credentials"] });
      qc.invalidateQueries({ queryKey: ["zoho-sync-status"] });
    },
  });
};

export const useZohoPushInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: pushToZoho,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["outbound-invoices"] });
      qc.invalidateQueries({ queryKey: ["zoho-sync-log"] });
      qc.invalidateQueries({ queryKey: ["zoho-sync-status"] });
    },
  });
};

export const useZohoRetrySync = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: retrySync,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["outbound-invoices"] });
      qc.invalidateQueries({ queryKey: ["zoho-sync-log"] });
      qc.invalidateQueries({ queryKey: ["zoho-sync-status"] });
    },
  });
};

export const useOutboundInvoices = (opts?: { branch_id?: string; status?: string }) => {
  return useQuery({
    queryKey: ["outbound-invoices", opts?.branch_id, opts?.status],
    queryFn: () => fetchOutboundInvoices(opts),
  });
};

// ── Process 27: Webhook Dashboard ──────────────────────────

async function fetchWebhookLogs(opts?: {
  status?: string;
  limit?: number;
}): Promise<Array<Record<string, unknown>>> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getZohoWebhookLogs({ data: opts ?? {} });
}

async function fetchWebhookStats(): Promise<{
  total: number;
  synced: number;
  failed: number;
  needs_attention: number;
  reversed: number;
  pending: number;
  total_products: number;
  total_quantity: number;
}> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getZohoWebhookStats();
}

async function retryWebhook(logId: string): Promise<{ status: string; message?: string }> {
  const mod = await import("@/lib/zoho.functions");
  return mod.retryZohoWebhook({ data: { log_id: logId } });
}

async function reverseInvoice(
  zohoInvoiceId: string,
): Promise<{ status: string; products_reversed?: number; message?: string }> {
  const mod = await import("@/lib/zoho.functions");
  return mod.reverseZohoInvoice({ data: { zoho_invoice_id: zohoInvoiceId } });
}

async function processManualInvoice(input: {
  zoho_invoice_id: string;
  zoho_invoice_number?: string;
  items: Array<{ zoho_item_id: string; quantity: number }>;
  invoice_date?: string;
  customer_name?: string;
  invoice_total?: number;
}): Promise<Record<string, unknown>> {
  const mod = await import("@/lib/zoho.functions");
  return mod.processZohoInvoiceManual({ data: input });
}

async function fetchWebhookEndpoint(): Promise<{
  url: string;
  instructions: string[];
  org_id: string;
}> {
  const mod = await import("@/lib/zoho.functions");
  return mod.getWebhookEndpointUrl();
}

export const useZohoWebhookLogs = (opts?: { status?: string; limit?: number }) =>
  useQuery({
    queryKey: ["zoho-webhook-logs", opts?.status, opts?.limit],
    queryFn: () => fetchWebhookLogs(opts),
    refetchInterval: 15_000,
  });

export const useZohoWebhookStats = () =>
  useQuery({
    queryKey: ["zoho-webhook-stats"],
    queryFn: fetchWebhookStats,
    refetchInterval: 15_000,
  });

export const useZohoRetryWebhook = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: retryWebhook,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-webhook-logs"] });
      qc.invalidateQueries({ queryKey: ["zoho-webhook-stats"] });
    },
  });
};

export const useZohoReverseInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: reverseInvoice,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-webhook-logs"] });
      qc.invalidateQueries({ queryKey: ["zoho-webhook-stats"] });
    },
  });
};

export const useZohoProcessManualInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: processManualInvoice,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["zoho-webhook-logs"] });
      qc.invalidateQueries({ queryKey: ["zoho-webhook-stats"] });
    },
  });
};

export const useZohoWebhookEndpoint = () =>
  useQuery({
    queryKey: ["zoho-webhook-endpoint"],
    queryFn: fetchWebhookEndpoint,
  });
