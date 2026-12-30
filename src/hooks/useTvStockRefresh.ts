import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

const sources = {
  inventory: "inventory",
  accessory_inventory: "accessory_inventory",
  production_entries: "entries",
  stock_entries: "stock_entries",
  products: "products",
  accessories: "accessories",
};

export function useTvStockRefresh(branchId: string | null) {
  const client = useQueryClient();
  useEffect(() => {
    if (!branchId) return;
    const refresh = () => {
      for (const key of Object.values(sources)) {
        void client.refetchQueries(
          { queryKey: [key, branchId], type: "active" },
          { cancelRefetch: false },
        );
      }
    };
    const channel = supabase.channel("tv-stock:" + branchId);
    let pending: ReturnType<typeof setTimeout> | undefined;
    for (const table of Object.keys(sources)) {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table, filter: "branch_id=eq." + branchId },
        () => {
          if (!pending)
            pending = setTimeout(() => {
              pending = undefined;
              refresh();
            }, 250);
        },
      );
    }
    channel.subscribe();
    // Also refresh on installations without a realtime publication or after missed events.
    const timer = setInterval(refresh, 15000);
    return () => {
      clearInterval(timer);
      clearTimeout(pending);
      void supabase.removeChannel(channel);
    };
  }, [client, branchId]);
}
