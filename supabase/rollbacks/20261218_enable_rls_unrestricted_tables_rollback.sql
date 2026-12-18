-- Rollback for 20261218_enable_rls_unrestricted_tables.sql.
-- Drops the new policies and turns RLS off again, so the 7 tables are UNRESTRICTED as before.

begin;

drop policy if exists commission_ledger_read  on public.commission_ledger;
drop policy if exists commission_ledger_write on public.commission_ledger;
alter table public.commission_ledger disable row level security;

drop policy if exists leads_master_read  on public.leads_master;
drop policy if exists leads_master_write on public.leads_master;
alter table public.leads_master disable row level security;

drop policy if exists master_architect_read  on public.master_architect;
drop policy if exists master_architect_write on public.master_architect;
alter table public.master_architect disable row level security;

drop policy if exists payout_request_read  on public.payout_request;
drop policy if exists payout_request_write on public.payout_request;
alter table public.payout_request disable row level security;

drop policy if exists product_sku_master_read  on public.product_sku_master;
drop policy if exists product_sku_master_write on public.product_sku_master;
alter table public.product_sku_master disable row level security;

drop policy if exists query_support_read  on public.query_support;
drop policy if exists query_support_write on public.query_support;
alter table public.query_support disable row level security;

drop policy if exists remittances_read  on public.remittances;
drop policy if exists remittances_write on public.remittances;
alter table public.remittances disable row level security;

commit;
