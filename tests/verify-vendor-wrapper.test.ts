/**
 * H4-H6 — explicit, role-aware verifier vendor selection
 * (scripts/verify/verify.sh).
 *
 * Fake `codex` and `claude` executables stand first on PATH and record every
 * argument and every byte of stdin they receive. No network call, no real
 * Codex or Claude session. The brief and the pre-existing verdict (where one
 * is set up) are invented text in a throwaway directory outside the repo;
 * verify.sh does not restrict a brief to the repository, unlike
 * implement.sh.
 */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const VERIFY_SCRIPT = join(REPO_ROOT, "scripts/verify/verify.sh");
const CONTRACT_PATH = join(REPO_ROOT, ".ai/review/verifier-contract.md");
const CONTRACT_TEXT = readFileSync(CONTRACT_PATH, "utf8");
const CONTRACT_AS_ARGUMENT = CONTRACT_TEXT.replace(/\n+$/, "");
const PACKAGE_JSON = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const PASSING_VERDICT_TEXT =
  "## Verdict\n\nEverything checked out.\n\nDoes this step meet its criteria, yes or no. Yes.\n";
// Only record these invented routing values, never the child's whole environment.
const ROUTING_VARIABLES = [
  "FINHUB_CTO_VENDOR", "FINHUB_VERIFIER_VENDOR", "FINHUB_ALLOW_SAME_MODEL_ROLES",
  "FINHUB_CLAUDE_VERIFIER_MODEL", "FINHUB_CLAUDE_VERIFIER_EFFORT",
  "FINHUB_CODEX_VERIFIER_MODEL", "FINHUB_CODEX_VERIFIER_EFFORT",
] as const;

interface CommandRecord {
  readonly program: string;
  readonly args: string[];
  readonly stdin: string;
  readonly routingEnv: Record<string, string>;
  readonly unrelatedEnv: string | undefined;
}

interface Fixture {
  readonly root: string;
  readonly home: string;
  readonly binDir: string;
  readonly commandLog: string;
  readonly briefPath: string;
  readonly verdictPath: string;
}

const fixtureRoots: string[] = [];

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(label: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), `finhub-verify-wrapper-${label}-`));
  fixtureRoots.push(root);
  const briefPath = join(root, "brief.md");
  writeFileSync(briefPath, `# Invented brief for ${label}\n\nCheck the invented thing.\n`);
  const found: Fixture = {
    root,
    home: join(root, "home"),
    binDir: join(root, "bin"),
    commandLog: join(root, "commands.jsonl"),
    briefPath,
    verdictPath: join(root, "brief.verdict.md"),
  };
  mkdirSync(found.home, { recursive: true });
  mkdirSync(found.binDir, { recursive: true });
  installFakeVendor(found, "codex");
  installFakeVendor(found, "claude");
  return found;
}

