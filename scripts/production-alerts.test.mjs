import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { run } from "./production-alerts.mjs";
const { PGlite } = createRequire(import.meta.url)("@electric-sql/pglite");
const db = new PGlite();
const id = "11111111-1111-1111-1111-111111111111";
await db.exec(`
create schema auth;
create role anon; create role authenticated; create role service_role;
create table auth.users(id uuid primary key);
insert into auth.users values('${id}');
create function auth.uid() returns uuid language sql as $$select '${id}'::uuid$$;
create table public.users(id uuid,role text);
insert into public.users values('${id}','manager');
create function public.is_manager() returns boolean language sql as $$select role='manager' from public.users$$;
create table smtp_config(user_id uuid,smtp_email text);
insert into smtp_config values('${id}','sender@example.com');
create table branches(id int,name text);
insert into branches values(1,'North'),(2,'South');
create table products(id int,branch_id int,name text);
insert into products values(1,1,'A'),(2,2,'B'),(3,2,'C');
create table production_entries(product_id int,branch_id int,target_qty int, completed_qty int, entry_date date default (now() at time zone 'Asia/Kolkata')::date);
insert into production_entries values (1,1,12,10),(2,null,5,1),(3,2,5,5);
`);
await db.exec(
  readFileSync(
    new URL("../supabase/migrations/20261230000001_production_alerts.sql", import.meta.url),
    "utf8",
  ),
);
const call = async (name, args = {}) => {
  const values = Object.values(args);
  return (
    await db.query(
      "select public." + name + "(" + values.map((_, i) => "$" + (i + 1)).join(",") + ") as result",
      values,
    )
  ).rows[0].result;
};
const save =
  "select save_production_alerts(true,array['a@example.com','A@example.com','b@example.com'],'00:00')";
await db.exec("update users set role='user'");
await assert.rejects(db.exec(save), /Managers only/);
await db.exec("update users set role='manager'");
await db.exec(save);
const sent = [];
const send = async (_, message) => {
  assert.match(message.text, /North .*Shortfall 2/);
  assert.match(message.text, /South .*Shortfall 4/);
  assert.doesNotMatch(message.text, /C —/);
  sent.push(message.to);
  if (message.to === "b@example.com") throw Error("simulated failure");
};
await assert.rejects(run(call, send), /1 delivery/);
await run(call, send);
assert.deepEqual(sent, ["a@example.com", "b@example.com"]);
for (let i = 0; i < 2; i++) {
  await db.exec("update production_alert_deliveries set due_at=now()");
  await assert.rejects(run(call, send), /1 delivery/);
}
assert.deepEqual(
  (await db.query("select status,attempts from production_alert_deliveries order by recipient"))
    .rows,
  [
    { status: "sent", attempts: 1 },
    { status: "failed", attempts: 3 },
  ],
);
await db.exec(
  "update production_entries set completed_qty=target_qty; select save_production_alerts(true,array['c@example.com'],'00:00')",
);
await run(call, send);
assert.equal(
  (await db.query("select status from production_alert_deliveries where recipient='c@example.com'"))
    .rows[0].status,
  "skipped",
);
await db.exec(`
  update production_alert_settings set configured_on=configured_on-1,check_at='23:59:59.999999',
    recipients=array['late@example.com'],enabled=false;
  select queue_production_alerts();
`);
assert.equal(await call("claim_production_alert"), null);
await db.exec("update production_alert_settings set enabled=true");
await call("queue_production_alerts");
const late = await call("claim_production_alert");
assert.equal(late.job.recipient, "late@example.com");
assert.equal(
  late.job.report_day,
  (await db.query("select ((now() at time zone 'Asia/Kolkata')::date-1)::text as yesterday"))
    .rows[0].yesterday,
);
await db.exec("set role authenticated");
await assert.rejects(call("claim_production_alert"), /permission denied/);
await db.close();
console.log("Production alert integration checks passed");
