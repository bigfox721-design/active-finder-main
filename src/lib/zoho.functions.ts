import { createServerFn } from "@tanstack/react-start";

import type { Database, Json } from "@/integrations/supabase/types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireRole } from "@/integrations/supabase/role-middleware";
import { readZohoToken, zohoDomains } from "./zoho-oauth";

// ── Zoho API Types ──────────────────────────────────────────
interface ZohoLineItem {
  name: string;
  quantity: number;
  rate: number;
  item_id?: string;
  sku?: string;
  description?: string;
  stock_on_hand?: number;
}

interface ZohoInvoice {
  invoice_id: string;
  invoice_number: string;
  status: string;
  date: string;
  due_date?: string;
  total?: number;
  customer_name?: string;
  line_items?: ZohoLineItem[];
}

interface ZohoPageContext {
  page: number;
  per_page: number;
  has_more_page: boolean;
}

interface ZohoInvoiceListResponse {
  code: number;
  message: string;
  invoices: ZohoInvoice[];
  page_context: ZohoPageContext;
}

interface ZohoInvoiceDetailResponse {
  code: number;
  invoice: ZohoInvoice;
}

interface ZohoOrgResponse {
  code: number;
  organizations: Array<{ organization_id: string; name?: string; organization_name?: string }>;
}

interface ZohoItem {
  item_id: string;
  name: string;
  sku?: string;
  rate?: number;
  stock_on_hand?: number;
  item_type?: string;
}

interface ZohoItemListResponse {
  code: number;
  items: ZohoItem[];
  page_context: ZohoPageContext;
}

// ── Exported Types ──────────────────────────────────────────
export interface SyncResult {
  processed: number;
  skipped: number;
  errors: string[];
  stock_updates: number;
  details: Array<{
    invoice_id: string;
    invoice_number: string;
    status: string;
    items_processed: number;
    items_skipped: number;
  }>;
  message?: string;
}

export interface SyncStatus {
  total: number;
  lastSync: string | null;
  recentErrors: number;
  orgName: string | null;
  productsMapped: number;
  isActive: boolean;
}

export interface ReconciliationItem {
  product_id: string;
  product_name: string;
  sku: string | null;
  zoho_item_id: string | null;
  website_stock: number;
  zoho_stock: number | null;
  mismatch: boolean;
}

export interface InvoiceRecord {
  id: string;
  invoice_id: string;
  invoice_number: string | null;
  status: string;
  invoice_date: string | null;
  total_amount: number | null;
  customer_name: string | null;
  error_message: string | null;
  processed_at: string;
  line_items: Array<{
    id: string;
    item_name: string;
    sku: string | null;
    quantity: number;
    previous_stock: number | null;
    new_stock: number | null;
    status: string;
    error_message: string | null;
  }>;
}

export interface ZohoConfig {
  id: string;
  client_id: string | null;
  client_secret: string | null;
  refresh_token: string | null;
  org_name: string | null;
  organization_id: string | null;
  is_active: boolean;
  zoho_domain: string;
}

// ── Helpers ─────────────────────────────────────────────────
import type { SupabaseClient } from "@supabase/supabase-js";

async function assertNotMaintenance(supabase: any) {
  const { data, error } = await (supabase as any).rpc("is_maintenance_mode");
  if (error) throw new Error(error.message);
  if (data === true) throw new Error("Maintenance in progress; business mutations are temporarily disabled");
}

function getZohoBaseUrl(domain: string = "com"): string {
  return `https://www.zohoapis.${domain}`;
}

function getZohoAccountsUrl(domain: string = "com"): string {
  return `https://accounts.zoho.${domain}`;
}

// ── Load credentials from DB with env var fallback ──────────
async function loadCredentials(supabase: SupabaseClient<Database>) {
  const { data: config, error } = await supabase.from("zoho_config").select("*").limit(1).maybeSingle();
  if (error) throw new Error("Could not load the saved Zoho configuration.");

  const clientId = config?.client_id || process.env.ZOHO_CLIENT_ID;
  const clientSecret = config?.client_secret || process.env.ZOHO_CLIENT_SECRET;
  const refreshToken = config?.refresh_token || process.env.ZOHO_REFRESH_TOKEN;
  const orgId = config?.organization_id || process.env.ZOHO_ORG_ID;
  const domain = config?.zoho_domain || "com";

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "Zoho credentials not configured. Please save your Zoho Client ID, Client Secret, and Refresh Token in the integration settings.",
    );
  }

  if (!zohoDomains.includes(domain)) throw new Error("Invalid Zoho domain");
  return { clientId, clientSecret, refreshToken, orgId, domain, config };
}

// ── OAuth Token ─────────────────────────────────────────────
async function getZohoAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
  domain: string = "com",
): Promise<string> {
  const params = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
  });

  const res = await fetch(`${getZohoAccountsUrl(domain)}/oauth/v2/token`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  const data = await readZohoToken(res, domain);
  return data.access_token;
}

