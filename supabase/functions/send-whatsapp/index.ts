import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error("Missing server env vars");
    }

    // Use service role key to read whatsapp_config (bypasses RLS, keeps api_key server-side)
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const { recipient_phone, message, message_type, branch_id } = await req.json();
    if (!recipient_phone || !message) throw new Error("recipient_phone and message required");
    if (!branch_id) throw new Error("branch_id required");

    // Branch-scoped config: only the active config for the queue item's branch
    const { data: config, error: ce } = await supabase
      .from("whatsapp_config")
      .select("provider, phone_number_id, api_key")
      .eq("is_active", true)
      .eq("branch_id", branch_id)
      .maybeSingle();

    if (ce || !config) throw new Error("No active config for branch: " + (ce?.message || ""));

    let result;
    if (config.provider === "meta") {
      // API version configurable via env var; falls back to the project's current version
      const apiVersion = Deno.env.get("META_API_VERSION") || "v17.0";
      const resp = await fetch(
        `https://graph.facebook.com/${apiVersion}/${config.phone_number_id}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.api_key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: recipient_phone,
            type: "text",
            text: { body: message },
          }),
        },
      );
      result = await resp.json();
      if (!resp.ok)
        throw new Error(result.error?.message || "Meta API error: " + JSON.stringify(result));
    } else {
      throw new Error("Provider not supported: " + config.provider);
    }

    return new Response(JSON.stringify({ success: true, result }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 200,
    });
  } catch (error) {
    console.error("WhatsApp error:", error.message);
    return new Response(JSON.stringify({ success: false, error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 400,
    });
  }
});
