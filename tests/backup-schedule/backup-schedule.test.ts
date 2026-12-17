/** Weekly LaunchAgent acceptance tests. All commands that could touch production are stubs. */
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const implementation = process.env.FINHUB_BACKUP_SCHEDULE_ROOT ?? repo;
const script = join(implementation, "scripts/backup-schedule/run-backup.sh");
const installer = join(implementation, "scripts/backup-schedule/install.sh");
const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "finhub-backup-schedule-"));
  roots.push(root);
  const home = join(root, "home with space");
  const bin = join(root, "bin");
  const parent = join(root, "iCloud parent with space");
  const dest = join(parent, "FinHub", "backups");
  const calls = join(root, "calls");
  mkdirSync(home);
  mkdirSync(bin);
  mkdirSync(join(parent, "FinHub"), { recursive: true });
  const stub = (name: string, body: string) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/bash\n${body}\n`);
    chmodSync(path, 0o755);
  };
  stub("node", 'echo node >> "$CALLS"');
  stub("age", 'echo age >> "$CALLS"');
  stub("npm", 'echo "npm:$PWD:$*" >> "$CALLS"; exit "${NPM_EXIT:-0}"');
  stub("docker", 'echo docker >> "$CALLS"; count=$(grep -c "^docker$" "$CALLS"); [ "$count" -ge "${DOCKER_READY_AT:-1}" ]');
  stub("open", 'echo "open:$*" >> "$CALLS"; exit "${OPEN_EXIT:-0}"');
  stub("osascript", 'echo "notification:$*" >> "$CALLS"');
  // Power state is stubbed so the host's own lid and charger never decide a test (2026-12-12).
  stub("ioreg", 'echo "    | |   \\"AppleClamshellState\\" = ${LID_CLOSED:-No}"');
  stub("pmset", 'echo "Now drawing from \'${POWER_SOURCE:-AC Power}\'"');
  stub("caffeinate", 'echo "caffeinate:$1 $2" >> "$CALLS"; shift 2; exec "$@"');
  stub("sleep", 'echo "sleep:$*" >> "$CALLS"');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin`,
    CALLS: calls,
    FINHUB_BACKUP_DIR: dest,
    FINHUB_BACKUP_ORBSTACK_WAIT: "1",
  };
  delete env.BASH_ENV;
  delete env.FINHUB_BACKUP_DB_URL;
  return { root, home, bin, parent, dest, calls, env, stub };
}

function run(f: ReturnType<typeof fixture>, env: Record<string, string | undefined> = {}, path = script) {
  return spawnSync("/bin/bash", [path], {
    cwd: f.root,
    env: { ...f.env, ...env },
    encoding: "utf8",
    timeout: 10000,
  });
}

function calls(f: ReturnType<typeof fixture>) {
  return existsSync(f.calls) ? readFileSync(f.calls, "utf8").trim().split("\n") : [];
}

function backupCalls(f: ReturnType<typeof fixture>) {
  return calls(f).filter((line) => line.startsWith("npm:"));
}