// ── Zoho API Fetch ──────────────────────────────────────────
async function zohoFetch<T>(
  accessToken: string,
  path: string,
  query?: Record<string, string>,
  domain: string = "com",
): Promise<T> {
  const url = new URL(`${getZohoBaseUrl(domain)}/books/v3${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  }

  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Zoho-oauthtoken ${accessToken}`,
      "Content-Type": "application/json",
    },
  });

  if (!res.ok) {
    throw new Error(`Zoho Books request failed (HTTP ${res.status}). Check organization access and token permissions.`);
  }

  return (await res.json()) as T;
}

// ── Zoho API Fetchers ───────────────────────────────────────
async function fetchAllPaidInvoices(accessToken: string, domain: string, orgId: string): Promise<ZohoInvoice[]> {
  const all: ZohoInvoice[] = [];
  let page = 1;
  let hasMore = true;

  while (hasMore) {
    const data = await zohoFetch<ZohoInvoiceListResponse>(
      accessToken,
      "/invoices",
      { organization_id: orgId, status: "paid", page: String(page), per_page: "200" },
      domain,
    );
    if (data.invoices) all.push(...data.invoices);
    hasMore = data.page_context?.has_more_page ?? false;
    page++;
  }

  return all;
}

async function fetchInvoiceDetails(
  accessToken: string,
  invoiceId: string,
  domain: string,
  orgId: string,
): Promise<ZohoInvoice> {
  const data = await zohoFetch<ZohoInvoiceDetailResponse>(
    accessToken,
    `/invoices/${invoiceId}`,
    { organization_id: orgId },
    domain,
  );
  return data.invoice;
}

async function fetchOrganizationInfo(
  accessToken: string,
  domain: string,
  orgId?: string | null,
): Promise<{ id: string; name: string }> {
  const data = await zohoFetch<ZohoOrgResponse>(accessToken, "/organizations", undefined, domain);
  const org = orgId ? data.organizations?.find(o => o.organization_id === orgId)
    : data.organizations?.length === 1 ? data.organizations[0] : undefined;
  if (!org?.organization_id) throw new Error("Enter the correct Zoho Books Organization ID in Edit Credentials.");
  return { id: org.organization_id, name: org.name ?? org.organization_name ?? org.organization_id };
}

async function fetchAllItems(accessToken: string, domain: string, orgId: string): Promise<ZohoItem[]> {
  const all: ZohoItem[] = [];
  let page = 1;
  let hasMore = true;

  while (hasMore) {
    const data = await zohoFetch<ZohoItemListResponse>(
      accessToken,
      "/items",
      { organization_id: orgId, page: String(page), per_page: "200" },
      domain,
    );
    if (data.items) all.push(...data.items);
    hasMore = data.page_context?.has_more_page ?? false;
    page++;
  }

  return all;
}

async function fetchItemStockOnHand(
  accessToken: string,
  itemId: string,
  domain: string,
  orgId: string,
): Promise<number | null> {
  try {
    const data = await zohoFetch<{ code: number; item: ZohoItem }>(
      accessToken,
      `/items/${itemId}`,
      { organization_id: orgId },
      domain,
    );
    return data.item?.stock_on_hand ?? null;
  } catch {
    return null;
  }
}

// ── Product Matching ────────────────────────────────────────

// ── Save/Load Credentials ───────────────────────────────────
export const saveZohoCredentials = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (data: {
      client_id: string;
      client_secret: string;
      refresh_token: string;
      org_id?: string;
      redirect_uri?: string;
      domain?: string;
    }) => data,
  )
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;
    const { data: existing, error } = await supabase.from("zoho_config")
      .select("id,client_id,zoho_domain,refresh_token").limit(1).maybeSingle();
    if (error) throw new Error("Could not read Zoho configuration.");
    const domain = data.domain || existing?.zoho_domain || "com";
    if (!zohoDomains.includes(domain)) throw new Error("Invalid Zoho domain");
    const clientId = data.client_id.trim() || existing?.client_id;
    const sameClient = existing?.client_id === clientId && existing?.zoho_domain === domain;
    const refreshToken = data.refresh_token.trim() || (sameClient ? existing?.refresh_token : null);
    if (!clientId || !data.client_secret.trim() || !refreshToken) {
      throw new Error("Enter the Client ID, Client Secret and refresh token for this Zoho region.");
    }
    const updateData = {
      client_id: clientId,
      client_secret: data.client_secret.trim(),
      refresh_token: refreshToken,
      organization_id: data.org_id || null,
      redirect_uri: data.redirect_uri || null,
      zoho_domain: domain,
      is_active: false,
      access_token: null,
      access_token_expires_at: null,
      updated_at: new Date().toISOString(),
    };

    const saved = existing?.id
      ? await supabase.from("zoho_config").update(updateData).eq("id", existing.id)
      : await supabase.from("zoho_config").insert(updateData);
    if (saved.error) throw new Error("Could not save Zoho credentials.");

    return { success: true };
  });

