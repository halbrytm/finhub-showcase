"""Verifier mutation harness: ONLY the disposable local budget_b3a_mutation DB.
Prerequisite: schema-only clone (public/auth + extensions and pairing_settings seed).
Never changes repository SQL or the ordinary test DB. Run from repository root.
"""
import os
import re
import subprocess
from pathlib import Path

DB = "budget_b3a_mutation"
SOURCE = Path("supabase/migrations/20261024100000_budget_pins.sql").read_text()
OUT = Path("/tmp/b3a-mutations")
OUT.mkdir(exist_ok=True)
ENV = {**os.environ, "FINHUB_B3A_TEST_DB_URL": f"postgresql://postgres:postgres@127.0.0.1:54322/{DB}"}

def apply(sql):
    subprocess.run(["docker", "exec", "-i", "supabase_db_FinHubClaude", "psql", "-U", "postgres",
                    "-v", "ON_ERROR_STOP=1", "-d", DB], input=sql, text=True, check=True, capture_output=True)

def function(name):
    match = re.search(r"create function public\." + name + r"\([\s\S]*?\n\$\$;", SOURCE)
    if not match:
        raise RuntimeError(name)
    return match.group().replace("create function", "create or replace function", 1)

guard = function("guard_budget_piece")
pin = function("budget_pin")
bulk = function("budget_pin_bulk")
flag = function("budget_flag")
mutations = [
    ("open-pin-select", "alter policy budget_pins_select on public.budget_pins using (true);",
     "alter policy budget_pins_select on public.budget_pins using (public.is_household_member());", "budget-b3a-db", "direct SQL budget_pins"),
    ("trust-member-marker", guard.replace("current_user = v_owner\n    and", "true\n    and"), guard, "budget-b3a-db", "refuses excluded|bad/suggestion"),
    ("forged-stamps", guard.replace("new.pinned_by := auth.uid();", "new.pinned_by := new.pinned_by;").replace("new.pinned_at := now();", "new.pinned_at := new.pinned_at;").replace("new.flagged_by := auth.uid();", "new.flagged_by := new.flagged_by;").replace("new.flagged_at := now();", "new.flagged_at := new.flagged_at;"), guard, "budget-b3a-db", "member direct SQL"),
    ("outside-totals-allowed", re.sub(r"if v_transaction.excluded_from_totals[\s\S]*?then\n      raise exception 'BU014", "if false then\n      raise exception 'BU014", guard), guard, "budget-b3a-db", "refuses excluded|refuses own|refuses paired"),
    ("poza-planem-allowed", guard.replace("if v_side = 'poza_planem' then", "if false then"), guard, "budget-b3a-db", "calendar year side|refuses outside"),
    ("cross-table-check-removed", guard.replace("if exists (select 1 from public.budget_", "if false and exists (select 1 from public.budget_"), guard, "budget-b3a-db", "moves a pin|owner \\+ matching marker"),
    ("pin-does-not-clear-flag", re.sub(r"  delete from public.budget_one_offs as f[\s\S]*?;", "", pin), pin, "budget-b3a-db", "moves a pin;"),
    ("pin-does-not-move", re.sub(r"  delete from public.budget_pins as p[\s\S]*?;", "", pin), pin, "budget-b3a-db", "moves a pin;"),
    ("bulk-wrong-skip-count", bulk.replace("v_skipped := v_skipped + 1;", "v_skipped := v_skipped + 2;"), bulk, "budget-b3a-db", "pins each distinct"),
    ("pin-audit-disabled", "alter table public.budget_pins disable trigger budget_pins_activity_log;", "alter table public.budget_pins enable trigger budget_pins_activity_log;", "budget-b3a-db", "insert/delete logs|member deletes flags"),
    ("transaction-locks-removed", "\n".join(re.sub(r"  perform 1 from public.transactions as t where t.id = [^;]+for no key update;", "", s) for s in [guard,pin,flag]), "\n".join([guard,pin,flag]), "budget-b3a-races", "direct guard pin first"),
]
for name, broken, original, testfile, testname in mutations:
    (OUT / f"{name}.sql").write_text(broken)
    try:
        apply(broken)
        result = subprocess.run(["npm", "test", "--", testfile, "-t", testname], env=ENV, text=True, capture_output=True)
        output = result.stdout + result.stderr
        (OUT / f"{name}.log").write_text(output)
        print(f"{name}: exit={result.returncode}", flush=True)
        print("\n".join(output.splitlines()[-10:]), flush=True)
        if result.returncode == 0:
            raise RuntimeError(f"Mutation survived: {name}")
    finally:
        apply(original)
