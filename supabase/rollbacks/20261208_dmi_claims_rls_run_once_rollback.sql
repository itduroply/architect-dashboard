-- Rollback for 20261208_dmi_claims_rls_run_once.sql.
-- Restores the two dmi_claims policy expressions exactly as they were on 2026-12-08.
alter policy dmi_claims_read on public.dmi_claims
  using (has_any_module('{claims,no-influencer,sheet-gap}'::text[]));

alter policy dmi_claims_write on public.dmi_claims
  using (has_module('claims'::text) and can_write());
