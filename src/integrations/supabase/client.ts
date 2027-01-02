import { mysqlClient } from "./mysql-client";
export const supabase = mysqlClient();
// Delivery runs on the server. Keep browser polling and direct supplier sends disabled.
export const supportsWhatsAppQueue = false;
