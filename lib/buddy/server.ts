// lib/buddy/server.ts
// Real data for the buddy: the signed-in tenant's products and orders.

import type { BuddyDeps } from "./tools";
import { listItems } from "../intake/store";

const { createClient } = require("@supabase/supabase-js");
const { listStock } = require("../supabaseInventory");

export function depsForTenant(tenantId: string): BuddyDeps {
  return {
    listProducts: () => listStock(tenantId),
    listLoungeItems: async () => listItems(tenantId),
    listOrders: async (sinceIso: string) => {
      const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { data, error } = await supabase
        .from("orders").select("*, order_items(*)").eq("tenant_id", tenantId)
        .gte("created_at", sinceIso).order("created_at", { ascending: false }).limit(200);
      if (error) throw new Error(error.message);
      return data || [];
    },
  };
}
