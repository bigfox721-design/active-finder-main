// Isolated PostgreSQL fixture. Run with node tests/purchase-integration.mjs after
// npm install --prefix node_modules/.purchase-check --ignore-scripts @electric-sql/pglite@0.3.14
import { PGlite } from "../node_modules/.purchase-check/node_modules/@electric-sql/pglite/dist/index.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
const db = new PGlite();
const [user, branch, request, mat, mat2, supplier] = Array.from({ length: 6 }, () => randomUUID());
const sql = async (s, args = []) => (await db.query(s, args)).rows;
const one = async (s, args = []) => (await sql(s, args))[0];
try {
  await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
CREATE TABLE users(id uuid primary key,name text,role text,branch_id uuid);
CREATE TABLE branches(id uuid primary key);
CREATE TABLE user_branch_selection(user_id uuid,selected_branch_id uuid);
CREATE TABLE raw_materials(id uuid primary key,name text,unit text);
CREATE TABLE suppliers(id uuid primary key,name text,status text);
CREATE TABLE purchase_requests(id uuid primary key,branch_id uuid,raw_material_id uuid,status text,quantity int,received_qty int,approved_at timestamptz,purchased_at timestamptz,received_at timestamptz,updated_at timestamptz);
CREATE TABLE purchase_orders(id uuid primary key default gen_random_uuid(),branch_id uuid,supplier_id uuid,po_number text unique,purchase_request_id uuid,raw_material_id uuid,quantity int,unit text,unit_price numeric,tax_percent numeric,total_amount numeric,expected_delivery_date date,notes text,status text,received_qty int,created_by uuid,updated_at timestamptz,created_at timestamptz);
CREATE TABLE purchase_bills(id uuid primary key default gen_random_uuid(),branch_id uuid,supplier_id uuid,bill_number text,purchase_order_id uuid,raw_material_id uuid,supplier_invoice_number text,supplier_invoice_date date,invoice_amount numeric,tax_percent numeric,total_amount numeric,invoice_document_url text,notes text,status text,created_by uuid,invoiced_qty integer);
CREATE UNIQUE INDEX idx_purchase_bills_supplier_invoice ON purchase_bills(supplier_id,supplier_invoice_number);
CREATE TABLE activity_logs(branch_id uuid,action text,description text,user_id uuid,user_name text,metadata jsonb);
CREATE TABLE inventory_logs(id uuid primary key default gen_random_uuid(),branch_id uuid,raw_material_id uuid,change_type text,quantity_change int,previous_stock int,new_stock int,reference_id text,reference_type text,notes text,created_by uuid);
CREATE TABLE raw_material_stock(branch_id uuid,raw_material_id uuid,quantity int,updated_at timestamptz,primary key(branch_id,raw_material_id));
CREATE TABLE raw_inventory(like raw_material_stock including all);
ALTER TABLE purchase_requests ADD COLUMN unit text DEFAULT 'kg';
ALTER TABLE purchase_bills ADD COLUMN payment_reference text;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '${user}'::uuid$$;
CREATE FUNCTION get_current_user_role() RETURNS text LANGUAGE sql AS $$SELECT role FROM users WHERE id=auth.uid()$$;
CREATE FUNCTION assert_not_maintenance() RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
CREATE FUNCTION generate_po_number() RETURNS text LANGUAGE sql AS $$SELECT gen_random_uuid()::text$$;
CREATE FUNCTION generate_bill_number() RETURNS text LANGUAGE sql AS $$SELECT gen_random_uuid()::text$$;
INSERT INTO auth.users VALUES('${user}','test@example.org');
INSERT INTO users VALUES('${user}','Demo','purchase','${branch}');
INSERT INTO branches VALUES('${branch}');
INSERT INTO suppliers VALUES('${supplier}','Supplier','active');
INSERT INTO raw_materials VALUES('${mat}','Steel','kg'),('${mat2}','Pins','pcs');
INSERT INTO purchase_requests VALUES('${request}','${branch}','${mat}','pending',100,40);
`);
  for (const name of [
    "20261229000001_multi_item_purchase_orders",
    "20261229000002_purchase_request_receipts",
  ])
    await db.exec(
      readFileSync(new URL("../supabase/migrations/" + name + ".sql", import.meta.url), "utf8"),
    );
  const create = async (q, pr = request, b = branch) =>
    (
      await one("select create_requested_purchase_order($1,$2,$3,$4) result", [
        supplier,
        JSON.stringify([
          { raw_material_id: mat, quantity: q },
          { raw_material_id: mat2, quantity: 4 },
        ]),
        b,
        pr,
      ])
    ).result.po_id;
  const balance = () => one("select received_qty,committed_qty::int,status from purchase_requests");
  const bill = (id, no) =>
    sql("select record_multi_item_purchase_order_bill($1,$2,current_date,250,$3)", [
      id,
      no,
      branch + "/" + id + "/file.pdf",
    ]);
  const post = (id, items) =>
    one("select update_multi_item_purchase_order_stock($1,$2) result", [id, JSON.stringify(items)]);
  const cancel = (id) => sql("select cancel_multi_item_purchase_order($1)", [id]);
  await assert.rejects(create(1, request, randomUUID()), /branch/);
  await sql("update purchase_requests set unit='pcs'");
  await assert.rejects(create(1), /unit differs/);
  await sql("update purchase_requests set unit='kg'");
  const reserved = await create(20);
  assert.deepEqual(await balance(), { received_qty: 40, committed_qty: 20, status: "purchased" });
  await assert.rejects(create(41), /exceeds/);
  await assert.rejects(sql("update purchase_requests set received_qty=81"), /uncommitted/);
  await cancel(reserved);
  assert.deepEqual(await balance(), { received_qty: 40, committed_qty: 0, status: "purchased" });
  const id = await create(60);
  await assert.rejects(create(1), /exceeds/);
  assert.deepEqual(await balance(), { received_qty: 40, committed_qty: 60, status: "purchased" });
  const items = await sql(
    "select id,quantity from purchase_order_items where purchase_order_id=$1 order by quantity desc",
    [id],
  );
  const line = (i, q, prev = 0) => ({ item_id: items[i].id, quantity: q, expected_received: prev });
  await assert.rejects(post(id, [line(0, 5)]), /bill/);
  await bill(id, "A");
  await assert.rejects(post(id, [line(0, 1), line(0, 1)]), /repeated/);
  await assert.rejects(post(id, [line(0, 0)]), /Invalid receipt/);
  await assert.rejects(
    post(id, [{ item_id: randomUUID(), quantity: 1, expected_received: 0 }]),
    /Unknown/,
  );
  await assert.rejects(sql("select void_cancelled_purchase_bill($1)", [id]), /cancelled/);
  await assert.rejects(post(id, [line(0, 5), line(1, 6)]), /Invalid receipt/);
  assert.equal((await sql("select * from inventory_logs")).length, 0);
  await post(id, [line(0, 7)]);
  assert.deepEqual(await balance(), { received_qty: 47, committed_qty: 53, status: "purchased" });
  await assert.rejects(post(id, [line(0, 7)]), /changed/);
  await assert.rejects(cancel(id), /cancelled/);
  await post(id, [line(0, 53, 7), line(1, 4)]);
  assert.deepEqual(await balance(), { received_qty: 100, committed_qty: 0, status: "received" });
  assert.equal((await post(id, [line(1, 4)])).result.already_posted, true);
  for (const t of ["raw_material_stock", "raw_inventory"])
    assert.deepEqual(
      (await sql("select quantity from " + t + " order by quantity")).map((r) => r.quantity),
      [4, 60],
    );
  assert.equal((await sql("select * from inventory_logs")).length, 3);
  const other = await create(1, null);
  await bill(other, "B");
  await cancel(other);
  const replacement = await create(1, null);
  await assert.rejects(bill(replacement, "B"), /already exists/);
  await sql("update purchase_bills set payment_reference='paid' where purchase_order_id=$1", [
    other,
  ]);
  await assert.rejects(sql("select void_cancelled_purchase_bill($1)", [other]), /eligible/);
  await sql("update purchase_bills set payment_reference=null where purchase_order_id=$1", [other]);
  await sql("select void_cancelled_purchase_bill($1)", [other]);
  await bill(replacement, "B");
  await sql("update users set role='manager'");
  await assert.rejects(create(1, null), /branch/);
  await sql("insert into user_branch_selection values($1,$2)", [user, branch]);
  const manual = await create(1, null);
  await cancel(manual);
  await sql("update users set role='accounts'");
  await assert.rejects(create(2, null), /branch/);
  await assert.rejects(post(replacement, []), /role/);
  console.log("Purchase integration checks passed");
} catch (e) {
  console.error(
    e.message,
    e.where,
    e.position,
    e.query?.slice(Number(e.position) - 90, Number(e.position) + 100),
  );
  process.exitCode = 1;
} finally {
  await db.close();
}
