-- dmi_claims RLS: evaluate the permission functions once per query instead of once per row.
-- has_any_module / has_module / can_write are SECURITY DEFINER, so Postgres cannot inline them.
-- Called bare in a policy they run for every dmi_claims row, which made the Architect
-- Uncounted Sheets report time out (HTTP 500). Wrapping each call in (select ...) turns it
-- into a one-time InitPlan. Access rules are unchanged.
-- ALTER POLICY ... USING leaves roles, command and any WITH CHECK clause as they are.
-- Rollback: supabase/rollbacks/20261208_dmi_claims_rls_run_once_rollback.sql

alter policy dmi_claims_read on public.dmi_claims
  using ((select public.has_any_module('{claims,no-influencer,sheet-gap}'::text[])));

alter policy dmi_claims_write on public.dmi_claims
  using ((select public.has_module('claims'::text)) and (select public.can_write()));