function touchHoursAgo(path: string, hours: number) {
  const date = new Date(Date.now() - hours * 3600_000);
  const two = (value: number) => String(value).padStart(2, "0");
  const stamp = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}${two(date.getHours())}${two(date.getMinutes())}.${two(date.getSeconds())}`;
  const result = spawnSync("/usr/bin/touch", ["-t", stamp, path], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}

function notifications(f: ReturnType<typeof fixture>) {
  return calls(f).filter((line) => line.startsWith("notification:"));
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("backup schedule plist", () => {
  it("renders a lintable user LaunchAgent with the required local time, paths and no secret", () => {
    const f = fixture();
    const output = join(f.root, "rendered.plist");
    const result = spawnSync("/bin/bash", [installer, "--render", output], {
      cwd: f.root,
      env: { ...f.env, FINHUB_BACKUP_DB_URL: "invented-db-url-not-a-secret" },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    const lint = spawnSync("/usr/bin/plutil", ["-lint", output], { encoding: "utf8" });
    expect(lint.status, lint.stdout + lint.stderr).toBe(0);
    const parsed = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", output], { encoding: "utf8" });
    expect(parsed.status, parsed.stderr).toBe(0);
    const plist = JSON.parse(parsed.stdout) as {
      Label: string;
      RunAtLoad: boolean;
      StartCalendarInterval: Record<string, number>;
      ProgramArguments: string[];
      WorkingDirectory: string;
      EnvironmentVariables: Record<string, string>;
      StandardOutPath: string;
      StandardErrorPath: string;
    };
    expect(plist.Label).toBe("com.finhub.backup");
    expect(plist.RunAtLoad).toBe(true);
    expect(plist.StartCalendarInterval).toEqual({ Minute: 0 }); // hourly; weekly gate in run-backup.sh
    expect(JSON.stringify(plist)).not.toMatch(/Weekday|FINHUB_BACKUP_DB_URL|PRIVATE_KEY|PASSWORD|TOKEN/);
    expect(JSON.stringify(plist)).not.toContain("invented-db-url-not-a-secret");
    expect(plist.ProgramArguments).toEqual(["/bin/bash", join(implementation, "scripts/backup-schedule/run-backup.sh")]);
    expect(plist.WorkingDirectory).toBe(implementation.replace(/\/$/, ""));
    expect(plist.EnvironmentVariables.FINHUB_BACKUP_DIR).toBe(f.dest);
    expect(Object.keys(plist.EnvironmentVariables).sort()).toEqual(["FINHUB_BACKUP_DIR", "HOME", "PATH"]);
    expect(plist.EnvironmentVariables.HOME).toBe(f.home);
    expect(plist.EnvironmentVariables.PATH).toContain("/opt/homebrew/opt/node@24/bin");
    const log = join(f.home, "Library/Logs/finhub-backup.log");
    expect(plist.StandardOutPath).toBe(log);
    expect(plist.StandardErrorPath).toBe(log);
    expect(readdirSync(f.home)).toEqual([]); // --render must not install or create the destination.
    expect(existsSync(f.dest)).toBe(false);
    expect(calls(f)).toEqual([]); // No launchctl, backup, or external command stub was called.
  });
});

describe("backup wrapper with isolated HOME and command stubs", () => {
  it("runs npm run backup exactly once from the repository root, without notification", () => {
    const f = fixture();
    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toEqual([`npm:${implementation.replace(/\/$/, "")}:run backup`]);
    expect(notifications(f)).toEqual([]);
    expect(existsSync(f.dest)).toBe(true);
  });

  it("notifies once in Polish and exits 1 when npm fails twice", () => {
    const f = fixture();
    const result = run(f, { NPM_EXIT: "17" });
    expect(result.status).toBe(1);
    expect(backupCalls(f)).toHaveLength(2);
    expect(calls(f)).toContain("sleep:120");
    expect(notifications(f)).toHaveLength(1);
    expect(notifications(f)[0]).toContain("Kopia zapasowa FinHub nie powiodła się");
    expect(result.stdout).toContain("BŁĄD");
  });

  it("runs the backup under caffeinate -i -s", () => {
    const f = fixture();
    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const lines = calls(f);
    expect(lines.indexOf("caffeinate:-i -s")).toBeGreaterThanOrEqual(0);
    expect(lines.indexOf("caffeinate:-i -s")).toBeLessThan(lines.findIndex((x) => x.startsWith("npm:")));
  });

  it("retries once and succeeds without a notification when only the first attempt fails", () => {
    const f = fixture();
    f.stub("npm", 'echo "npm:$PWD:$*" >> "$CALLS"; [ "$(grep -c "^npm:" "$CALLS")" -ge 2 ]');
    const result = run(f, { FINHUB_BACKUP_RETRY_WAIT: "5" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toHaveLength(2);
    expect(calls(f)).toContain("sleep:5");
    expect(notifications(f)).toEqual([]);
    expect(result.stdout).toContain("druga próba");
  });

  it("skips without notification when the lid is closed on battery, before Docker or npm", () => {
    const f = fixture();
    const result = run(f, { LID_CLOSED: "Yes", POWER_SOURCE: "Battery Power" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("Pokrywa zamknięta");
    expect(calls(f).filter((x) => x === "docker" || x.startsWith("open:") || x.startsWith("npm:"))).toEqual([]);
    expect(notifications(f)).toEqual([]);
  });

  it("runs with the lid closed on AC power, and with the lid open on battery", () => {
    for (const env of [{ LID_CLOSED: "Yes", POWER_SOURCE: "AC Power" }, { LID_CLOSED: "No", POWER_SOURCE: "Battery Power" }]) {
      const f = fixture();
      const result = run(f, env);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(backupCalls(f)).toHaveLength(1);
    }
  });

  it("does not retry when the lid was closed on battery during the first attempt", () => {
    const f = fixture();
    // The first npm call closes the lid (on battery) and fails.
    f.stub("npm", 'echo "npm:$PWD:$*" >> "$CALLS"; touch "$CALLS.lid"; exit 17');
    f.stub("ioreg", '[ -e "$CALLS.lid" ] && s=Yes || s=No; echo "\\"AppleClamshellState\\" = $s"');
    const result = run(f, { POWER_SOURCE: "Battery Power" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toHaveLength(1);
    expect(notifications(f)).toEqual([]);
  });

  it("starts OrbStack when Docker is down and proceeds if it answers during the wait", () => {
    const f = fixture();
    const result = run(f, { DOCKER_READY_AT: "2" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(calls(f).filter((x) => x === "docker")).toHaveLength(2);
    expect(calls(f).filter((x) => x === "open:-a OrbStack")).toHaveLength(1);
    expect(backupCalls(f)).toHaveLength(1);
  });

  it("fails after the configured short wait if Docker never answers", () => {
    const f = fixture();
    const result = run(f, { DOCKER_READY_AT: "999" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("OrbStack nie odpowiedział");
    expect(calls(f).filter((x) => x === "open:-a OrbStack")).toHaveLength(1);
    expect(backupCalls(f)).toEqual([]);
    expect(notifications(f)).toHaveLength(1);
  });

  it("does not invoke npm when OrbStack itself cannot be opened", () => {
    const f = fixture();
    const result = run(f, { DOCKER_READY_AT: "999", OPEN_EXIT: "1" });
    expect(result.status).toBe(1);
    expect(backupCalls(f)).toEqual([]);
    expect(notifications(f)).toHaveLength(1);
  });

  it("fails before npm if the destination parent is absent", () => {
    const f = fixture();
    rmSync(f.parent, { recursive: true });
    const result = run(f);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Katalog nadrzędny");
    expect(backupCalls(f)).toEqual([]);
    expect(notifications(f)).toHaveLength(1);
    expect(existsSync(f.dest)).toBe(false);
  });

  it("reports missing age or node before npm", () => {
    for (const name of ["age", "node"]) {
      const f = fixture();
      // BASH_ENV simulates an absent executable even if Homebrew is installed on the test host.
      const bashEnv = join(f.root, "bash-env");
      writeFileSync(bashEnv, `command() { if [ "$1" = -v ] && [ "$2" = ${name} ]; then return 1; fi; builtin command "$@"; }\n`);
      const result = run(f, { BASH_ENV: bashEnv });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`Nie znaleziono ${name}`);
      expect(backupCalls(f)).toEqual([]);
      expect(notifications(f)).toHaveLength(1);
    }
  });

  it("skips a backup younger than six days, regardless of unrelated files", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const recent = join(f.dest, "invented.sql.gz.age");
    writeFileSync(recent, "invented");
    writeFileSync(join(f.dest, "unrelated.txt"), "invented");
    const date = new Date(Date.now() - 5 * 86400_000);
    utimesSync(recent, date, date);
    const result = run(f);
    expect(result.status).toBe(0);
    expect(backupCalls(f)).toEqual([]);
    expect(notifications(f)).toEqual([]);
  });

  it("does not touch Docker or start OrbStack when no backup is due (Docker on demand, 2026-11-13)", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    writeFileSync(join(f.dest, "invented.sql.gz.age"), "invented");
    const result = run(f, { DOCKER_READY_AT: "999" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(calls(f).filter((x) => x === "docker" || x.startsWith("open:"))).toEqual([]);
  });

  it("runs when the newest matching backup is six days old or older", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const old = join(f.dest, "invented.sql.gz.age");
    writeFileSync(old, "invented");
    const date = new Date(Date.now() - 6 * 86400_000 - 60_000);
    utimesSync(old, date, date);
    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toHaveLength(1);
  });

  it("does not mistake a fresh file with a different extension for an encrypted backup", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    writeFileSync(join(f.dest, "invented.sql.gz"), "invented");
    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toHaveLength(1);
  });

  it("MIN_AGE_DAYS=0 forces a run despite a fresh encrypted backup", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    writeFileSync(join(f.dest, "invented.sql.gz.age"), "invented");
    const result = run(f, { FINHUB_BACKUP_MIN_AGE_DAYS: "0" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toHaveLength(1);
  });
});

describe("interrupted weekly backup files", () => {
  it("runs with only a fresh temporary encrypted file and leaves it in place", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const temp = join(f.dest, ".tmp-invented.sql.gz.age");
    writeFileSync(temp, "invented");
    touchHoursAgo(temp, 1);

    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toHaveLength(1);
    expect(existsSync(temp)).toBe(true);
  });

  it("deletes a two-day-old temp but not a one-hour-old temp or a seven-day-old real backup", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const staleTemp = join(f.dest, ".tmp-old.sql.gz.age");
    const freshTemp = join(f.dest, ".tmp-new.sql.gz.age");
    const oldBackup = join(f.dest, "invented.sql.gz.age");
    for (const path of [staleTemp, freshTemp, oldBackup]) writeFileSync(path, "invented");
    touchHoursAgo(staleTemp, 48);
    touchHoursAgo(freshTemp, 1);
    touchHoursAgo(oldBackup, 168);

    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(staleTemp)).toBe(false);
    expect(existsSync(freshTemp)).toBe(true);
    expect(existsSync(oldBackup)).toBe(true);
    expect(backupCalls(f)).toHaveLength(1);
  });

  it("keeps a one-day-old real backup and skips the run", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const backup = join(f.dest, "invented.sql.gz.age");
    writeFileSync(backup, "invented");
    touchHoursAgo(backup, 24);

    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(backup)).toBe(true);
    expect(backupCalls(f)).toEqual([]);
  });

  it("cleans up an old temp even when a recent real backup makes the run unnecessary", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const staleTemp = join(f.dest, ".tmp-orphan.sql.gz.age");
    const recentBackup = join(f.dest, "invented.sql.gz.age");
    writeFileSync(staleTemp, "invented");
    writeFileSync(recentBackup, "invented");
    touchHoursAgo(staleTemp, 48);
    touchHoursAgo(recentBackup, 24);

    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(staleTemp)).toBe(false);
    expect(existsSync(recentBackup)).toBe(true);
    expect(backupCalls(f)).toEqual([]);
  });

  it("honours the configured minimum age for real backups", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const backup = join(f.dest, "invented.sql.gz.age");
    writeFileSync(backup, "invented");
    touchHoursAgo(backup, 48);

    const result = run(f, { FINHUB_BACKUP_MIN_AGE_DAYS: "3" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(backup)).toBe(true);
    expect(backupCalls(f)).toEqual([]);
  });

  it("ignores an uppercase temporary identifier and a temp file without the encrypted suffix", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const uppercase = join(f.dest, ".tmp-ABCDEF.sql.gz.age");
    const noSuffix = join(f.dest, ".tmp-incomplete");
    writeFileSync(uppercase, "invented");
    writeFileSync(noSuffix, "invented");
    touchHoursAgo(noSuffix, 48);

    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(backupCalls(f)).toHaveLength(1);
    expect(existsSync(uppercase)).toBe(true);
    expect(existsSync(noSuffix)).toBe(true);
  });

  it("leaves a temp-looking subdirectory alone and still runs", () => {
    const f = fixture();
    mkdirSync(f.dest, { recursive: true });
    const directory = join(f.dest, ".tmp-x.sql.gz.age");
    mkdirSync(directory);
    touchHoursAgo(directory, 48);

    const result = run(f);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(directory)).toBe(true);
    expect(backupCalls(f)).toHaveLength(1);
  });
});