export const getZohoCredentials = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;
    const { data: config } = await supabase
      .from("zoho_config")
      .select(
        "id, client_id, client_secret, refresh_token, organization_id, org_name, is_active, zoho_domain, redirect_uri",
      )
      .limit(1)
      .single();

    return {
      hasCredentials: !!(config?.client_id && config?.client_secret && config?.refresh_token),
      orgName: config?.org_name ?? null,
      orgId: config?.organization_id ?? null,
      isActive: config?.is_active ?? false,
      clientId: config?.client_id?.slice(-4) ?? "",
      domain: config?.zoho_domain ?? "com",
      redirectUri: config?.redirect_uri ?? "",
    };
  });

// ── OAuth Connect URL ───────────────────────────────────────
export const getZohoAuthUrl = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((data: { redirect_uri: string }) => data)
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager"]);

    const supabase = context.serverDb;
    const creds = await loadCredentials(supabase);

    const scopes = ["ZohoBooks.fullaccess.all", "ZohoInventory.fullaccess.all"].join(" ");

    const authUrl =
      `${getZohoAccountsUrl(creds.domain)}/oauth/v2/auth?` +
      `scope=${encodeURIComponent(scopes)}` +
      `&client_id=${encodeURIComponent(creds.clientId)}` +
      `&response_type=code` +
      `&redirect_uri=${encodeURIComponent(data.redirect_uri)}` +
      `&access_type=offline`;

    return { url: authUrl };
  });

