// Isolated PostgreSQL. Install the same PGlite fixture dependency as purchase-integration.mjs.
import { PGlite } from "../node_modules/.purchase-check/node_modules/@electric-sql/pglite/dist/index.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
const db = new PGlite();
const migration = (name) => readFileSync("supabase/migrations/" + name + ".sql", "utf8");
const workflow = migration("20261211000001_bigfox_invoice_workflow");
const sent = migration("20261224000001_require_full_fulfillment_for_sent");
function routine(source, name) {
  const start = source.indexOf("CREATE OR REPLACE FUNCTION public." + name + "(");
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("$$;", start) + 3);
}
const [user, branch, product, order, line, key] = Array.from({ length: 6 }, () => randomUUID());
async function value(sql, args = []) {
  return Object.values((await db.query(sql, args)).rows[0])[0];
}
const stock = () => value("select quantity from inventory where branch_id=$1", [branch]);
const create = (num, qty, id = randomUUID()) =>
  value("select create_bigfox_so_invoice($1,$2,$3,current_date,$4,25000,0,null,$5)", [
    order,
    line,
    num,
    qty,
    id,
  ]);
const edit = (id, qty) =>
  value("select update_bigfox_so_invoice($1,'A',current_date,$2,25000,0,null)", [id, qty]);