function installFakeVendor(found: Fixture, vendor: "codex" | "claude"): void {
  const path = join(found.binDir, vendor);
  const modeEnv = vendor === "codex" ? "FINHUB_TEST_CODEX_MODE" : "FINHUB_TEST_CLAUDE_MODE";
  const exitEnv = vendor === "codex" ? "FINHUB_TEST_CODEX_EXIT" : "FINHUB_TEST_CLAUDE_EXIT";
  const textEnv = vendor === "codex" ? "FINHUB_TEST_CODEX_TEXT" : "FINHUB_TEST_CLAUDE_TEXT";
  const writer =
    vendor === "codex"
      ? `
const outIndex = args.indexOf("-o");
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;
if (mode !== "no-output" && outFile) fs.writeFileSync(outFile, text);
`
      : `
if (mode !== "no-output") process.stdout.write(text);
`;
  writeFileSync(
    path,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
const routingEnv = Object.fromEntries(${JSON.stringify(ROUTING_VARIABLES)}
  .filter((name) => Object.hasOwn(process.env, name)).map((name) => [name, process.env[name]]));
fs.appendFileSync(process.env.FINHUB_TEST_COMMAND_LOG, JSON.stringify({
  program: "${vendor}", args, stdin, routingEnv, unrelatedEnv: process.env.FINHUB_TEST_UNRELATED,
}) + "\\n");
const mode = process.env.${modeEnv} || "pass";
const exitCode = Number(process.env.${exitEnv} || "0");
const text = process.env.${textEnv} || ${JSON.stringify(PASSING_VERDICT_TEXT)};
${writer}
process.exit(exitCode);
`,
  );
  chmodSync(path, 0o755);
}

// #38: the routing variables of the session running the suite must not reach the wrapper; each test sets its own.
const SESSION_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !(ROUTING_VARIABLES as readonly string[]).includes(name)),
) as NodeJS.ProcessEnv;

function runVerify(found: Fixture, env: Record<string, string | undefined> = {}): SpawnSyncReturns<string> {
  return spawnSync("bash", [VERIFY_SCRIPT, found.briefPath], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...SESSION_ENV,
      HOME: found.home,
      PATH: `${found.binDir}:${process.env["PATH"] ?? ""}`,
      FINHUB_TEST_COMMAND_LOG: found.commandLog,
      FINHUB_SKIP_PREFLIGHT: "1", // Fake vendors only; preflight has its own isolated suite.
      ...env,
    },
  });
}

function output(result: SpawnSyncReturns<string>): string {
  return `${result.stdout}${result.stderr}`;
}

function readCommands(found: Fixture): CommandRecord[] {
  if (!existsSync(found.commandLog)) return [];
  return readFileSync(found.commandLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CommandRecord);
}

function programsInvoked(found: Fixture): string[] {
  return readCommands(found).map((c) => c.program);
}

describe("H4 — CTO vendor is required, the opposite vendor is the default, same-vendor needs an explicit override", () => {
  it("refuses to run at all when FINHUB_CTO_VENDOR is unset", () => {
    const found = fixture("missing-cto");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: undefined });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("FINHUB_CTO_VENDOR must be set");
    expect(programsInvoked(found)).toEqual([]);
    expect(existsSync(found.verdictPath)).toBe(false);
  });

  it("defaults to the Claude verifier when the CTO vendor is Codex", () => {
    const found = fixture("cto-codex");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "codex" });

    expect(result.status).toBe(0);
    expect(programsInvoked(found)).toEqual(["claude"]);
    expect(readFileSync(found.verdictPath, "utf8")).toBe(PASSING_VERDICT_TEXT);
  });

  it("defaults to the Codex verifier when the CTO vendor is Claude", () => {
    const found = fixture("cto-claude");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "claude" });

    expect(result.status).toBe(0);
    expect(programsInvoked(found)).toEqual(["codex"]);
    const call = readCommands(found)[0];
    expect(call?.args[(call?.args ?? []).indexOf("-m") + 1]).toBe("gpt-6.1-sol");
    // Effort is pinned by the wrapper, not inherited from the owner's ~/.codex/config.toml.
    expect(call?.args).toContain('model_reasoning_effort="high"');
    expect(readFileSync(found.verdictPath, "utf8")).toBe(PASSING_VERDICT_TEXT);
  });

  it("refuses the same vendor for CTO and verifier without the explicit override", () => {
    const found = fixture("same-vendor-refused");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "codex", FINHUB_VERIFIER_VENDOR: "codex" });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("FINHUB_ALLOW_SAME_MODEL_ROLES");
    expect(programsInvoked(found)).toEqual([]);
    expect(existsSync(found.verdictPath)).toBe(false);
  });

  it("allows the same vendor for CTO and verifier once FINHUB_ALLOW_SAME_MODEL_ROLES=1 is set", () => {
    const found = fixture("same-vendor-allowed");

    const result = runVerify(found, {
      FINHUB_CTO_VENDOR: "codex",
      FINHUB_VERIFIER_VENDOR: "codex",
      FINHUB_ALLOW_SAME_MODEL_ROLES: "1",
    });

    expect(result.status).toBe(0);
    expect(programsInvoked(found)).toEqual(["codex"]);
  });

  it("rejects an unsupported CTO vendor rather than silently defaulting", () => {
    const found = fixture("bad-cto-vendor");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "gpt" });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("Unsupported FINHUB_CTO_VENDOR");
    expect(programsInvoked(found)).toEqual([]);
  });

  it("rejects an unsupported verifier vendor rather than silently defaulting", () => {
    const found = fixture("bad-verifier-vendor");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "codex", FINHUB_VERIFIER_VENDOR: "gemini" });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("Unsupported FINHUB_VERIFIER_VENDOR");
    expect(programsInvoked(found)).toEqual([]);
  });
});

describe("H5 — both verifier branches start fresh context", () => {
  for (const vendor of ["codex", "claude"] as const) {
    for (const sameVendor of [false, true]) {
      it(`${vendor} child receives no routing variables (${sameVendor ? "same-vendor override" : "opposite vendor"})`, () => {
        const found = fixture(`routing-${vendor}-${sameVendor}`);
        const result = runVerify(found, {
          FINHUB_CTO_VENDOR: sameVendor ? vendor : vendor === "codex" ? "claude" : "codex",
          FINHUB_VERIFIER_VENDOR: vendor,
          FINHUB_ALLOW_SAME_MODEL_ROLES: "1",
          FINHUB_CLAUDE_VERIFIER_MODEL: "invented-claude-model",
          FINHUB_CLAUDE_VERIFIER_EFFORT: "max",
          FINHUB_CODEX_VERIFIER_MODEL: "gpt-6-luna",
          FINHUB_CODEX_VERIFIER_EFFORT: "medium",
          FINHUB_TEST_UNRELATED: "invented-preserved-value",
        });
        expect(result.status, output(result)).toBe(0);
        expect(programsInvoked(found)).toEqual([vendor]);
        const call = readCommands(found)[0]!;
        // Absence, not merely an empty string: env -u must remove every key.
        expect(call.routingEnv).toEqual({});
        expect(call.unrelatedEnv).toBe("invented-preserved-value");
        // Sanitising the environment must not discard the parent's model/effort selection.
        if (vendor === "codex") {
          expect(call.args[call.args.indexOf("-m") + 1]).toBe("gpt-6-luna");
          expect(call.args).toContain('model_reasoning_effort="medium"');
        } else {
          expect(call.args[call.args.indexOf("--model") + 1]).toBe("invented-claude-model");
          expect(call.args[call.args.indexOf("--effort") + 1]).toBe("max");
        }
      });
    }
  }

  it("selects an explicit GPT-6 Luna verifier without changing the fresh Codex session", () => {
    const found = fixture("codex-luna");

    const result = runVerify(found, {
      FINHUB_CTO_VENDOR: "claude",
      FINHUB_CODEX_VERIFIER_MODEL: "gpt-6-luna",
    });
    const call = readCommands(found)[0];

    expect(result.status).toBe(0);
    expect(call?.args).toContain("-m");
    expect(call?.args[(call?.args ?? []).indexOf("-m") + 1]).toBe("gpt-6-luna");
    expect(call?.args).not.toContain("resume");
  });

  it("rejects an unsupported Codex model before invoking a verifier", () => {
    const found = fixture("codex-unknown-model");

    const result = runVerify(found, {
      FINHUB_CTO_VENDOR: "claude",
      FINHUB_CODEX_VERIFIER_MODEL: "unknown-model",
    });

    expect(result.status).not.toBe(0);
    expect(programsInvoked(found)).toEqual([]);
  });

  it("refuses GPT-6 Astra, which the owner excluded from every role (2026-10-08)", () => {
    const found = fixture("codex-astra");

    const result = runVerify(found, {
      FINHUB_CTO_VENDOR: "claude",
      FINHUB_CODEX_VERIFIER_MODEL: "gpt-6-astra",
    });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("Unsupported FINHUB_CODEX_VERIFIER_MODEL");
    expect(programsInvoked(found)).toEqual([]);
  });

  it("the Codex branch never resumes or forks a thread, and gets the contract and brief exactly as the system/user split", () => {
    const found = fixture("codex-fresh");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "claude" });
    const call = readCommands(found)[0];

    expect(result.status).toBe(0);
    expect(call?.program).toBe("codex");
    expect(call?.args[0]).toBe("exec");
    expect(call?.args).not.toContain("resume");
    expect(call?.args).not.toContain("fork");
    expect(call?.args).not.toContain("--resume");
    expect(call?.args).not.toContain("-r");
    expect(call?.args).not.toContain("--continue");
    const instructionsArg = (call?.args ?? []).find((a) => a.startsWith("instructions="));
    expect(instructionsArg).toBe(`instructions=${CONTRACT_AS_ARGUMENT}`);
    expect(call?.stdin).toBe(readFileSync(found.briefPath, "utf8"));
  });

  it("the Claude branch disables session persistence and inherited custom context", () => {
    const found = fixture("claude-fresh");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "codex" });
    const call = readCommands(found)[0];

    expect(result.status).toBe(0);
    expect(call?.program).toBe("claude");
    expect(call?.args).toContain("--no-session-persistence");
    expect(call?.args).toContain("--safe-mode");
    expect(call?.args).toContain("--restricted");
    expect(call?.args[(call?.args ?? []).indexOf("--model") + 1]).toBe("claude-opus-5-5");
    expect(call?.args[(call?.args ?? []).indexOf("--effort") + 1]).toBe("high");
    expect(call?.args).not.toContain("--resume");
    expect(call?.args).not.toContain("-r");
    expect(call?.args).not.toContain("--continue");
    expect(call?.args).not.toContain("-c");
    const systemPromptIndex = (call?.args ?? []).indexOf("--system-prompt");
    expect(systemPromptIndex).toBeGreaterThanOrEqual(0);
    expect(call?.args[systemPromptIndex + 1]).toBe(CONTRACT_AS_ARGUMENT);
    expect(call?.stdin).toBe(readFileSync(found.briefPath, "utf8"));
  });
});

describe("H6 — npm run verify stays the entry point", () => {
  it("package.json still runs this wrapper through npm run verify", () => {
    expect(PACKAGE_JSON.scripts["verify"]).toBe("bash scripts/verify/verify.sh");
  });

});

describe("Adversarial", () => {
  it("does not mistake a failed verifier run for a fresh verdict: a prior verdict survives untouched", () => {
    const found = fixture("stale-on-failure");
    writeFileSync(found.verdictPath, "STALE VERDICT — must not be overwritten\n");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "codex", FINHUB_TEST_CLAUDE_EXIT: "3" });

    expect(result.status).not.toBe(0);
    expect(readFileSync(found.verdictPath, "utf8")).toBe("STALE VERDICT — must not be overwritten\n");
    expect(existsSync(`${found.verdictPath}.tmp`)).toBe(false);
  });

  it("does not mistake verifier output missing the contract's final decision for a verdict", () => {
    const found = fixture("no-decision");
    writeFileSync(found.verdictPath, "STALE VERDICT — must not be overwritten\n");

    const result = runVerify(found, {
      FINHUB_CTO_VENDOR: "codex",
      FINHUB_TEST_CLAUDE_TEXT: "Some notes, but no final decision line at all.\n",
    });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("refusing the verdict");
    expect(readFileSync(found.verdictPath, "utf8")).toBe("STALE VERDICT — must not be overwritten\n");
    expect(existsSync(`${found.verdictPath}.tmp`)).toBe(false);
  });

  // #263, 2026-11-11: two Codex verdicts ended in a bare `no` line, the contract's "one line: yes or no", and the
  // wrapper refused both; /cto filed them by hand.
  it.each([
    ["a bare no without a trailing newline", "Findings in a table.\n\nno"],
    ["a bare no with a newline and trailing blank lines", "Findings.\n\nno\n\n"],
    ["a bold Yes with a full stop", "All criteria checked.\n\n**Yes.**\n"],
    ["a bare Polish nie", "Wyniki.\n\nnie\n"],
  ])("accepts a final decision line that is %s", (_label, text) => {
    const found = fixture("bare-decision");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "claude", FINHUB_TEST_CODEX_TEXT: text });

    expect(output(result)).not.toContain("refusing the verdict");
    expect(result.status).toBe(0);
    expect(readFileSync(found.verdictPath, "utf8")).toBe(text);
  });

  it.each([
    ["a sentence ending in no", "Notes.\n\nI cannot tell, so maybe no\n"],
    ["a decision word before more text", "no\n\nMore notes after the word.\n"],
  ])("still refuses output whose last line is %s", (_label, text) => {
    const found = fixture("not-a-decision");

    const result = runVerify(found, { FINHUB_CTO_VENDOR: "claude", FINHUB_TEST_CODEX_TEXT: text });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("refusing the verdict");
    expect(existsSync(found.verdictPath)).toBe(false);
  });

  it("fails when the brief does not exist, without inventing a verdict", () => {
    const found = fixture("missing-brief");
    const missing = join(found.root, "does-not-exist.md");

    const result = runVerify({ ...found, briefPath: missing }, { FINHUB_CTO_VENDOR: "codex" });

    expect(result.status).not.toBe(0);
    expect(output(result)).toContain("No such brief");
    expect(programsInvoked(found)).toEqual([]);
  });
});

describe("#64 AC3–AC5 — Claude's explicit permission arguments", () => {
  it("does not auto-approve unlisted Bash filesystem commands through the permission mode", () => {
    const found = fixture("claude-no-implicit-bash");
    expect(runVerify(found, { FINHUB_CTO_VENDOR: "codex" }).status).toBe(0);
    const args = readCommands(found)[0]!.args;
    // Claude's permission docs say acceptEdits auto-approves Bash mkdir, touch,
    // rm, rmdir, mv, cp and sed in the working directory. That bypasses the
    // explicit command list even when --permission-prompts is none.
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
  });
  it("allows verifier checks and reading, with no bare Bash or broader command admission", () => {
    const found = fixture("claude-permissions");
    expect(runVerify(found, { FINHUB_CTO_VENDOR: "codex" }).status).toBe(0);
    const args = readCommands(found)[0]!.args;
    const allowed = args.slice(args.indexOf("--allowed-tools") + 1, args.indexOf("--disallowed-tools"));
    const tools = args.slice(args.indexOf("--tools") + 1, args.indexOf("--allowed-tools"));
    expect(tools).toEqual(["Read", "Edit", "Write", "Bash"]);
    expect(allowed).toContain("Write");
    expect(args).toContain("--restricted");
    expect(args).toContain("--permission-prompts");
    expect(args[args.indexOf("--permission-prompts") + 1]).toBe("none");
    expect(allowed).not.toContain("Bash");
    const expectedBash = [
      "Bash(npm test *)", "Bash(npm run check *)", "Bash(npm run typecheck *)",
      "Bash(npm run lint *)", "Bash(npm run db:reset *)", "Bash(npm run db:restart *)",
      "Bash(npm run test:e2e *)", "Bash(npx vitest *)", "Bash(npx playwright test *)",
      "Bash(git diff *)", "Bash(git status *)", "Bash(git log *)",
      "Bash(cat *)", "Bash(grep *)", "Bash(find *)",
      "Bash(npm run test *)", "Bash(npm run db:start *)", "Bash(npm run build *)",
      "Bash(npx tsc *)", "Bash(git show *)", "Bash(ls *)", "Bash(head *)",
      "Bash(tail *)", "Bash(wc *)", "Bash(diff *)", "Bash(pwd)",
      "Bash(mkdir *)",
      "Bash(docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 *)",
      "Bash(node tests/*)",
    ];
    for (const rule of expectedBash) expect(allowed).toContain(rule);
    // A new command must be justified explicitly; a well-formed Bash(...) is not enough.
    expect(allowed.filter((rule) => rule.startsWith("Bash(")).sort()).toEqual(expectedBash.sort());
    expect(allowed.every((rule) => rule === "Read" || rule === "Edit" || rule === "Write" ||
      (rule.startsWith("Bash(") && rule.endsWith(")")))).toBe(true);
    expect(allowed).not.toContain("Bash(node *)");
    expect(allowed.filter((rule) => rule.startsWith("Bash(node"))).toEqual(["Bash(node tests/*)"]);
    expect(allowed.filter((rule) => rule.startsWith("Bash(docker"))).toEqual([
      "Bash(docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 *)",
    ]);
    expect(allowed.some((rule) => /Bash\(\*|Bash\(supabase|Bash\(curl|Bash\(wget|Bash\(git (?:push|commit)/.test(rule))).toBe(false);
  });

  it("explicitly denies remote/destructive commands and the contract's never-read paths", () => {
    const found = fixture("claude-denials");
    expect(runVerify(found, { FINHUB_CTO_VENDOR: "codex" }).status).toBe(0);
    const args = readCommands(found)[0]!.args;
    const denied = args.slice(args.indexOf("--disallowed-tools") + 1, args.indexOf("--permission-mode"));
    for (const rule of [
      "Bash(supabase *)", "Bash(npx supabase *)", "Bash(npm exec supabase *)",
      "Bash(curl *)", "Bash(wget *)", "Bash(git push *)", "Bash(git commit *)",
      "Bash(* --linked)", "Bash(* --linked *)", "Bash(* db push)", "Bash(* db push *)",
      "Bash(* functions deploy)", "Bash(* functions deploy *)",
      "Bash(* config push)", "Bash(* config push *)",
      "Read(~/.config/finhub/**)", "Read(~/.local/share/finhub/**)",
      "Read(/spike/eb/raw/**)", "Read(/spike/eb/report.md)", "Read(/docs/Rachunki.xlsx)",
    ]) expect(denied).toContain(rule);
  });

  // #177 (code review O9/O12): forms the prefix rules missed. Each must be matched by some deny rule under Claude
  // Code's documented semantics — `*` matches any text, spaces included, anywhere in the rule.
  it("#177: denies --linked=true, env-prefixed, node_modules/.bin and the other production supabase commands", () => {
    const found = fixture("claude-denials-177");
    expect(runVerify(found, { FINHUB_CTO_VENDOR: "codex" }).status).toBe(0);
    const args = readCommands(found)[0]!.args;
    const denied = args.slice(args.indexOf("--disallowed-tools") + 1, args.indexOf("--permission-mode"));
    const matches = (rule: string, command: string) => {
      const body = /^Bash\((.*)\)$/.exec(rule)?.[1];
      if (body === undefined) return false;
      const pattern = body.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
      return new RegExp(`^${pattern}$`, "s").test(command);
    };
    for (const command of [
      "npx supabase db query --linked=true 'select 1'",
      "env SUPABASE_X=1 supabase db push",
      "./node_modules/.bin/supabase db push",
      "./node_modules/.bin/supabase functions deploy sync",
      "npx supabase secrets unset FOO",
      "npx supabase secrets set FOO=bar",
      "npx supabase migration up --linked",
      "npx supabase db reset --yes --linked",
      "npm run db:reset -- --linked",
      "npx supabase functions delete sync",
    ]) expect(denied.some((rule) => matches(rule, command)), command).toBe(true);
    const settings = JSON.parse(readFileSync(join(REPO_ROOT, ".claude/settings.json"), "utf8")) as {
      permissions: { deny: string[] };
    };
    for (const command of [
      "npx -y supabase migration list --remote",
      "npx -y supabase migration list --remote=invented-project",
      "env X=1 supabase status --yes",
      "npx -y supabase status --yes=true",
      "SUPABASE_YES=1 npm run db:reset",
      "env SUPABASE_YES=true npx supabase status",
      "npm run db:reset -- --remote",
      "npm run db:reset -- --remote=invented-project",
      "npm run db:reset -- --yes",
      "npx supabase db dump --project-ref invented-ref --data-only --schema public",
      "npx supabase db query --db-url postgresql://invented@example.invalid/db 'select 1'",
      "npx supabase db dump --data-only",
      "npm run backup",
      "node scripts/production-backup/index.ts",
      "npm run probe:pending -- --connection-id 00000000-0000-0000-0000-000000000000",
      "node scripts/pending-probe/index.ts",
    ]) {
      expect(denied.some((rule) => matches(rule, command)), `wrapper: ${command}`).toBe(true);
      expect(settings.permissions.deny.some((rule) => matches(rule, command)), `settings: ${command}`).toBe(true);
    }
    // The local test database stays reachable.
    for (const command of ["docker exec -i supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 -f -", "npm run db:reset", "npm test",
      "npm test -- tests/pending-probe/pending-probe.test.ts", "npm test -- tests/production-backup.test.ts"]) {
      expect(denied.some((rule) => matches(rule, command)), command).toBe(false);
    }
  });
});