// ── OAuth Callback (exchange code for tokens) ───────────────
export const handleZohoCallback = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: { code: string; redirect_uri: string }) => data)
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager"]);

    const supabase = context.serverDb;
    const creds = await loadCredentials(supabase);

    const params = new URLSearchParams({
      code: data.code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: data.redirect_uri,
      grant_type: "authorization_code",
    });

    const res = await fetch(`${getZohoAccountsUrl(creds.domain)}/oauth/v2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });

    const tokenData = await readZohoToken(res, creds.domain);

    // Save the refresh token if provided
    if (tokenData.refresh_token) {
      const { data: existing } = await supabase.from("zoho_config").select("id").limit(1).single();

      if (existing?.id) {
        await supabase
          .from("zoho_config")
          .update({
            refresh_token: tokenData.refresh_token,
            access_token: tokenData.access_token,
            access_token_expires_at: new Date(
              Date.now() + tokenData.expires_in * 1000,
            ).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id);
      }
    }

    // Fetch org info
    const org = await fetchOrganizationInfo(tokenData.access_token, creds.domain, creds.orgId);

    const { data: existingConfig } = await supabase
      .from("zoho_config")
      .select("id")
      .limit(1)
      .single();

    if (existingConfig?.id) {
      await supabase
        .from("zoho_config")
        .update({
          org_name: org.name,
          organization_id: org.id,
          is_active: true,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingConfig.id);
    }

    return {
      success: true,
      orgName: org.name,
      orgId: org.id,
    };
  });

// ── Test Connection ─────────────────────────────────────────
export const testZohoConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager"]);

    const supabase = context.serverDb;

    try {
      const creds = await loadCredentials(supabase);
      const accessToken = await getZohoAccessToken(
        creds.clientId,
        creds.clientSecret,
        creds.refreshToken,
        creds.domain,
      );
      const org = await fetchOrganizationInfo(accessToken, creds.domain, creds.orgId);

      const connection = {
        org_name: org.name,
        organization_id: org.id,
        is_active: true,
        updated_at: new Date().toISOString(),
      };
      const { error } = creds.config?.id
        ? await supabase.from("zoho_config").update(connection).eq("id", creds.config.id)
        : await supabase.from("zoho_config").insert(connection);
      if (error) throw new Error("Could not save the Zoho Books connection.");

      return { success: true, orgName: org.name, orgId: org.id };
    } catch (err) {
      // Mark as inactive on failure
      const { data: existing } = await supabase.from("zoho_config").select("id").limit(1).single();
      if (existing?.id) {
        await supabase
          .from("zoho_config")
          .update({
            is_active: false,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id);
      }
      return { success: false, error: err instanceof Error ? err.message : "Unknown error" };
    }
  });

// ── Sync Status ─────────────────────────────────────────────
export const getZohoSyncStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;

    const { count } = await supabase
      .from("processed_invoices")
      .select("*", { count: "exact", head: true });

    const { data: lastRow } = await supabase
      .from("processed_invoices")
      .select("processed_at")
      .order("processed_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const { count: errorCount } = await supabase
      .from("processed_invoices")
      .select("*", { count: "exact", head: true })
      .neq("status", "success");

    const { count: mappedCount } = await supabase
      .from("products")
      .select("*", { count: "exact", head: true })
      .eq("zoho_sync_enabled", true);

    const { data: config } = await supabase
      .from("zoho_config")
      .select("org_name, is_active")
      .limit(1)
      .single();

    return {
      total: count ?? 0,
      lastSync: lastRow?.processed_at ?? null,
      recentErrors: errorCount ?? 0,
      orgName: config?.org_name ?? null,
      productsMapped: mappedCount ?? 0,
      isActive: config?.is_active ?? false,
    } as SyncStatus;
  });

// ── Sync Zoho Items ─────────────────────────────────────────
export const syncZohoItems = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;
    const creds = await loadCredentials(supabase);
    const accessToken = await getZohoAccessToken(
      creds.clientId,
      creds.clientSecret,
      creds.refreshToken,
      creds.domain,
    );

    if (!creds.orgId) throw new Error("Run Test Connection to identify your Zoho Books organization.");
    const items = await fetchAllItems(accessToken, creds.domain, creds.orgId);

    // Get website products
    const { data: products } = await supabase
      .from("products")
      .select("id, name, sku, zoho_item_id")
      .eq("active", true);

    let mapped = 0;
    let updated = 0;

    for (const item of items) {
      if (!item.sku && !item.item_id) continue;

      // Find matching product by SKU or zoho_item_id
      const match = (products ?? []).find(
        (p) =>
          (item.sku && p.sku && p.sku.toLowerCase() === item.sku.toLowerCase()) ||
          (item.item_id && p.zoho_item_id === item.item_id),
      );

      if (match) {
        mapped++;
        // Update product with Zoho info if not already set
        const updates: { zoho_last_synced_at: string; zoho_item_id?: string; sku?: string } = {
          zoho_last_synced_at: new Date().toISOString(),
        };
        if (!match.zoho_item_id && item.item_id) updates.zoho_item_id = item.item_id;
        if (!match.sku && item.sku) updates.sku = item.sku;

        if (!match.zoho_item_id || !match.sku) {
          await supabase.from("products").update(updates).eq("id", match.id);
          updated++;
        }

        // Update stock on hand
        await supabase
          .from("products")
          .update({ zoho_stock_on_hand: item.stock_on_hand ?? null })
          .eq("id", match.id);
      }
    }

    return {
      totalItems: items.length,
      mapped,
      updated,
      unmapped: items.length - mapped,
    };
  });

// ── Sync Invoices ───────────────────────────────────────────
export const syncZohoInvoices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // Database-verified authorization before any service-role work:
    // role is read from public.users via the user-scoped client.
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);
    await assertNotMaintenance(context.supabase);

    const startTime = Date.now();
    const result: SyncResult = {
      processed: 0,
      skipped: 0,
      errors: [],
      stock_updates: 0,
      details: [],
    };

    const supabase = context.serverDb;
    const creds = await loadCredentials(supabase);
    const accessToken = await getZohoAccessToken(
      creds.clientId,
      creds.clientSecret,
      creds.refreshToken,
      creds.domain,
    );

    // Fetch all paid invoices
    let invoices: ZohoInvoice[];
    try {
      if (!creds.orgId) throw new Error("Run Test Connection to identify your Zoho Books organization.");
      invoices = await fetchAllPaidInvoices(accessToken, creds.domain, creds.orgId);
    } catch (err) {
      throw new Error(`Zoho API failure: ${err instanceof Error ? err.message : "Unknown error"}`);
    }

    if (!invoices.length) {
      await logSync(supabase, {
        sync_type: "invoice_sync",
        status: "success",
        details: { message: "No paid invoices found" },
      });
      return { ...result, message: "No paid invoices found" };
    }


    // Process each invoice
    for (const invoice of invoices) {
      const detailResult = {
        invoice_id: invoice.invoice_id,
        invoice_number: invoice.invoice_number,
        status: "success",
        items_processed: 0,
        items_skipped: 0,
      };

      let full: ZohoInvoice;
      try {
        full = await fetchInvoiceDetails(accessToken, invoice.invoice_id, creds.domain, creds.orgId);
      } catch (err) {
        result.errors.push(
          `Invoice ${invoice.invoice_number}: ${err instanceof Error ? err.message : "Unknown"}`,
        );
        detailResult.status = "error";
        result.details.push(detailResult);
        continue;
      }

      const { data: outcome, error } = await supabase.rpc("sync_zoho_stock_invoice", {
        invoice_id: invoice.invoice_id,
        invoice_number: invoice.invoice_number,
        invoice_date: full.date || null,
        customer_name: full.customer_name ?? null,
        total: full.total ?? null,
        items: full.line_items ?? [],
      });
      if (error || !outcome) {
        detailResult.status = "error";
        result.errors.push(`Invoice ${invoice.invoice_number}: ${error?.message || "Stock update failed"}`);
      } else if (outcome.unchanged || !outcome.processed) {
        detailResult.status = "skipped";
        result.skipped++;
      } else {
        detailResult.items_processed = outcome.processed;
        result.stock_updates += outcome.processed;
        result.processed++;
      }
      result.details.push(detailResult);
    }

    // Log sync
    await logSync(supabase, {
      sync_type: "invoice_sync",
      status: result.errors.length > 0 ? "partial" : "success",
      invoices_processed: result.processed,
      stock_updates: result.stock_updates,
      errors: result.errors,
      duration_ms: Date.now() - startTime,
    });

    // Update config
    const { data: configRow } = await supabase.from("zoho_config").select("id").limit(1).single();
    if (configRow?.id) {
      await supabase
        .from("zoho_config")
        .update({
          last_sync_at: new Date().toISOString(),
          total_invoices_synced: result.processed,
        })
        .eq("id", configRow.id);
    }

    return result;
  });

// ── Get Invoices List ───────────────────────────────────────
export const getZohoInvoices = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;

    const { data: invoices } = await supabase
      .from("processed_invoices")
      .select("*")
      .order("processed_at", { ascending: false })
      .limit(50);

    if (!invoices?.length) return [];

    const result: InvoiceRecord[] = [];
    for (const inv of invoices) {
      const { data: lineItems } = await supabase
        .from("invoice_line_items")
        .select("*")
        .eq("processed_invoice_id", inv.id);

      result.push({
        ...inv,
        line_items: lineItems ?? [],
      });
    }

    return result;
  });

// ── Reconciliation (with Zoho stock fetch) ──────────────────
export const getZohoReconciliation = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;

    const { data: products } = await supabase
      .from("products")
      .select("id, name, sku, zoho_item_id, zoho_sync_enabled")
      .eq("active", true)
      .eq("zoho_sync_enabled", true);

    if (!products?.length) return [];

    // Try to get Zoho stock for mapped items
    const zohoStockMap = new Map<string, number>();
    try {
      const creds = await loadCredentials(supabase);
      const accessToken = await getZohoAccessToken(
        creds.clientId,
        creds.clientSecret,
        creds.refreshToken,
        creds.domain,
      );

      for (const p of products) {
        if (p.zoho_item_id) {
          if (!creds.orgId) break;
          const stock = await fetchItemStockOnHand(accessToken, p.zoho_item_id, creds.domain, creds.orgId);
          if (stock !== null) {
            zohoStockMap.set(p.id, stock);
          }
        }
      }
    } catch {
      // Zoho API unavailable — show website stock only
    }

    const result: ReconciliationItem[] = [];
    for (const p of products) {
      const { data: inv } = await supabase
        .from("inventory")
        .select("quantity")
        .eq("product_id", p.id)
        .single();

      const websiteStock = inv?.quantity ?? 0;
      const zohoStock = zohoStockMap.get(p.id) ?? null;

      result.push({
        product_id: p.id,
        product_name: p.name,
        sku: p.sku,
        zoho_item_id: p.zoho_item_id,
        website_stock: websiteStock,
        zoho_stock: zohoStock,
        mismatch: zohoStock !== null && websiteStock !== zohoStock,
      });
    }

    return result;
  });

// ── Sync Log ────────────────────────────────────────────────
export const getZohoSyncLog = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;

    const { data: logs } = await supabase
      .from("zoho_sync_log")
      .select("*")
      .order("started_at", { ascending: false })
      .limit(20);

    return logs ?? [];
  });

// ── Handle Invoice Void ─────────────────────────────────────
export const handleInvoiceVoid = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: { invoice_id: string }) => data)
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;

    const {data: outcome,error} = await supabase.rpc("void_zoho_stock_invoice", data);
    if (error || !outcome) return {success:false,error:error?.message || "Invoice reversal failed"};
    const restored = outcome.itemsRestored;

    await logSync(supabase, {
      sync_type: "manual",
      status: "success",
      details: { action: "invoice_void", invoice_id: data.invoice_id, items_restored: restored },
    });

    return { success: true, itemsRestored: restored };
  });

// ── Process 11: Outbound Invoice Push to Zoho Books ──────────
interface ZohoCreateInvoiceResponse {
  code: number;
  message: string;
  invoice: {
    invoice_id: string;
    invoice_number: string;
    status: string;
    total: number;
  };
}

interface ZohoCreateContactResponse {
  code: number;
  message: string;
  contact: {
    contact_id: string;
    company_name: string;
  };
}

interface ZohoContactSearchResponse {
  code: number;
  contacts: Array<{ contact_id: string; company_name: string }>;
}

export interface OutboundSyncResult {
  success: boolean;
  sale_id: string;
  zoho_invoice_id?: string;
  zoho_invoice_number?: string;
  error?: string;
  status: "synced" | "failed";
}

// Find or create a Zoho customer by name
async function findOrCreateZohoCustomer(
  accessToken: string,
  orgId: string,
  customerName: string,
  domain: string,
): Promise<string> {
  // Search for existing customer
  try {
    const searchRes = await zohoFetch<ZohoContactSearchResponse>(
      accessToken,
      "/contacts",
      { organization_id: orgId, search_columns: "company_name", company_name: customerName },
      domain,
    );
    if (searchRes.contacts && searchRes.contacts.length > 0) {
      return searchRes.contacts[0].contact_id;
    }
  } catch {
    // If search fails, continue to create
  }

  // Create new customer
  const createRes = await fetch(
    `${getZohoBaseUrl(domain)}/books/v3/contacts?organization_id=${orgId}`,
    {
      method: "POST",
      headers: {
        Authorization: `Zoho-oauthtoken ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        company_name: customerName,
        contact_type: "vendor",
      }),
    },
  );

  if (!createRes.ok) {
    const body = await createRes.text();
    throw new Error(`Failed to create Zoho customer: ${createRes.status} ${body}`);
  }

  const data = (await createRes.json()) as ZohoCreateContactResponse;
  return data.contact.contact_id;
}

