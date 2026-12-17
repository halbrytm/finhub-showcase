-- CZĘŚCI step 3.4 (spec .ai/specs/2026-11-09-czesci-card-in-details.md §3, §7, "BREAKING (internal)"): the Podziel screen
-- is gone, and so is its only caller, `performSaveSplit` (src/lib/transakcje/podziel.ts, deleted in this step). The
-- editor in the details saves through `public.save_czesci` (20261109200400), so a member's session no longer has any
-- reason to execute `public.save_split(uuid, uuid, jsonb)`.
--
-- WHAT CHANGES. Execute on `save_split` is revoked from `authenticated`. It was already revoked from public, anon and
-- service_role (20261009110000:264); this states all four again, so the end state does not depend on what ran before.
--
-- WHAT STAYS. The function itself. Dropping `save_split` and `split_save_requests` is later clean-up (spec §3, out of
-- scope here), and `apply_split_save_request` (the BEFORE INSERT trigger that does the work, rewritten in
-- 20261109200200 and 20261109200400 onto the shared validator) is unchanged. No SQL function calls `save_split`; the
-- only callers were the app's Podziel action and tests.
--
-- Forward-only. To give a member the legacy save back, a later migration grants execute again.

revoke all on function public.save_split(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- /cto, 2026-11-09 (known-traps #1, a direct write around the rule): `save_split` only inserts into
-- `split_save_requests`, whose trigger `apply_split_save_request` applies the legacy save. Revoking the function alone
-- left that door open — an authenticated caller could insert the request row directly. The CZĘŚCI editor saves only
-- through `save_czesci`, so the member's insert goes too. The owner (definer writers, tests as `postgres`) is unaffected.
revoke insert on table public.split_save_requests from authenticated;
