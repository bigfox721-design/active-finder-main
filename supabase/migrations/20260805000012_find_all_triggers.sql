-- STEP 1: Find ALL triggers that reference inventory_logs
SELECT 
  tgname AS trigger_name,
  relname AS table_name,
  prosrc AS function_body
FROM pg_trigger t
JOIN pg_proc p ON t.tgfoid = p.oid
JOIN pg_class c ON t.tgrelid = c.oid
WHERE p.prosrc LIKE '%inventory_logs%'
  AND NOT t.tgisinternal;

-- STEP 2: Find ALL functions that insert into inventory_logs
SELECT 
  p.proname AS function_name,
  p.prosrc AS function_body
FROM pg_proc p
WHERE p.prosrc LIKE '%inventory_logs%'
  AND p.prokind = 'f';
