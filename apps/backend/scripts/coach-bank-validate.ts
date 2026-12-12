/**
 * Coach bank validator CLI.
 *
 *   npx tsx scripts/coach-bank-validate.ts --file src/core/coach-bank/bank/s09.json
 *   npx tsx scripts/coach-bank-validate.ts --full [--vectors 20000] [--seed 1]
 *                                        [--users 1000] [--days 30] [--sends 12] [--no-sim]
 *
 * Exits 1 on any error. Warnings print but never fail.
 */

import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FLOORS,
  STRICT_FLOOR,
  sliceProgress,
  validateBankFile,
  validateFull,
  type Issue,
} from "../src/core/coach-bank/validate.ts";
import { simulate } from "../src/core/coach-bank/simulate.ts";

const BANK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../src/core/coach-bank/bank");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { __parseError: (e as Error).message };
  }
}

function printIssues(issues: readonly Issue[], limit = 400): void {
  const sorted = [...issues].sort((a, b) => (a.level === b.level ? 0 : a.level === "error" ? -1 : 1));
  for (const i of sorted.slice(0, limit)) {
    const tag = i.level === "error" ? "ERR " : "warn";
    console.log(`  ${tag} ${i.rule.padEnd(15)} ${i.id ?? "-"}  ${i.message}`);
  }
  if (sorted.length > limit) console.log(`  ... ${sorted.length - limit} more`);
}

function parseFailure(path: string, json: unknown): boolean {
  const pe = (json as { __parseError?: string } | null)?.__parseError;
  if (pe) {
    console.log(`${basename(path)}: invalid JSON: ${pe}`);
    process.exitCode = 1;
    return true;
  }
  return false;
}

function fileMode(path: string): void {
  const json = readJson(path);
  if (parseFailure(path, json)) return;
  const rep = validateBankFile(json, basename(path));
  const errors = rep.issues.filter((i) => i.level === "error").length;
  const warnings = rep.issues.length - errors;
  const progress = rep.slice ? sliceProgress(rep.slice, rep.fragments) : [];
  console.log(`${basename(path)}: ${rep.fragments.length} fragments, ${errors} errors, ${warnings} warnings${progress.length ? `  [${progress.join(", ")}]` : ""}`);
  printIssues(rep.issues);
  if (errors > 0) process.exitCode = 1;
}

function fullMode(): void {
  const names = readdirSync(BANK_DIR).filter((n) => n.endsWith(".json") && n !== "example.json").sort();
  const files = names.map((n) => ({ file: n, json: readJson(join(BANK_DIR, n)) }));
  if (files.some((f) => parseFailure(f.file, f.json))) return;
  const vectors = Number(arg("--vectors") ?? 20000);
  const seed = Number(arg("--seed") ?? 1);
  const rep = validateFull(files, { vectors, seed });

  for (const f of rep.files) {
    const e = f.issues.filter((i) => i.level === "error").length;
    const progress = f.slice ? sliceProgress(f.slice, f.fragments) : [];
    console.log(`${f.file}: ${f.fragments.length} fragments, ${e} errors  [${progress.join(", ")}]`);
    printIssues(f.issues, 40);
  }

  console.log("\nOutcome count (strict = openers x reachable cores; nominal = stat-callout product)");
  console.log("fam  subj  open   obs   ack   ins  cores  sugg  clos  call      strict        nominal");
  for (const c of rep.counts) {
    const mark = c.strict < STRICT_FLOOR ? " <" : "";
    console.log(
      `${c.family}  ${[c.subjects, c.openers, c.observation, c.workAck, c.insight, c.cores, c.suggestions, c.closers, c.callbacks]
        .map((n) => String(n).padStart(5))
        .join(" ")}  ${String(c.strict).padStart(10)}  ${String(c.nominal).padStart(13)}${mark}`,
    );
  }

  console.log(`\nPer-vector floors (${vectors} sampled vectors; key-consistent sampler)`);
  for (const f of rep.floors) {
    const fl = FLOORS[f.family];
    console.log(
      `${f.family}  failing ${f.failing}/${f.vectors}  min subject ${f.min.subject}/${fl.subject}  opener ${f.min.opener}/${fl.opener}  core ${f.min.core}/${fl.core}`,
    );
  }

  if (!process.argv.includes("--no-sim")) {
    const users = Number(arg("--users") ?? 1000);
    const days = Number(arg("--days") ?? 30);
    const sends = Number(arg("--sends") ?? 12);
    const fragments = rep.files.flatMap((f) => f.fragments);
    const started = Date.now();
    const sim = simulate(fragments, { users, days, sends, seed });
    console.log(`
Simulation: ${users} users x ${days} days x ${sends} sends = ${sim.sends} sends, ${sim.composed} composed (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    for (const [rule, n] of Object.entries(sim.violations)) {
      console.log(`  ${rule.padEnd(18)} ${n}`);
      if (n > 0) {
        rep.errors++;
        rep.crossIssues.push({ level: "error", rule: `sim.${rule}`, message: `${n} sends break ${rule}` });
      }
    }
    for (const e of sim.examples) console.log(`    e.g. ${e.rule}: user ${e.user} ${e.localDate} send ${e.sendIndex}: ${e.detail}`);
    console.log(`  never picked: ${sim.dead.length} of ${fragments.length}${sim.dead.length ? `  (${sim.dead.slice(0, 40).join(", ")}${sim.dead.length > 40 ? ", ..." : ""})` : ""}`);
    console.log(`  over-picked (> 3 x median ${sim.median}): ${sim.dominant.length}`);
    for (const d of sim.dominant.slice(0, 30)) console.log(`    ${d.id}  ${d.uses}`);
  }

  if (rep.crossIssues.length) {
    console.log("\nCross-file");
    printIssues(rep.crossIssues);
  }
  console.log(`\n${rep.errors} errors, ${rep.warnings} warnings`);
  if (rep.errors > 0) process.exitCode = 1;
}

const file = arg("--file");
if (file) fileMode(resolve(file));
else if (process.argv.includes("--full")) fullMode();
else {
  console.log("usage: npx tsx scripts/coach-bank-validate.ts --file <bank json> | --full [--vectors N] [--seed N]");
  process.exitCode = 2;
}
