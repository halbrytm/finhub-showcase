#!/usr/bin/env node
/**
 * Iskra row-layout reader — #155, Iskra-0 (spec `.ai/specs/2026-10-25-iskra-sync.md` AC2a, §9).
 *
 * The owner runs it from his Terminal after the Iskra probe (`scripts/iskra-probe/`)
 * has written its raw responses. It reads every transactions page of one probe
 * run and prints the rows' layout as shapes only — key paths, masks, lengths,
 * counts (summary.ts) — so the output can be pasted into a chat. It writes
 * nothing, opens no network connection and no database.
 *
 * Which directory:
 *   - `FINHUB_ING_PROBE_DIR` if set, else `~/.local/share/finhub/iskra-probe` — the
 *     probe's own base directory and override (scripts/iskra-probe/index.ts:164-169);
 *   - if that directory itself holds transactions files, it is the run read;
 *     otherwise the newest run directory under it that holds any.
 * Refused when the directory resolves inside this repository, compared by real
 * path as the probe does (scripts/iskra-probe/index.ts:189-201).
 *
 * Never printed: anything read out of a file except through summary.ts's
 * masks — not even a JSON parse error, whose message quotes the text.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type PageRead, collectRows, formatLayout, newestRun, transactionsFiles } from "./summary.ts";

const USAGE = [
  "Użycie:",
  "  node scripts/iskra-layout/index.ts",
  "",
  "Czyta pliki transakcji z najnowszego przebiegu sondy Iskra (~/.local/share/finhub/iskra-probe/<znacznik czasu>/)",
  "  i wypisuje układ wierszy: ścieżki kluczy, maski, długości i liczby — żadnej wartości. Niczego nie zapisuje.",
  "FINHUB_ING_PROBE_DIR wskazuje inny katalog bazowy albo wprost katalog przebiegu (zawsze poza repozytorium).",
].join("\n");

class LayoutFailure extends Error {}

function fail(message: string): never {
  throw new LayoutFailure(message);
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function realpathOrFail(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    fail(`Nie można rozwiązać ścieżki: ${path}`);
  }
}

function assertOutsideRepo(dir: string): void {
  const rel = relative(realpathOrFail(REPO_ROOT), realpathOrFail(dir));
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    fail(
      `Katalog z surowymi odpowiedziami (${dir}) leży wewnątrz repozytorium — odmawiam. ` +
        "Ustaw FINHUB_ING_PROBE_DIR na katalog poza repozytorium.",
    );
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function listNames(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    fail(`Nie można odczytać katalogu: ${dir}`);
  }
}

function resolveRunDir(): string {
  const override = process.env["FINHUB_ING_PROBE_DIR"];
  const base =
    override !== undefined && override.trim() !== ""
      ? resolve(override)
      : join(homedir(), ".local", "share", "finhub", "iskra-probe");
  if (!existsSync(base) || !isDirectory(base)) {
    fail(`Brak katalogu z przebiegami sondy: ${base}. Najpierw uruchom scripts/iskra-probe/ albo ustaw FINHUB_ING_PROBE_DIR.`);
  }
  assertOutsideRepo(base);

  if (transactionsFiles(listNames(base)).length > 0) return base;

  const runs = listNames(base).filter((name) => {
    const path = join(base, name);
    return isDirectory(path) && transactionsFiles(listNames(path)).length > 0;
  });
  const newest = newestRun(runs);
  if (newest === null) {
    fail(`W ${base} nie ma przebiegu sondy z plikami transakcji (acc-<n>-transactions-page-<p>.txt).`);
  }
  const runDir = join(base, newest);
  assertOutsideRepo(runDir); // a symlinked run directory could point back into the repository
  return runDir;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(USAGE);
    return;
  }
  // Never echoed: an argument can be anything pasted.
  if (args.length > 0) fail(`Skrypt nie przyjmuje argumentów (treść pominięta).\n${USAGE}`);

  const runDir = resolveRunDir();
  const pages: PageRead[] = transactionsFiles(listNames(runDir)).map((file) => {
    const text = readFileSync(join(runDir, file.name), "utf8");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { file, body };
  });

  console.log("Układ wierszy Iskra (#155, Iskra-0) — tylko kształty: klucze, maski, długości i liczby, żadnej wartości.");
  console.log(`Przebieg: ${runDir}. Nic nie zapisuję.`);
  console.log("");
  for (const line of formatLayout(collectRows(pages))) console.log(line);
}

try {
  main();
} catch (error) {
  if (error instanceof LayoutFailure) {
    console.error(error.message);
  } else {
    // The class name always; the message only for a Node system error (an
    // errno `code` — a path and a code). Any other message could quote a file.
    const isSystemError = error instanceof Error && typeof (error as { code?: unknown }).code === "string";
    console.error(
      `Nieoczekiwany błąd (${error instanceof Error ? error.name : typeof error})` +
        (isSystemError ? `: ${(error as Error).message}` : "."),
    );
  }
  process.exitCode = 1;
}
