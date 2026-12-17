"""#126 verifier mutation harness, disposable local schema copy only.

Prerequisite: budget_b3b_mutation has auth/public/private schemas, object grants,
pgcrypto/uuid-ossp/pg_trgm/unaccent in extensions, and invented carry/pairing settings.
Copy setup is documented in verification.md. Never touches checkout SQL or postgres DB.
"""
import os
import re
import subprocess
from pathlib import Path

DB = "budget_b3b_mutation"
SOURCE = Path("supabase/migrations/20261024120000_budget_pin_carries.sql").read_text()
OUT = Path("/tmp/finhub-b3b-mutations")
OUT.mkdir(exist_ok=True)
ENV = {**os.environ, "FINHUB_B3B_TEST_DB_URL": f"postgresql://postgres:postgres@127.0.0.1:54322/{DB}"}


def apply(sql):
    subprocess.run(["docker", "exec", "-i", "supabase_db_FinHubClaude", "psql", "-U", "postgres",
                    "-v", "ON_ERROR_STOP=1", "-d", DB], input=sql, text=True, check=True, capture_output=True)


def function(name):
    match = re.search(r"create(?: or replace)? function public\." + name + r"\([\s\S]*?\n\$\$;", SOURCE)
    if not match:
        raise RuntimeError(name)
    return match.group().replace("create function", "create or replace function", 1)


save = function("apply_split_save_request")
pair = function("pair_hold")
amount = function("drop_split_on_amount_change")
expiry = function("budget_drop_stale_hold_marks")
mutations = [
    ("split-leaves-vanished-marks", re.sub(r"  delete from public.budget_(?:pins|one_offs) as [pf][\s\S]*?;", "", save), save, "carries", "AC15"),
    ("split-deletes-survivors", re.sub(r"\n     and not exists \(\n       select 1 from public.transaction_split_parts as s[\s\S]*?\n     \)", "", save), save, "carries", "AC15"),
    ("marks-respect-old-carry-switch", pair.replace("where p.transaction_id = hold_id\n    union all", "where p.transaction_id = hold_id and coalesce(v_carry, false)\n    union all").replace("where f.transaction_id = hold_id\n    order by", "where f.transaction_id = hold_id and coalesce(v_carry, false)\n    order by"), pair, "carries", "AC35.*off"),
    ("mistake-booked-own-part-for-copy", pair.replace("       and coalesce(v_move_parts, false)\n", ""), pair, "carries", "AC35.*own C"),
    ("no-target-collision-check", re.sub(r"    v_target_marked := exists \([\s\S]*?\n    \);", "    v_target_marked := false;", pair), pair, "carries", "target wins|collide"),
    ("no-unconditional-carry-marker", pair.replace("  perform set_config('finhub.pair_hold', booked_id::text, true);\n  for v_mark", "  for v_mark"), pair, "carries", "uncategorised"),
    ("amount-keeps-vanished-flags", amount.replace("  delete from public.budget_one_offs as f where f.transaction_id = new.id and f.part is not null;", ""), amount, "carries", "§8.*amount"),
    ("amount-wrong-log-source", amount.replace("  perform set_config('finhub.source', public.activity_log_source('app'), true);", "  perform set_config('finhub.source', 'hold', true);"), amount, "carries", "§8.*amount 300"),
    ("expiry-inclusive-boundary", expiry.replace("< p_expired_before", "<= p_expired_before"), expiry, "expiry-and-races", "expiry RPC"),
    ("service-can-call-split-trigger", "grant execute on function public.drop_split_on_amount_change() to service_role;", "revoke all on function public.drop_split_on_amount_change() from service_role;", "carries", "grants:"),
]
for testfile, pattern in [("carries", "."), ("expiry-and-races", "expiry RPC|concurrency")]:
    baseline = subprocess.run(["npx", "vitest", "run", f"tests/budget-b3b/{testfile}.test.ts", "-t", pattern],
                              env=ENV, text=True, capture_output=True)
    (OUT / f"baseline-{testfile}.log").write_text(baseline.stdout + baseline.stderr)
    if baseline.returncode:
        raise RuntimeError(f"Unmodified clone baseline failed: {testfile}")
    print(f"Unmodified clone {testfile}: exit=0", flush=True)
for name, broken, original, testfile, testname in mutations:
    if broken == original:
        raise RuntimeError(f"No mutation made: {name}")
    (OUT / f"{name}.sql").write_text(broken)
    try:
        apply(broken)
        result = subprocess.run(["npx", "vitest", "run", f"tests/budget-b3b/{testfile}.test.ts", "-t", testname],
                                env=ENV, text=True, capture_output=True)
        output = result.stdout + result.stderr
        (OUT / f"{name}.log").write_text(output)
        print(f"{name}: exit={result.returncode}", flush=True)
        print("\n".join(line for line in output.splitlines()
                        if "Tests " in line or "Test Files" in line or line.startswith(" FAIL ")
                        or "AssertionError:" in line or "PostgresError:" in line), flush=True)
        if result.returncode == 0:
            raise RuntimeError(f"Mutation survived: {name}")
    finally:
        apply(original)
