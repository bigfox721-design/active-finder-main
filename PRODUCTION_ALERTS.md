# Daily production alerts

## Deployment

1. Apply `supabase/migrations/20261230000001_production_alerts.sql` after the existing account and production migrations. Deploy the updated frontend.
2. Add GitHub Actions repository secrets `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for the same Supabase project. Keep the privileged key out of browser variables and source control. Restrict workflow edits to trusted maintainers.
3. Put `.github/workflows/production-alerts.yml` and `scripts/production-alerts.mjs` on the default branch and enable Actions. The schedule requests a Linux runner every ten minutes, including idle periods. Check the repository's Actions allowance. A persistent Node 24 cron host can run the same script with the two environment variables and installed project dependencies instead.
4. In manager Settings, save SMTP credentials and send a test email. Enter up to 20 trusted recipients, set the cutoff in IST, enable notifications and save. Existing browser preferences are ignored. Each manager configures an independent sender and list. Avoid overlapping lists if only one copy is wanted.
5. Check Actions and reload Settings to see recent deliveries. Manual workflow runs process all due jobs and can send real mail.

## Behaviour

The first run after the cutoff checks daily production entries across all branches. A delayed run can catch up within 24 hours. Each recipient receives one plain-text summary of below-target rows, grouped by branch. Products without a daily entry are excluded. A day with no shortfalls is recorded as skipped. Later edits do not reopen a completed check.

Retries read current production figures and credentials. The worker checks that the owner still has the manager role and the recipient is still enabled before claiming work. Failures retry after 10 and 20 minutes, at the next available run. A crashed worker's claim expires after 10 minutes. SMTP acceptance counts as sent. A crash between acceptance and recording can cause a duplicate. Delivery history contains recipient addresses and status, without report bodies or passwords.

## Local integration test

With Node 24, project dependencies and `@electric-sql/pglite` available, run `node scripts/production-alerts.test.mjs`. It uses an isolated database and simulated sender.
