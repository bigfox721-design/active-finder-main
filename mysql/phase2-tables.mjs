// Target-only tables and fields are kept separate from the source snapshot.
const ref = (column, table) => ({ local: [column], table, remote: ["id"] });
const order = {
  local: ["purchase_order_id", "branch_id"],
  table: "purchase_orders",
  remote: ["id", "branch_id"],
};
const business = { id: "uuid", branch_id: "uuid", created_at: "timestamp with time zone" };
export function extendMetadata(tables) {
  const add = (name, columns, references = []) => {
    Object.assign(tables[name].columns, columns);
    tables[name].references.push(...references);
  };
  add("purchase_requests", { supplier_id: "uuid" }, [ref("supplier_id", "suppliers")]);
  add("inventory_logs", { purchase_receipt_id: "uuid" }, [
    ref("purchase_receipt_id", "raw_material_receipts"),
  ]);
  add(
    "raw_material_receipts",
    {
      purchase_bill_id: "uuid",
      purchase_order_item_id: "uuid",
      stock_posted_at: "timestamp with time zone",
      stock_posted_by: "uuid",
    },
    [
      ref("purchase_bill_id", "purchase_bills"),
      ref("purchase_order_item_id", "purchase_order_items"),
      ref("stock_posted_by", "app_accounts"),
    ],
  );
  add("material_transfers", { source_debited: "boolean" });
  add("zoho_webhook_log", {branch_id:"uuid"},[ref("branch_id","branches")]);
  add("edit_overrides", {sub_product_id:"uuid"},[ref("sub_product_id","sub_products")]);
  add("sales_entries", {
    batch_number: "text", finished_goods_id: "uuid", customer_id: "uuid", unit_price: "numeric",
    tax_rate: "numeric", subtotal: "numeric", total_amount: "numeric", customer_name: "text",
    confirmed_at: "timestamp with time zone", confirmed_by: "uuid", cancelled_at: "timestamp with time zone",
    cancelled_by: "uuid", cancel_reason: "text",
  }, [ref("finished_goods_id","finished_goods"),ref("customer_id","customers"),
      ref("confirmed_by","app_accounts"),ref("cancelled_by","app_accounts")]);
  const billing = {
    branch_id:"uuid", product_id:"uuid", finished_goods_id:"uuid", product_name:"text",
    product_unit:"text", batch_number:"text", produced_at:"timestamp with time zone",
  };
  tables.billing_queue_view = {
    columns: {...billing, product_code:"text", produced_qty:"integer", approved_qty:"integer",
      billed_qty:"integer", available_qty:"integer", qa_approved_at:"timestamp with time zone"},
    references:[], defaults:[], view:true,
  };
  tables.billing_blocked_view = {
    columns: {...billing, quantity:"integer", qa_status:"text", billable:"boolean", block_reason:"text"},
    references:[], defaults:[], view:true,
  };
  for (const name of ["inventory_logs", "raw_inventory"]) {
    for (const col of ["quantity", "quantity_change", "previous_stock", "new_stock"])
      if (col in tables[name].columns) tables[name].columns[col] = "numeric";
  }
  tables.raw_material_stock_summary.columns.branch_id = "uuid";
  tables.purchase_proformas = {
    columns: {
      ...business,
      purchase_order_id: "uuid",
      version: "integer",
      invoice_number: "text",
      invoice_date: "date",
      total_amount: "numeric",
      document_path: "text",
      uploaded_by: "uuid",
    },
    references: [order, ref("uploaded_by", "app_accounts")],
    view: false,
    defaults: [],
  };
  tables.purchase_payments = {
    columns: {
      ...business,
      purchase_order_id: "uuid",
      amount: "numeric",
      payment_date: "date",
      payment_method: "text",
      payment_reference: "text",
      operation_key: "text",
      notes: "text",
      recorded_by: "uuid",
    },
    references: [order, ref("recorded_by", "app_accounts")],
    view: false,
    defaults: [],
  };
  tables.purchase_events = {
    columns: {
      ...business,
      actor_id: "uuid",
      action: "text",
      entity_id: "uuid",
      request_id: "uuid",
      order_id: "uuid",
      details: "jsonb",
    },
    references: [ref("branch_id", "branches"), ref("actor_id", "app_accounts")],
    view: false,
    defaults: [],
  };
  return tables;
}
