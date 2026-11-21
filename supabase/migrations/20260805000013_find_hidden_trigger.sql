-- Find the hidden trigger function
SELECT p.proname AS function_name, p.prosrc AS function_body
FROM pg_proc p
WHERE p.proname = (SELECT p.proname FROM pg_trigger t JOIN pg_proc p ON t.tgfoid = p.oid WHERE t.tgname = 'trg_inventory_log_changes' LIMIT 1);

-- Find the trigger definition
SELECT pg_get_triggerdef(oid) AS trigger_def
FROM pg_trigger WHERE tgname = 'trg_inventory_log_changes';
