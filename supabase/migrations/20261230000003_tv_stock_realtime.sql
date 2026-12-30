BEGIN;
-- Publish changes only for protected tables. Keep existing reader policies unchanged.
DO $tv$
DECLARE
  source text;
BEGIN
  FOREACH source IN ARRAY ARRAY['inventory','production_entries','stock_entries','products','accessories','accessory_inventory'] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace
        AND c.relname=source AND c.relrowsecurity
        AND NOT has_table_privilege('anon', c.oid, 'SELECT')
    ) THEN
      RAISE EXCEPTION 'Review access to % before enabling live events', source;
    END IF;
    IF NOT EXISTS (
      SELECT FROM pg_publication_tables WHERE pubname='supabase_realtime'
        AND schemaname='public' AND tablename=source
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', source);
    END IF;
  END LOOP;
END $tv$;
COMMIT;
