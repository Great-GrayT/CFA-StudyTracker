/**
 * Loads and validates the fragment bank once, caches it, and exposes its
 * version. A bank that is missing, empty or fails a script critic is never
 * used: the sender falls back to the old line system instead.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeBank, type Bank } from "./bank.ts";
import { fnv1a } from "./rng.ts";
import { findDuplicates, validateBankFile } from "./validate.ts";

export type BankLoad = { status: "ok"; bank: Bank } | { status: "empty" | "invalid"; reason: string };

/** Default off until the full validator passes on the shipped bank; a plan opts in with tuning.coachBank. */
export const COACH_BANK_DEFAULT = false;

/** Resolved against the backend's working directory, the same root Next and vitest run from. */
export function bankDir(): string {
  return process.env.COACH_BANK_DIR ?? join(process.cwd(), "src", "core", "coach-bank", "bank");
}

/** Every *.json except the worked example. Pure apart from the reads. */
export function loadBankFrom(dir: string): BankLoad {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "example.json").sort();
  } catch (e) {
    return { status: "invalid", reason: `cannot read ${dir}: ${(e as Error).message}` };
  }
  if (names.length === 0) return { status: "empty", reason: `no bank files in ${dir}` };

  const reports = [];
  let versionSource = "";
  for (const name of names) {
    let raw: string;
    let json: unknown;
    try {
      raw = readFileSync(join(dir, name), "utf8");
      json = JSON.parse(raw);
    } catch (e) {
      return { status: "invalid", reason: `${name}: ${(e as Error).message}` };
    }
    versionSource += `${name}\n${raw}\n`;
    const rep = validateBankFile(json, name);
    const errors = rep.issues.filter((i) => i.level === "error");
    if (errors.length) return { status: "invalid", reason: `${name}: ${errors.length} errors, first: ${errors[0].id ?? "-"} ${errors[0].message}` };
    reports.push(rep);
  }
  const located = reports.flatMap((r) => r.fragments.map((fragment) => ({ fragment, file: r.file })));
  const cross = findDuplicates(located, { crossFileOnly: true }).filter((i) => i.level === "error");
  if (cross.length) return { status: "invalid", reason: `cross-file: ${cross[0].id ?? "-"} ${cross[0].message}` };
  if (located.length === 0) return { status: "empty", reason: "bank has no fragments" };
  const version = fnv1a(versionSource).toString(16).padStart(8, "0");
  return { status: "ok", bank: makeBank(located.map((l) => l.fragment), version) };
}

const cache = new Map<string, BankLoad>();

export function getCoachBank(): BankLoad {
  const dir = bankDir();
  let hit = cache.get(dir);
  if (!hit) {
    hit = loadBankFrom(dir);
    cache.set(dir, hit);
  }
  return hit;
}

/** For tests and a deploy hook: forget the cached bank so the next send reloads it. */
export function resetCoachBankCache(): void {
  cache.clear();
}

/** plan.tuning.coachBank: true or false switches the bank per plan; anything else means the default. */
export function coachBankEnabled(tuning: unknown): boolean {
  if (tuning && typeof tuning === "object" && !Array.isArray(tuning)) {
    const v = (tuning as Record<string, unknown>).coachBank;
    if (typeof v === "boolean") return v;
  }
  return COACH_BANK_DEFAULT;
}

export type { Bank } from "./bank.ts";
export { compose, renderStored, type Composed, type ComposedLine } from "./compose.ts";
export type { LedgerEntry } from "./select.ts";
