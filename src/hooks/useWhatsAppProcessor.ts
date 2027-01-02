import { useEffect, useRef, useCallback } from "react";
import { supabase, supportsWhatsAppQueue } from "@/integrations/supabase/client";

const POLL_INTERVAL = 5000;

export const useWhatsAppProcessor = () => {
  const processingRef = useRef(false);

  const processQueue = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;

    try {
      // Atomic claim: only one processor gets the item
      const { data: claimResult, error: claimError } = await (supabase as any).rpc(
        "claim_whatsapp_queue_item",
      );

      if (claimError || !claimResult || !claimResult.claimed) {
        return;
      }

      const item = claimResult;
      let sendFailed = false;
      let sendErrorMessage = "Send failed";

      try {
        const { data, error: fnError } = await supabase.functions.invoke("send-whatsapp", {
          body: {
            recipient_phone: item.recipient_phone,
            message: item.message_content,
            message_type: item.message_type,
            branch_id: item.branch_id,
          },
        });

        if (fnError) throw fnError;
        if (data && data.success === false) {
          throw new Error(data.error || "Send failed");
        }

        // Mark as sent — must check the result so the item never sticks in "sending"
        const { data: completeResult, error: completeError } = await (supabase as any).rpc(
          "complete_whatsapp_queue_item",
          {
            p_queue_id: item.id,
            p_external_id: data?.result?.sid ?? data?.result?.messages?.[0]?.id ?? null,
          },
        );

        if (completeError || !completeResult?.success) {
          const reason =
            completeError?.message ??
            completeResult?.error ??
            "complete_whatsapp_queue_item failed";
          console.error("complete_whatsapp_queue_item failed:", reason);
          sendFailed = true;
          sendErrorMessage = reason;
        }
      } catch (sendError: any) {
        sendFailed = true;
        sendErrorMessage = sendError.message ?? "Send failed";
      }

      // Single fail call, outside the try/catch that could double-fire it
      if (sendFailed) {
        await (supabase as any).rpc("fail_whatsapp_queue_item", {
          p_queue_id: item.id,
          p_error_message: sendErrorMessage,
        });
      }
    } catch (err) {
      console.error("WhatsApp processor error:", err);
    } finally {
      processingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!supportsWhatsAppQueue) return;
    const interval = setInterval(processQueue, POLL_INTERVAL);
    processQueue();
    return () => clearInterval(interval);
  }, [processQueue]);
};
