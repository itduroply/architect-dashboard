-- Rollback for 20261218_rls_allow_architect_app_anon.sql.
-- Removes the anon policies. The architect app will again show no data.

begin;

drop policy if exists commission_ledger_anon_read  on public.commission_ledger;
drop policy if exists leads_master_anon_read       on public.leads_master;
drop policy if exists master_architect_anon_read   on public.master_architect;
drop policy if exists payout_request_anon_read     on public.payout_request;
drop policy if exists product_sku_master_anon_read on public.product_sku_master;
drop policy if exists query_support_anon_read      on public.query_support;
drop policy if exists remittances_anon_read        on public.remittances;

drop policy if exists query_support_anon_insert  on public.query_support;
drop policy if exists payout_request_anon_insert on public.payout_request;

commit;
