import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Webhook secret — set in Supabase Edge Function secrets
// Run: supabase secrets set ZOHO_WEBHOOK_SECRET=your_secret_here
const WEBHOOK_SECRET = Deno.env.get("ZOHO_WEBHOOK_SECRET") || "";

serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  // Only accept POST
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    // 1. Verify webhook secret — fail closed if not configured
    const authHeader = req.headers.get("authorization") || "";
    const webhookToken = req.headers.get("x-zoho-webhook-token") || "";

    if (!WEBHOOK_SECRET) {
      console.error("ZOHO_WEBHOOK_SECRET is not configured; rejecting webhook");
      return new Response(JSON.stringify({ error: "Webhook is not configured" }), {
        status: 503,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (webhookToken !== WEBHOOK_SECRET && authHeader !== `Bearer ${WEBHOOK_SECRET}`) {
      console.error("Invalid webhook token");
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 2. Parse the webhook payload
    const body = await req.json();
    console.log("Zoho webhook received:", JSON.stringify(body).substring(0, 500));

    // 3. Extract invoice information
    // Zoho Books webhook payload structure varies, but typically:
    // { resource_type: "invoice", event: "invoice.created", resource_id: "...", organization_id: "..." }
    // Or it may include the full invoice object
    const resourceType = body.resource_type || body.type || "";
    const eventType = body.event || body.action || body.event_type || "invoice.created";
    const resourceId = body.resource_id || body.invoice?.invoice_id || body.invoice_id || "";

    // Only process invoice events
    if (resourceType !== "invoice" && !eventType.includes("invoice")) {
      console.log("Not an invoice event, skipping:", resourceType);
      return new Response(JSON.stringify({ status: "ignored", reason: "not an invoice event" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!resourceId) {
      console.error("No invoice ID found in webhook payload");
      return new Response(JSON.stringify({ error: "No invoice ID" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 4. Create Supabase client with service role
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("Missing Supabase environment variables");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // 5. Load Zoho credentials
    const { data: config, error: configError } = await supabase
      .from("zoho_config")
      .select("client_id, client_secret, refresh_token, zoho_domain, organization_id")
      .limit(1)
      .single();

    if (configError || !config) {
      console.error("Zoho config not found:", configError);
      return new Response(JSON.stringify({ error: "Zoho not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!config.refresh_token) {
      return new Response(JSON.stringify({ error: "Zoho OAuth not completed" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 6. Get Zoho access token
    const domain = config.zoho_domain || "com";
    const tokenResponse = await fetch(`https://accounts.zoho.${domain}/oauth/v2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: config.client_id,
        client_secret: config.client_secret,
        refresh_token: config.refresh_token,
      }),
    });

    const tokenData = await tokenResponse.json();
    if (!tokenData.access_token) {
      console.error("Failed to refresh Zoho token:", tokenData);
      return new Response(JSON.stringify({ error: "Zoho authentication failed" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const accessToken = tokenData.access_token;

    // 7. Fetch full invoice from Zoho Books API
    const orgId = config.organization_id || "";
    const zohoApiBase = `https://books.zoho.${domain}/api/v3`;
    const invoiceUrl = `${zohoApiBase}/invoices/${resourceId}?organization_id=${orgId}`;

    const invoiceResponse = await fetch(invoiceUrl, {
      headers: {
        Authorization: `Zoho-oauthtoken ${accessToken}`,
        "Content-Type": "application/json",
      },
    });

    if (!invoiceResponse.ok) {
      const errText = await invoiceResponse.text();
      console.error("Failed to fetch invoice from Zoho:", invoiceResponse.status, errText);
      return new Response(JSON.stringify({ error: "Failed to fetch invoice from Zoho" }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const invoiceData = await invoiceResponse.json();
    const invoice = invoiceData.invoice;

    if (!invoice) {
      console.error("Invalid invoice response from Zoho");
      return new Response(JSON.stringify({ error: "Invalid invoice data" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 8. Validate invoice status — only process paid/finalized invoices
    const status = (invoice.status || "").toLowerCase();
    const validStatuses = ["paid", "partially_paid", "closed"];
    const cancelledStatuses = ["void", "cancelled", "draft"];

    // Handle cancellation
    if (cancelledStatuses.includes(status)) {
      console.log("Invoice cancelled/voided, reversing stock:", invoice.invoice_id);

      const { data: reverseResult, error: reverseError } = await supabase.rpc(
        "reverse_zoho_invoice",
        { p_zoho_invoice_id: invoice.invoice_id },
      );

      if (reverseError) {
        console.error("Reverse failed:", reverseError);
        return new Response(
          JSON.stringify({ error: "Reversal failed", details: reverseError.message }),
          {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }

      return new Response(JSON.stringify({ status: "reversed", result: reverseResult }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Skip non-paid invoices
    if (!validStatuses.includes(status)) {
      console.log("Invoice status not payable:", status);
      return new Response(JSON.stringify({ status: "ignored", reason: `Status: ${status}` }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 9. Process invoice line items
    const lineItems = invoice.line_items || [];
    const items = lineItems
      .map((li: any) => ({
        zoho_item_id: li.item_id || li.inventory_item_id || "",
        quantity: Math.abs(parseInt(li.quantity) || 0),
        name: li.name || li.item_name || "",
        rate: parseFloat(li.rate) || 0,
      }))
      .filter((item: any) => item.zoho_item_id && item.quantity > 0);

    if (items.length === 0) {
      console.log("No processable line items found");
      return new Response(JSON.stringify({ status: "ignored", reason: "No processable items" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 10. Call process_zoho_invoice RPC
    const { data: processResult, error: processError } = await supabase.rpc(
      "process_zoho_invoice",
      {
        p_zoho_invoice_id: invoice.invoice_id,
        p_zoho_invoice_number: invoice.invoice_number || invoice.invoice_id,
        p_items: JSON.stringify(items),
        p_invoice_date: invoice.date || invoice.invoice_date || null,
        p_customer_name: invoice.customer_name || invoice.customer?.customer_name || null,
        p_invoice_total: parseFloat(invoice.total) || 0,
      },
    );

    if (processError) {
      console.error("Process invoice RPC failed:", processError);
      return new Response(
        JSON.stringify({ error: "Processing failed", details: processError.message }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    console.log("Invoice processed successfully:", processResult);

    return new Response(JSON.stringify({ status: "success", result: processResult }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("Webhook error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
