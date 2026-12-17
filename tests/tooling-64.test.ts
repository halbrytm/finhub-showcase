/** #64 AC1–AC2: command-line credentials are refused and outputs never echo the URL. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DB_URL } from "./rls/support.ts";

const script = process.env.FINHUB_VERIFIER_SEED_SCRIPT_COPY ??
  fileURLToPath(new URL("../scripts/seed-mixed-merchants/index.ts", import.meta.url));
const variable = "FINHUB_SEED_MIXED_MERCHANTS_DB_URL";
const fakePassword = "INVENTED_PASSWORD_64_DO_NOT_LOG";
const unreachable = `postgresql://invented:${fakePassword}@127.0.0.1:1/postgres`;

function invoke(args: string[], url: string | undefined) {
  const env = { ...process.env };
  if (url === undefined) delete env[variable];
  else env[variable] = url;
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8", timeout: 30_000, env,
  });
}
function output(result: ReturnType<typeof invoke>) {
  return `${result.stdout}${result.stderr}`;
}

describe("#64 AC1–AC2 — the seed URL never travels by argv or through output", () => {
  for (const args of [["--db-url", unreachable], [`--db-url=${unreachable}`]]) {
    it(`refuses ${args[0]} with a Polish relocation message and status 1`, () => {
      const result = invoke(args, undefined);
      expect(result.status).toBe(1);
      expect(output(result)).toContain(variable);
      expect(output(result)).toMatch(/Opcja --db-url nie jest już obsługiwana/);
      expect(output(result)).not.toContain(fakePassword);
      expect(output(result)).not.toContain(unreachable);
    });
  }

  it("requires the dedicated variable when stdin is not a TTY", () => {
    const result = invoke([], undefined);
    expect(result.status).toBe(1);
    expect(output(result)).toContain(variable);
  });

  for (const [name, args, url] of [
    ["unknown argument", ["--invented"], unreachable],
    ["malformed URL", [], `not-a-url-${fakePassword}`],
    ["connection failure", [], unreachable],
  ] as const) {
    it(`does not echo the secret on ${name}`, () => {
      const result = invoke([...args], url);
      expect(result.status).toBe(1);
      expect(output(result)).not.toContain(fakePassword);
      expect(output(result)).not.toContain(url);
    });
  }


  it("prompts on a TTY without echoing a typed URL", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, FINHUB_TEST_URL: unreachable };
    delete env[variable];
    // Python's stdlib pty gives the child a genuine terminal; macOS `script`
    // refuses a pipe/socket as its own stdin, so it cannot be this harness.
    const harness = `import os, pty, select, sys, time
pid, master = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], sys.argv[2]])
output = b""
sent = False
end = time.monotonic() + 10
while time.monotonic() < end:
    ready, _, _ = select.select([master], [], [], 0.2)
    if ready:
        try:
            chunk = os.read(master, 4096)
        except OSError:
            break
        if not chunk:
            break
        output += chunk
        if not sent and b"Adres bazy" in output:
            time.sleep(0.1)
            os.write(master, os.environ["FINHUB_TEST_URL"].encode() + b"\\n")
            sent = True
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(output)
`;
    const result = spawnSync("python3", ["-c", harness, process.execPath, script], {
      encoding: "utf8", timeout: 15_000, env,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Adres bazy");
    expect(result.stdout).not.toContain(fakePassword);
    expect(result.stdout).not.toContain(unreachable);
  });

  it("does not echo a local test URL or its password on successful dry run", () => {
    const result = invoke([], DB_URL);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Tryb: próba");
    expect(output(result)).not.toContain(DB_URL);
    expect(output(result)).not.toContain(new URL(DB_URL).password);
  });
});
