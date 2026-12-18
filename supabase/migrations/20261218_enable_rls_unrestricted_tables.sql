-- Enable RLS on the tables that the Supabase table list shows as UNRESTRICTED,
-- using the same module-based pattern as dmi_claims:
--   *_read  : SELECT for users who have any module (sidebar page) that reads the table
--   *_write : ALL (insert/update/delete/upsert) for users who have a module that writes it AND can_write()
-- Each permission function is wrapped in (select ...) so it runs once per query, not once per row
-- (see 20261208_dmi_claims_rls_run_once.sql for why).
--
-- Module lists come from the pages in src/components/pages (see Supabase_Tables_Guide.xlsx):
--   commission_ledger  read: claims, accounts, login-access, no-influencer, commission, dashboard, full, sheet-gap
--                      write: claims, accounts
--   leads_master       read: claims, accounts, no-influencer, dashboard, full, sheet-gap   write: claims
--   master_architect   read: accounts, login-access, pan-architect                         write: pan-architect, login-access
--   payout_request     read: payout, payment-history                                       write: payout
--   product_sku_master read: master, accounts, claims, sheet-gap                           write: master
--   query_support      read: query                                                         write: query
--   remittances        read: payout, payment-history, remittance, accounts, full           write: payout, remittance
--
-- WARNING: payout_request and query_support rows are inserted from outside this dashboard
-- (likely the architect app). If that app uses the anon key or an architect login, these
-- policies block it. service_role (edge functions) bypasses RLS and is not affected.
--
-- Runs in one transaction: if any statement fails, nothing changes.
-- Rollback: supabase/rollbacks/20261218_enable_rls_unrestricted_tables_rollback.sql

begin;

-- commission_ledger
alter table public.commission_ledger enable row level security;
create policy commission_ledger_read on public.commission_ledger
  for select to authenticated
  using ((select public.has_any_module('{claims,accounts,login-access,no-influencer,commission,dashboard,full,sheet-gap}'::text[])));
create policy commission_ledger_write on public.commission_ledger
  for all to authenticated
  using ((select public.has_any_module('{claims,accounts}'::text[])) and (select public.can_write()))
  with check ((select public.has_any_module('{claims,accounts}'::text[])) and (select public.can_write()));

-- leads_master
alter table public.leads_master enable row level security;
create policy leads_master_read on public.leads_master
  for select to authenticated
  using ((select public.has_any_module('{claims,accounts,no-influencer,dashboard,full,sheet-gap}'::text[])));
create policy leads_master_write on public.leads_master
  for all to authenticated
  using ((select public.has_module('claims'::text)) and (select public.can_write()))
  with check ((select public.has_module('claims'::text)) and (select public.can_write()));

-- master_architect
alter table public.master_architect enable row level security;
create policy master_architect_read on public.master_architect
  for select to authenticated
  using ((select public.has_any_module('{accounts,login-access,pan-architect}'::text[])));
create policy master_architect_write on public.master_architect
  for all to authenticated
  using ((select public.has_any_module('{pan-architect,login-access}'::text[])) and (select public.can_write()))
  with check ((select public.has_any_module('{pan-architect,login-access}'::text[])) and (select public.can_write()));

-- payout_request
alter table public.payout_request enable row level security;
create policy payout_request_read on public.payout_request
  for select to authenticated
  using ((select public.has_any_module('{payout,payment-history}'::text[])));
create policy payout_request_write on public.payout_request
  for all to authenticated
  using ((select public.has_module('payout'::text)) and (select public.can_write()))
  with check ((select public.has_module('payout'::text)) and (select public.can_write()));

-- product_sku_master
alter table public.product_sku_master enable row level security;
create policy product_sku_master_read on public.product_sku_master
  for select to authenticated
  using ((select public.has_any_module('{master,accounts,claims,sheet-gap}'::text[])));
create policy product_sku_master_write on public.product_sku_master
  for all to authenticated
  using ((select public.has_module('master'::text)) and (select public.can_write()))
  with check ((select public.has_module('master'::text)) and (select public.can_write()));

-- query_support
alter table public.query_support enable row level security;
create policy query_support_read on public.query_support
  for select to authenticated
  using ((select public.has_module('query'::text)));
create policy query_support_write on public.query_support
  for all to authenticated
  using ((select public.has_module('query'::text)) and (select public.can_write()))
  with check ((select public.has_module('query'::text)) and (select public.can_write()));

-- remittances
alter table public.remittances enable row level security;
create policy remittances_read on public.remittances
  for select to authenticated
  using ((select public.has_any_module('{payout,payment-history,remittance,accounts,full}'::text[])));
create policy remittances_write on public.remittances
  for all to authenticated
  using ((select public.has_any_module('{payout,remittance}'::text[])) and (select public.can_write()))
  with check ((select public.has_any_module('{payout,remittance}'::text[])) and (select public.can_write()));

commit;
