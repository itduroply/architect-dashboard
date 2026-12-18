-- Fix after 20261218_enable_rls_unrestricted_tables.sql: the architect app (duroply-architect-dashboard)
-- stopped showing amounts.
--
-- Cause: the architect app does not use Supabase Auth. Login is checked by the edge functions
-- architect-send-otp / architect-verify-otp, and the architect profile is kept only in browser
-- localStorage. Every table call from that app runs as the "anon" role, and the policies in the
-- earlier migration allow only "authenticated" dashboard users.
--
-- This gives anon exactly what the architect app's code uses:
--   SELECT : commission_ledger, leads_master, master_architect, payout_request,
--            product_sku_master, query_support, remittances
--   INSERT : query_support (QueryRaise.jsx, Locations.jsx), payout_request (Remittance.jsx)
-- Anon can no longer UPDATE or DELETE any of these tables, or insert into the other five.
--
-- LIMIT: anon SELECT is not filtered per architect. The database cannot tell which architect is
-- calling, because the app sends no identity. Anyone with the anon key (it is in the public JS
-- bundle) can still read these tables, as before RLS. Closing that needs the architect login
-- to issue a real Supabase session (JWT); then these anon policies can be replaced with
-- "own rows only" policies.
--
-- Rollback: supabase/rollbacks/20261218_rls_allow_architect_app_anon_rollback.sql

begin;

create policy commission_ledger_anon_read  on public.commission_ledger  for select to anon using (true);
create policy leads_master_anon_read       on public.leads_master       for select to anon using (true);
create policy master_architect_anon_read   on public.master_architect   for select to anon using (true);
create policy payout_request_anon_read     on public.payout_request     for select to anon using (true);
create policy product_sku_master_anon_read on public.product_sku_master for select to anon using (true);
create policy query_support_anon_read      on public.query_support      for select to anon using (true);
create policy remittances_anon_read        on public.remittances        for select to anon using (true);

create policy query_support_anon_insert  on public.query_support  for insert to anon with check (true);
create policy payout_request_anon_insert on public.payout_request for insert to anon with check (true);

commit;