// Push a confirmed invoice to Zoho Books
export const pushInvoiceToZoho = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (data: {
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
      unit_price?: number;
      tax_rate?: number;
      total_amount?: number;
    }) => data,
  )
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;
    const startTime = Date.now();
    let claimed=false;
    let submitted=false;
    try {
      // Resolve the sale from the authenticated branch before any remote action.
      const {data:verified,error:accessError}=await (context.supabase as any).from("sales_entries")
        .select("id,branch_id,quantity,sale_date,reference_no,status,unit_price,products!inner(name,sku,zoho_item_id)")
        .eq("id",data.sale_id).eq("branch_id",data.branch_id).single();
      if(accessError||!verified||verified.status!=="confirmed"||!verified.products)throw new Error("Invoice unavailable in the active branch");
      data={sale_id:verified.id,branch_id:verified.branch_id,quantity:verified.quantity,sale_date:verified.sale_date,reference_no:verified.reference_no,
        product_name:verified.products.name,sku:verified.products.sku,zoho_item_id:verified.products.zoho_item_id,product_rate:Number(verified.unit_price)};
      // Check if already synced (check both sales_entries and sync queue)
      const { data: existingSale } = (await supabase
        .from("sales_entries" as any)
        .select("zoho_sync_status, zoho_invoice_id")
        .eq("id", data.sale_id)
        .single()) as any;

      if (existingSale?.zoho_sync_status === "synced" && existingSale?.zoho_invoice_id) {
        return {
          success: true,
          sale_id: data.sale_id,
          zoho_invoice_id: existingSale.zoho_invoice_id,
          status: "synced" as const,
          error: "Already synced",
        };
      }

      // Check sync queue for existing synced record
      const { data: syncTask } = (await supabase
        .from("zoho_sync_queue" as any)
        .select("status, zoho_invoice_id")
        .eq("sale_id", data.sale_id)
        .single()) as any;

      if (syncTask?.status === "synced" && syncTask?.zoho_invoice_id) {
        return {
          success: true,
          sale_id: data.sale_id,
          zoho_invoice_id: syncTask.zoho_invoice_id,
          status: "synced" as const,
          error: "Already synced",
        };
      }

      // A failed claim must stop the request before it creates an external invoice.
      const {error:queueError}=await (supabase as any).rpc("update_zoho_sync_status",{
        p_sale_id:data.sale_id,p_status:"syncing"
      });
      if(queueError)throw new Error("Invoice sync unavailable");
      claimed=true;
      // Load credentials
      const creds = await loadCredentials(supabase);
      const accessToken = await getZohoAccessToken(
        creds.clientId,
        creds.clientSecret,
        creds.refreshToken,
        creds.domain,
      );

      // Find or create customer
      const {data:branch}=await context.supabase.from("branches").select("name").eq("id",verified.branch_id).single();
      const customerName = branch?.name || "Branch";
      const customerId = await findOrCreateZohoCustomer(
        accessToken,
        creds.orgId ?? "",
        customerName,
        creds.domain,
      );

      // Build line items
      const lineItems: Record<string, unknown>[] = [
        {
          name: data.product_name,
          rate: data.product_rate ?? 0,
          quantity: data.quantity,
          description: data.sku ? `SKU: ${data.sku}` : undefined,
        },
      ];

      // Create invoice in Zoho Books
      const invoicePayload = {
        customer_id: customerId,
        date: data.sale_date,
        due_date: data.sale_date, // Same-day for confirmed invoices
        reference: data.reference_no || undefined,
        line_items: lineItems,
        notes: `Synced from Branch Keeper — Sale ID: ${data.sale_id}`,
      };

      submitted=true;
      const invoiceRes = await fetch(
        `${getZohoBaseUrl(creds.domain)}/books/v3/invoices?organization_id=${creds.orgId}`,
        {
          method: "POST",
          headers: {
            Authorization: `Zoho-oauthtoken ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(invoicePayload),
        },
      );

      if (!invoiceRes.ok) {
        submitted=invoiceRes.status>=500;
        throw new Error(`Zoho invoice creation failed (${invoiceRes.status})`);
      }

      const invoiceData = (await invoiceRes.json()) as ZohoCreateInvoiceResponse;
      const zohoInvoiceId = invoiceData.invoice.invoice_id;
      const zohoInvoiceNumber = invoiceData.invoice.invoice_number;

      // Mark as synced
      const {error:saveError}=await (supabase as any).rpc("mark_invoice_zoho_synced", {
        p_sale_id: data.sale_id,
        p_zoho_invoice_id: zohoInvoiceId,
        p_zoho_invoice_number: zohoInvoiceNumber,
      });

      if(saveError)throw new Error("Reconcile the external invoice before retrying.");
      // Log success
      await logSync(supabase, {
        sync_type: "manual",
        status: "success",
        invoices_processed: 1,
        details: {
          sale_id: data.sale_id,
          zoho_invoice_id: zohoInvoiceId,
          zoho_invoice_number: zohoInvoiceNumber,
          product_name: data.product_name,
          quantity: data.quantity,
        },
        duration_ms: Date.now() - startTime,
      });

      return {
        success: true,
        sale_id: data.sale_id,
        zoho_invoice_id: zohoInvoiceId,
        zoho_invoice_number: zohoInvoiceNumber,
        status: "synced" as const,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);

      // Mark as failed
      if(claimed && !submitted)await (supabase as any)
        .rpc("mark_invoice_zoho_failed", {
          p_sale_id: data.sale_id,
          p_error_message: errorMsg,
        })
        .catch(() => {});

      // Log failure
      await logSync(supabase, {
        sync_type: "manual",
        status: "error",
        invoices_processed: 0,
        errors: [errorMsg],
        details: {
          sale_id: data.sale_id,
          product_name: data.product_name,
          quantity: data.quantity,
        },
        duration_ms: Date.now() - startTime,
      }).catch(() => {});

      return {
        success: false,
        sale_id: data.sale_id,
        status: "failed" as const,
        error: errorMsg,
      };
    }
  });

// Retry a failed invoice sync
export const retryZohoSync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: { sale_id: string }) => data)
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;

    // Load the sale with product info
    const { data: sale, error: saleErr } = (await supabase
      .from("sales_entries" as any)
      .select("*, products!inner(name, sku, zoho_item_id)")
      .eq("id", data.sale_id)
      .single()) as any;

    if (saleErr || !sale) throw new Error("Invoice not found");
    if (sale.status !== "confirmed") throw new Error("Invoice is not confirmed");

    // Check sync queue for already synced
    const { data: syncTask } = (await supabase
      .from("zoho_sync_queue" as any)
      .select("status, zoho_invoice_id")
      .eq("sale_id", data.sale_id)
      .single()) as any;

    if (syncTask?.status === "synced" && syncTask?.zoho_invoice_id) {
      throw new Error("Invoice already synced to Zoho");
    }

    // Load branch name
    const { data: branch } = await supabase
      .from("branches")
      .select("name")
      .eq("id", sale.branch_id)
      .single();

    // Delegate to pushInvoiceToZoho
    const mod = await import("@/lib/zoho.functions");
    return mod.pushInvoiceToZoho({
      data: {
        sale_id: sale.id,
        product_name: sale.products.name,
        quantity: sale.quantity,
        sale_date: sale.sale_date,
        reference_no: sale.reference_no,
        branch_id: sale.branch_id,
        branch_name: branch?.name,
        sku: sale.products.sku,
        zoho_item_id: sale.products.zoho_item_id,
        unit_price: sale.unit_price,
        tax_rate: sale.tax_rate,
        total_amount: sale.total_amount,
      },
    });
  });

// Get outbound invoices (confirmed invoices with sync status)
export const getOutboundInvoices = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((data: { branch_id?: string; status?: string; limit?: number }) => data)
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;

    let q = (supabase as any)
      .from("sales_entries")
      .select("*, products!inner(name, sku, zoho_item_id)")
      .eq("status", "confirmed")
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 100);

    if (data.branch_id) q = q.eq("branch_id", data.branch_id);
    if (data.status) q = q.eq("zoho_sync_status", data.status);

    const { data: rows, error } = await q;
    if (error) throw error;

    return (rows ?? []).map((r: any) => ({
      id: r.id,
      product_name: r.products?.name ?? "Unknown",
      product_id: r.product_id,
      quantity: r.quantity,
      sale_date: r.sale_date,
      reference_no: r.reference_no,
      branch_id: r.branch_id,
      zoho_invoice_id: r.zoho_invoice_id,
      zoho_sync_status: r.zoho_sync_status,
      zoho_synced_at: r.zoho_synced_at,
      zoho_sync_error: r.zoho_sync_error,
      sku: r.products?.sku,
      zoho_item_id: r.products?.zoho_item_id,
      created_at: r.created_at,
    }));
  });

// ── Internal: Log Sync ──────────────────────────────────────
async function logSync(
  supabase: SupabaseClient<Database>,
  data: {
    sync_type: string;
    status: string;
    invoices_processed?: number;
    stock_updates?: number;
    errors?: string[];
    details?: Record<string, unknown>;
    duration_ms?: number;
  },
) {
  await supabase.from("zoho_sync_log").insert({
    sync_type: data.sync_type,
    status: data.status,
    invoices_processed: data.invoices_processed ?? 0,
    stock_updates: data.stock_updates ?? 0,
    errors: data.errors ?? [],
    details: (data.details ?? {}) as Json,
    duration_ms: data.duration_ms ?? null,
    started_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
  });
}

// ── Process 27: Zoho Webhook Dashboard ──────────────────────

export const getZohoWebhookLogs = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((opts?: { status?: string; limit?: number }) => opts ?? {})
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;
    let q = (supabase as any)
      .from("zoho_webhook_log")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (data.status) q = q.eq("status", data.status);
    const { data: logs, error } = await q;
    if (error) throw error;
    return logs ?? [];
  });

export const getZohoWebhookStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;
    const { data: logs, error } = await (supabase as any)
      .from("zoho_webhook_log")
      .select("status, products_processed, total_quantity_deducted");
    if (error) throw error;
    const rows = (logs ?? []) as any[];
    return {
      total: rows.length,
      synced: rows.filter((r) => r.status === "synced").length,
      failed: rows.filter((r) => r.status === "failed").length,
      needs_attention: rows.filter((r) => r.status === "needs_attention").length,
      reversed: rows.filter((r) => r.status === "reversed").length,
      pending: rows.filter((r) => r.status === "pending" || r.status === "processing").length,
      total_products: rows.reduce((s, r) => s + (r.products_processed ?? 0), 0),
      total_quantity: rows.reduce((s, r) => s + (r.total_quantity_deducted ?? 0), 0),
    };
  });

export const retryZohoWebhook = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((opts: { log_id: string }) => opts)
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;
    const { data: result, error } = await (supabase as any).rpc("retry_zoho_webhook", {
      p_log_id: data.log_id,
    });
    if (error) throw error;
    if (result?.success === false) throw new Error(result.error || "Webhook needs review");
    return result;
  });

export const reverseZohoInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((opts: { zoho_invoice_id: string }) => opts)
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);
    await assertNotMaintenance(context.supabase);

    const supabase = context.serverDb;
    const { data: result, error } = await (supabase as any).rpc("reverse_zoho_invoice", {
      p_zoho_invoice_id: data.zoho_invoice_id,
    });
    if (error) throw error;
    return result;
  });

export const processZohoInvoiceManual = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (opts: {
      zoho_invoice_id: string;
      zoho_invoice_number?: string;
      items: Array<{ zoho_item_id: string; quantity: number }>;
      invoice_date?: string;
      customer_name?: string;
      invoice_total?: number;
    }) => opts,
  )
  .handler(async ({ data, context }) => {
    await requireRole(context.supabase, context.userId, ["manager"]);

    const supabase = context.serverDb;
    const { data: result, error } = await (supabase as any).rpc("process_zoho_invoice", {
      p_zoho_invoice_id: data.zoho_invoice_id,
      p_zoho_invoice_number: data.zoho_invoice_number ?? null,
      p_items: JSON.stringify(data.items),
      p_invoice_date: data.invoice_date ?? null,
      p_customer_name: data.customer_name ?? null,
      p_invoice_total: data.invoice_total ?? 0,
    });
    if (error) throw error;
    return result;
  });

export const getWebhookEndpointUrl = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(context.supabase, context.userId, ["manager", "accounts"]);

    const supabase = context.serverDb;
    const { data: config } = await supabase
      .from("zoho_config")
      .select("organization_id")
      .limit(1)
      .single();
    const orgId = (config as any)?.organization_id ?? "YOUR_ORG_ID";
    return {
      url: process.env.APP_ORIGIN && process.env.ZOHO_WEBHOOK_SECRET && process.env.ZOHO_WEBHOOK_BRANCH_ID
        ? new URL("/api/zoho/webhook",process.env.APP_ORIGIN).href : "Configure the webhook on the server",
      instructions: ["Send invoice events with the x-zoho-webhook-token header and organization ID."],
      org_id: orgId,
    };
  });
