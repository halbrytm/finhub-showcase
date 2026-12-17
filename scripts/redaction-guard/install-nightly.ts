#!/usr/bin/env node
/**
 * Redaction guard — installer of the nightly job (#263). The owner runs it once in his own Terminal.
 *
 *   node scripts/redaction-guard/install-nightly.ts [--repo <path>] [--dry-run]
 *
 * It prepares everything and prints the one `launchctl` command for the owner to run; it never runs `launchctl`.
 *
 *   - state directory (`FINHUB_REDACTION_STATE_DIR`, default `~/.local/state/finhub`, mode 0700): holds the
 *     private mirror `mirror.git/` (cloned here if absent, left alone if present), the state file
 *     `redaction-nightly.json` (the baseline is written only when no state file exists) and the logs;
 *   - the LaunchAgent plist (`FINHUB_LAUNCH_AGENTS_DIR`, default `~/Library/LaunchAgents`), rewritten on every run.
 *
 * `--repo` (default: the git toplevel of the cwd) is read only for `remote.origin.url` (overridable with
 * `FINHUB_REDACTION_REMOTE_URL`) and to resolve the baseline commit. `--dry-run` prints the plist and the state it
 * would write, and writes nothing anywhere. See nightly.ts for what the installed job does and why it runs from
 * a temp copy extracted from the mirror.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const LABEL = "com.finhub.redaction-nightly";
// The commit that introduced the guard: nothing before it can have been written under it.
const BASELINE_COMMIT = "274e7e3b";
const STABLE_NODE_PATH = "/opt/homebrew/opt/node@24/bin/node";
const ALERT_COULD_NOT_START =
  "FinHub: nocne sprawdzanie strażnika nie mogło wystartować albo przerwało pracę.";
const ALERT_TITLE = "FinHub: strażnik danych";

class InstallFailure extends Error {}

function fail(message: string): never {
  throw new InstallFailure(message);
}

function git(args: readonly string[], cwd?: string): string {
  try {
    return execFileSync("git", [...args], {
      encoding: "utf8",
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return fail(`Polecenie \`git ${args[0] ?? ""}\` nie powiodło się.`);
  }
}

/** POSIX single-quoting: safe for any path. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface Options {
  readonly repo: string | undefined;
  readonly dryRun: boolean;
}

function parseArgs(argv: readonly string[]): Options {
  let repo: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--repo") {
      repo = argv[++i];
      if (!repo) fail("--repo wymaga ścieżki.");
    } else {
      fail(`Nieznany argument: ${arg}. Użycie: install-nightly.ts [--repo <ścieżka>] [--dry-run]`);
    }
  }
  return { repo, dryRun };
}

/** The shell program launchd runs: extract the scanner from the mirror's main into a temp dir, run, clean up. */
function buildOneLiner(nodePath: string, mirrorPath: string): string {
  // The plist's FINHUB_REDACTION_NOTIFY_CMD, when set, replaces the dialog (as it does inside nightly.ts).
  const title = shellQuote(ALERT_TITLE);
  const text = shellQuote(ALERT_COULD_NOT_START);
  const alertCmd =
    `if [ -n "$FINHUB_REDACTION_NOTIFY_CMD" ]; then "$FINHUB_REDACTION_NOTIFY_CMD" ${title} ${text}; ` +
    "else /usr/bin/osascript -e 'on run argv' -e 'display alert (item 1 of argv) message (item 2 of argv)' " +
    `-e 'end run' ${title} ${text}; fi`;
  return [
    // Nothing a tool prints may reach launchd's log: tar, git and node diagnostics carry paths and source lines
    // that nobody can mask. The job's own log is the only record.
    "exec >/dev/null 2>&1",
    "set -o pipefail",
    `could_not_start() { ${alertCmd}; }`,
    't="$(/usr/bin/mktemp -d)" || { could_not_start; exit 1; }',
    `{ GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 /usr/bin/git -C ${shellQuote(mirrorPath)} -c core.hooksPath=/dev/null archive refs/heads/main scripts/redaction-guard | /usr/bin/tar -x -C "$t"; } && [ -f "$t/scripts/redaction-guard/nightly.ts" ] && [ -x ${shellQuote(nodePath)} ] || { /bin/rm -rf "$t"; could_not_start; exit 1; }`,
    `${shellQuote(nodePath)} "$t/scripts/redaction-guard/nightly.ts"`,
    "rc=$?",
    '/bin/rm -rf "$t"',
    // nightly.ts exits 0 (checked) or 3 (handled failure, alerted by itself). Anything else — node's 1 for a
    // crash or syntax error, 126/127, a signal, nightly.ts's own 2 — means the job did not do its work.
    'if [ "$rc" -ne 0 ] && [ "$rc" -ne 3 ]; then could_not_start; fi',
    'exit "$rc"',
  ].join("\n");
}

