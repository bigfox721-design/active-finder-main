import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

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
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [client, branchId]);
}
