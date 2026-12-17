/** Verifier mutations: copies outside the repository; all SQL installs roll back. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const original = readFileSync(new URL("../../supabase/migrations/20261120100000_warm_ping_experiment.sql", import.meta.url), "utf8");
const dir = mkdtempSync(join(tmpdir(), "finhub-warm-mutations-"));
const cases = [
  ["exclusive-start", "W2: .*Warsaw boundaries", "v_local >= time '06:30:00'", "v_local > time '06:30:00'"],
  ["inclusive-end", "W2: .*Warsaw boundaries", "v_local < time '23:00:00'", "v_local <= time '23:00:00'"],
  ["fixed-CET", "W2: every five-minute", "p_now at time zone 'Europe/Warsaw'", "p_now at time zone 'Etc/GMT-1'"],
  ["no-expiry", "W2: end instant", "and p_now < (timestamp '2026-11-28 00:00:00' at time zone 'Europe/Warsaw')", "and true"],
  ["credential-headers", "W3: one queued GET", "url := v_url,", "url := v_url, headers := jsonb_build_object('apikey', 'INVENTED', 'Authorization', 'Bearer INVENTED', 'X-Finhub-Sync-Trigger', 'INVENTED'),"],
  ["wrong-timeout", "W3: one queued GET", "timeout_milliseconds := 10000", "timeout_milliseconds := 5000"],
  ["app-execute", "W5:", "", "\ngrant execute on function private.trigger_warm_ping(), private.trigger_warm_ping_if_due(timestamptz) to authenticated;\n"],
  ["public-execute", "W5:", "", "\ngrant execute on function private.trigger_warm_ping(), private.trigger_warm_ping_if_due(timestamptz) to public;\n"],
  ["eager-Vault-read", "W3: not-due does not read Vault", "v_local := (p_now", "perform decrypted_secret from vault.decrypted_secrets where name = 'finhub_warm_url';\n  v_local := (p_now"],
  ["no-https-validation", "W4: missing/invalid", "if left(v_url, 8) <> 'https://' then", "if false then"],
  ["wrong-schedule", "W1:", "'*/5 * * * *'", "'*/10 * * * *'"],
  ["extra-table", "W6:", "", "\ncreate table private.warm_unrequested (id integer);\n"],
  ["changed-sync-job", "W6:", "", "\nselect cron.schedule('finhub-sync', '* * * * *', 'select private.trigger_scheduled_sync_if_due();');\n"],
];
let killed = 0;
for (const [name, filter, from, to] of cases) {
  if (from && !original.includes(from)) throw new Error(`mutation target missing: ${name}`);
  // Each detector must pass on the real implementation before its mutant counts.
  execFileSync("npm", ["test", "--", "warm-ping", "-t", filter], { encoding: "utf8", stdio: "pipe" });
  const path = join(dir, `${name}.sql`);
  writeFileSync(path, from ? original.replaceAll(from, to) : original + to);
  try {
    const output = execFileSync("npm", ["test", "--", "warm-ping", "-t", filter], {
      encoding: "utf8", env: { ...process.env, FINHUB_WARM_MUTATION_FILE: path }, stdio: "pipe",
    });
    console.log(`SURVIVED ${name}\n${output}`);
  } catch (error) {
    const output = String(error.stdout ?? "") + String(error.stderr ?? "");
    // Require an assertion failure, not a syntax, connection or collection failure.
    if (!output.includes("AssertionError:")) throw error;
    killed++;
    console.log(`KILLED ${name} — detector ${filter}\n${output}`);
  }
}
console.log(`Mutations caught: ${killed}/${cases.length}. Originals passed every focused detector. Copies: ${dir}`);
if (killed !== cases.length) process.exitCode = 1;
