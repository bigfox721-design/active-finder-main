import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export const useWhatsApp = () => {
  const qc = useQueryClient();

  const sendWhatsApp = useMutation({
    mutationFn: async (input: {
      recipient_phone: string;
      message: string;
      message_type?: string;
    }) => {
      const { data, error } = await supabase.functions.invoke("send-whatsapp", {
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_logs"] });
    },
  });

  const notifyPurchaseRequest = useMutation({
    mutationFn: async (requestId: string) => {
      const { data, error } = await supabase.rpc("notify_purchase_request_via_whatsapp", {
        p_request_id: requestId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_queue"] });
    },
  });

  const notifyQcAlert = useMutation({
    mutationFn: async (entryId: string) => {
      const { data, error } = await supabase.rpc("notify_qc_via_whatsapp", {
        p_entry_id: entryId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_queue"] });
    },
  });

  const notifyDailySummary = useMutation({
    mutationFn: async (date?: string) => {
      const { data, error } = await supabase.rpc("notify_daily_summary_via_whatsapp", {
        p_date: date || new Date().toISOString().split("T")[0],
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_queue"] });
    },
  });

  return {
    sendWhatsApp,
    notifyPurchaseRequest,
    notifyQcAlert,
    notifyDailySummary,
  };
};