const cancel = (id) => value("select cancel_bigfox_so_invoice_v2($1,'entered twice')", [id]);
try {
  await db.exec(`
create role anon; create role authenticated; create schema auth;
create table auth.users(id uuid primary key);
insert into auth.users values ('${user}');
create function auth.uid() returns uuid language sql as $$select '${user}'::uuid$$;
create function get_current_user_role() returns text language sql as $$select 'accounts'::text$$;
create function bigfox_so_user_can_access_branch(uuid) returns boolean language sql as $$select true$$;
create function assert_not_maintenance() returns void language sql as $$select null::void$$;
create function get_bigfox_eway_threshold() returns numeric language sql as $$select 50000::numeric$$;
create table branches(id uuid primary key); insert into branches values ('${branch}');
create table products(id uuid primary key); insert into products values ('${product}');
create table sub_products(id uuid primary key);
create table bigfox_sales_orders(id uuid primary key,branch_id uuid,status text,so_number text,is_current boolean,root_order_id uuid,unique(id,branch_id));
insert into bigfox_sales_orders values ('${order}','${branch}','confirmed','SO-1',true,null);
create table bigfox_sales_order_lines(id uuid primary key,branch_id uuid,sales_order_id uuid,product_id uuid,ordered_qty int,line_no int,sub_product_id uuid,unique(id,branch_id));
insert into bigfox_sales_order_lines values ('${line}','${branch}','${order}','${product}',5,1,null);
create table bigfox_sales_order_invoice_links(id uuid primary key default gen_random_uuid(),sales_order_id uuid,sales_order_line_id uuid,branch_id uuid,order_root_id uuid,line_no int,invoice_number text,invoiced_qty int,idempotency_key uuid,created_by uuid,status text default 'active',cancel_reason text,cancelled_at timestamptz,cancelled_by uuid);
create table bigfox_sales_order_audit_events(sales_order_id uuid,branch_id uuid,entity_type text,entity_id uuid,action text,actor_id uuid,reason text,metadata jsonb,constraint bigfox_sales_order_audit_events_action_check check(true));
create table inventory(id uuid primary key default gen_random_uuid(),branch_id uuid,product_id uuid,product_name text,quantity int,updated_by uuid,updated_at timestamptz);
insert into inventory(branch_id,product_id,quantity,product_name) values ('${branch}','${product}',3,'Pallet'),(gen_random_uuid(),'${product}',100,'Other branch');
create table inventory_logs(branch_id uuid,product_id uuid,product_name text,change_type text,quantity_change int,previous_stock int,new_stock int,reference_id text,created_by uuid);
create table processed_invoices(invoice_number text,invoice_id text);
${workflow.slice(workflow.indexOf("CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_invoices ("), workflow.indexOf("-- 6. RLS"))}
${routine(sent, "create_bigfox_so_invoice")}
${routine(workflow, "update_bigfox_so_invoice")}
${routine(workflow, "cancel_bigfox_so_invoice_v2")}
`);
  const legacy = (await create("LEGACY", 2)).invoice_id;
  const preview = async () =>
    (await db.query(readFileSync("supabase/snippets/bigfox_invoice_stock_preview.sql", "utf8")))
      .rows[0];
  assert.equal((await preview()).decision, "Candidate");
  assert.equal(Number((await preview()).projected_balance), 1);
  await db.exec(migration("20261229000003_bigfox_invoice_stock"));
  await db.exec(routine(sent, "bfso_order_fully_fulfilled"));
  assert.equal(await stock(), 3);
  const reconcile = (opening) =>
    value("select bfso_reconcile_invoice($1,'LEGACY',$2,$3,2,$4)", [
      legacy,
      branch,
      product,
      opening,
    ]);
  await assert.rejects(reconcile(9), /Stock changed/);
  assert.equal(await reconcile(3), true);
  assert.equal((await preview()).decision, "Already posted");
  assert.equal(await reconcile(3), false);
  assert.equal(await stock(), 1);
  await cancel(legacy);
  assert.equal((await preview()).decision, "Skip cancelled");
  assert.equal(await stock(), 3);
  await assert.rejects(create("TOO-MANY", 6), /remaining/);
  await assert.rejects(create("LOW", 4), /Insufficient stock/);
  assert.equal(await value("select count(*)::int from bigfox_sales_order_invoice_links"), 1);
  const a = (await create("A", 2, key)).invoice_id;
  assert.equal((await create("A", 2, key)).invoice_id, a);
  assert.equal(await stock(), 1);
  assert.equal(await value("select bigfox_invoice_dispatch_ready($1)", [a]), false);
  const zoho = await value("select success from zoho_reduce_stock($1,2,'z','a')", [product]);
  assert.equal(zoho, false);
  await db.query("insert into processed_invoices values ('SYNCED','prior')");
  await db.query(
    "insert into inventory_logs(product_id,reference_id,quantity_change) values ($1,'zoho-prior',-1)",
    [product],
  );
  await assert.rejects(create("synced", 1), /Zoho already deducted/);
  await assert.rejects(
    db.query(
      "update bigfox_sales_order_invoice_links set status='cancelled' where invoice_number='A'",
    ),
    /linked invoice/,
  );
  await assert.rejects(edit(a, 4), /Insufficient stock/);
  await edit(a, 3);
  assert.equal(await stock(), 0);
  await edit(a, 1);
  await edit(a, 1);
  assert.equal(await stock(), 2);
  await cancel(a);
  await cancel(a);
  assert.equal(await stock(), 3);
  assert.deepEqual(
    await value(
      "select array_agg(quantity_change order by ctid) from bigfox_sales_order_stock_movements where invoice_id=$1",
      [a],
    ),
    [-2, -1, 2, 1],
  );
  await db.exec(`
${routine(migration("20260719000000_stock_analytics"), "log_inventory_changes")}
create trigger trg_inventory_log_changes after update on inventory for each row execute function log_inventory_changes();
update inventory set quantity=5 where branch_id='${branch}';
`);
  const id = (await create("B", 5)).invoice_id;
  assert.equal(await stock(), 0);
  const doc = async (type) => {
    await db.query(
      "update bigfox_sales_order_invoice_documents set is_current=false where invoice_id=$1 and document_type=$2",
      [id, type],
    );
    return value(
      "insert into bigfox_sales_order_invoice_documents(invoice_id,sales_order_id,branch_id,document_type,storage_path,file_name) values($1,$2,$3,$4,$5,'file.pdf') returning id",
      [id, order, branch, type, randomUUID()],
    );
  };
  await doc("eway_bill");
  assert.equal(await value("select bigfox_invoice_dispatch_ready($1)", [id]), true);
  const receipt = (d, n, k = d) =>
    value(
      "select confirm_bigfox_invoice_triplicate_receipt($1,$2,current_date,$3,$4,'accounts',null)",
      [id, d, n, k],
    );
  const d = await doc("triplicate_sealed");
  await receipt(d, 2);
  assert.equal((await receipt(d, 2)).idempotent, true);
  await assert.rejects(receipt(d, 2, randomUUID()), /next sealed/);
  await assert.rejects(edit(id, 3), /receipt/);
  await assert.rejects(cancel(id), /receipt/);
  const progress = () => value("select bfso_triplicate_progress($1)", [order]);
  assert.deepEqual(await progress(), { invoices: 1, pending: 1, received: 0, complete: false });
  assert.equal(await value("select bfso_order_fully_fulfilled($1)", [order]), false);
  const next = await doc("triplicate_sealed");
  await assert.rejects(receipt(next, 4), /Only 3/);
  await receipt(next, 3);
  assert.deepEqual(await progress(), { invoices: 1, pending: 0, received: 1, complete: true });
  assert.equal(await value("select bfso_order_fully_fulfilled($1)", [order]), true);
  assert.equal(await stock(), 0);
  assert.equal(await value("select quantity from inventory where branch_id<>$1", [branch]), 100);
  assert.equal(await value("select count(*)::int from bigfox_sales_order_stock_movements"), 7);
  assert.equal(
    await value(
      "select count(*)::int from inventory_logs where reference_id like 'BFSO %' and branch_id=$1",
      [branch],
    ),
    7,
  );
  console.log(
    "Invoice posting, retries, reconciliation, rollback, edits, cancellation, Zoho, E-Way, ledger and partial delivery checks passed",
  );
} catch (e) {
  console.error(e.message, e.where, e.position, e.detail);
  process.exitCode = 1;
} finally {
  await db.close();
}