function buildPlist(args: {
  readonly nodePath: string;
  readonly stateDir: string;
  readonly mirrorPath: string;
}): string {
  // ZDOTDIR points zsh at a directory that holds no startup files, so a `.zshenv` in the owner's home (the one
  // file zsh reads even for `-c`) cannot run before the job. `/bin/zsh -f` would do the same but changes
  // ProgramArguments' shape, which the plist contract fixes as `/bin/zsh -c <one-liner>`.
  const env: Record<string, string> = { FINHUB_REDACTION_STATE_DIR: args.stateDir, ZDOTDIR: "/var/empty" };
  const denylist = process.env["FINHUB_REDACT_LIST"];
  if (denylist) env["FINHUB_REDACT_LIST"] = denylist;
  const notifyCmd = process.env["FINHUB_REDACTION_NOTIFY_CMD"];
  if (notifyCmd) env["FINHUB_REDACTION_NOTIFY_CMD"] = notifyCmd;

  const envXml = Object.entries(env)
    .map(([key, value]) => `    <key>${xmlEscape(key)}</key>\n    <string>${xmlEscape(value)}</string>`)
    .join("\n");
  const launchdLog = join(args.stateDir, "launchd.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-c</string>
    <string>${xmlEscape(buildOneLiner(args.nodePath, args.mirrorPath))}</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>3</integer>
    <key>Minute</key>
    <integer>30</integer>
  </dict>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(launchdLog)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(launchdLog)}</string>
</dict>
</plist>
`;
}

interface CredentialEntry {
  /** The key as git prints it: `credential.helper` or `credential.<url>.helper`. */
  readonly key: string;
  readonly value: string;
}

/**
 * The owner's effective credential helpers, in the order git itself sees them (one `--get-regexp` call, so plain
 * and URL-scoped entries come back interleaved exactly as configured — order matters: an empty value resets the
 * list). System + global config only: git runs from the home directory, so a repository's own, agent-editable
 * `.git/config` contributes nothing. Read with `-z` and kept exactly, an empty-string reset entry included.
 */
function ownerCredentialHelpers(): CredentialEntry[] {
  let output: string;
  try {
    output = execFileSync("git", ["config", "--get-regexp", "-z", "^credential\\.(.+\\.)?helper$"], {
      encoding: "utf8",
      cwd: homedir(),
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    // Exit 1 = no such key. Anything else is a real failure.
    if ((error as { status?: number }).status === 1) return [];
    return fail("Nie udało się odczytać ustawień credential.helper z gita.");
  }
  const records = output.split("\0");
  records.pop(); // text after the last terminator
  return records.map((record) => {
    const newline = record.indexOf("\n");
    return newline === -1
      ? { key: record, value: "" }
      : { key: record.slice(0, newline), value: record.slice(newline + 1) };
  });
}

function quoteConfigValue(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;
}

/** One `[credential]` / `[credential "<url>"]` block per entry, so any interleaving survives. */
function credentialConfigBlock(entry: CredentialEntry): string {
  const subsection = entry.key.slice("credential.".length, entry.key.length - ".helper".length);
  const header =
    entry.key === "credential.helper"
      ? "[credential]"
      : `[credential "${subsection.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`;
  return `${header}\n\thelper = ${quoteConfigValue(entry.value)}\n`;
}

/**
 * Copies the helpers into the mirror's own config: the job runs without any ambient git configuration. Every
 * credential helper key already in the mirror is removed first, then the owner's entries are appended in order.
 */
function copyCredentialHelpers(mirrorPath: string, entries: readonly CredentialEntry[]): void {
  if (entries.length === 0) return;
  const configPath = join(mirrorPath, "config");
  const gitConfig = (args: string[]): string => {
    try {
      return execFileSync("git", ["config", "--file", configPath, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return fail("Nie udało się zapisać ustawień credential.helper w lustrze.");
    }
  };
  const existing = (() => {
    try {
      return execFileSync("git", ["config", "--file", configPath, "--name-only", "--get-regexp", "-z", "^credential\\.(.+\\.)?helper$"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return ""; // exit 1: none
    }
  })();
  for (const key of new Set(existing.split("\0").filter((key) => key.length > 0))) {
    gitConfig(["--unset-all", key]);
  }
  const current = readFileSync(configPath, "utf8");
  writeFileSync(
    configPath,
    `${current}${current.endsWith("\n") || current.length === 0 ? "" : "\n"}${entries.map(credentialConfigBlock).join("")}`,
  );
  // Read it back the way git sees it: same entries, same order, or the install stops.
  const written = gitConfig(["--get-regexp", "-z", "^credential\\.(.+\\.)?helper$"]);
  const expected = entries.map((entry) => `${entry.key}\n${entry.value}\0`).join("");
  if (written !== expected) fail("Zapisane w lustrze ustawienia credential.helper różnią się od oryginału.");
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));

  const nodePath = process.env["FINHUB_NODE_PATH"] || STABLE_NODE_PATH;
  // A versioned Cellar folder is deleted by the next `brew upgrade`; the job would then stop silently.
  if (nodePath.includes("/Cellar/")) {
    fail(`Ścieżka node (${nodePath}) wskazuje folder Cellar, który znika przy brew upgrade. Użyj stałej ścieżki ${STABLE_NODE_PATH}.`);
  }
  if (!existsSync(nodePath)) {
    fail(`Nie ma pliku ${nodePath}. Zainstaluj node@24 (brew install node@24) i uruchom instalator ponownie.`);
  }

  const stateDir = process.env["FINHUB_REDACTION_STATE_DIR"] || join(homedir(), ".local", "state", "finhub");
  const launchAgentsDir = process.env["FINHUB_LAUNCH_AGENTS_DIR"] || join(homedir(), "Library", "LaunchAgents");
  const mirrorPath = join(stateDir, "mirror.git");
  const statePath = join(stateDir, "redaction-nightly.json");
  const plistPath = join(launchAgentsDir, `${LABEL}.plist`);

  const repo = options.repo ?? git(["rev-parse", "--show-toplevel"]);
  const remoteUrl = process.env["FINHUB_REDACTION_REMOTE_URL"] || git(["config", "--get", "remote.origin.url"], repo);
  if (!remoteUrl) fail("Brak adresu zdalnego repozytorium (remote.origin.url).");

  const credentialHelpers = ownerCredentialHelpers();
  const hasState = existsSync(statePath);
  const hasMirror = existsSync(mirrorPath);
  const hadPlist = existsSync(plistPath);

  let baselineState: string | null = null;
  if (!hasState) {
    const baseline = git(["rev-parse", "--verify", "--quiet", `${BASELINE_COMMIT}^{commit}`], repo);
    if (!/^[0-9a-f]{40,64}$/.test(baseline)) fail(`Nie znaleziono commita ${BASELINE_COMMIT} w repozytorium.`);
    baselineState = `${JSON.stringify({ lastScanned: baseline, lastSuccessAt: new Date().toISOString() }, null, 2)}\n`;
  }

  const plist = buildPlist({ nodePath, stateDir, mirrorPath });

  if (options.dryRun) {
    console.log("Tryb --dry-run: nic nie zostało zapisane.\n");
    console.log(`Plik plist (${plistPath}):\n`);
    console.log(plist);
    console.log(
      hasState
        ? `Stan (${statePath}) już istnieje — zostaje bez zmian.`
        : `Stan, który zostałby zapisany (${statePath}):\n${baselineState}`,
    );
    console.log(
      hasMirror
        ? `Lustro (${mirrorPath}) już istnieje — zostaje bez zmian.`
        : `Lustro zostałoby sklonowane do ${mirrorPath} (git clone --mirror).`,
    );
    return;
  }

  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  if (!hasMirror) {
    git(["-c", "core.hooksPath=/dev/null", "clone", "--mirror", remoteUrl, mirrorPath]);
  }
  copyCredentialHelpers(mirrorPath, credentialHelpers);
  if (baselineState !== null) {
    const tmpPath = `${statePath}.tmp-${process.pid}`;
    writeFileSync(tmpPath, baselineState, { mode: 0o600 });
    renameSync(tmpPath, statePath);
  }
  mkdirSync(launchAgentsDir, { recursive: true });
  writeFileSync(plistPath, plist, { mode: 0o644 });

  const uid = process.getuid?.() ?? 501;
  console.log(`Gotowe. Plik plist: ${plistPath}`);
  console.log(hasMirror ? `Lustro (${mirrorPath}) zostało bez zmian.` : `Lustro sklonowane do ${mirrorPath}.`);
  console.log(hasState ? "Stan zostawiony bez zmian." : `Stan początkowy zapisany w ${statePath}.`);
  console.log(`Dziennik strażnika: ${join(stateDir, "redaction-nightly.log")}`);
  console.log("\nUruchom w swoim Terminalu (instalator tego nie robi):");
  if (hadPlist) console.log(`  launchctl bootout gui/${uid} ${shellQuote(plistPath)}`);
  console.log(`  launchctl bootstrap gui/${uid} ${shellQuote(plistPath)}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof InstallFailure ? error.message : "Instalator nie powiódł się z nieoczekiwanym błędem.");
  process.exitCode = 1;
}
