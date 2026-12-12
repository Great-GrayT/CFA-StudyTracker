/**
 * Validator simulation (spec "Validator"): synthetic users send through the
 * real composer for a run of days, and every rule that must hold in
 * production is counted. Pure; the CLI prints the report.
 */

import { makeBank, type Bank } from "./bank.ts";
import { compose, type Composed } from "./compose.ts";
import { FACTS, FAMILY_KEYS, familyOfKey, keyFits, type FactVector } from "./facts.ts";
import { MINDS } from "./mind.ts";
import { fnv1a, mulberry32, seedFor } from "./rng.ts";
import { daysBetween, LEDGER_DAYS, type LedgerEntry } from "./select.ts";
import type { Fragment } from "./schema.ts";
import { SAMPLE_VARS, sampleVectors } from "./validate.ts";

export type SimOptions = { users: number; days: number; sends: number; seed?: number };

export type SimViolation = { rule: string; user: number; localDate: string; sendIndex: number; detail: string };

export type SimReport = {
  sends: number;
  composed: number;
  violations: Record<string, number>;
  /** First few of each rule, for a reader to chase. */
  examples: SimViolation[];
  uses: Map<string, number>;
  /** Never chosen (milestones excluded: they fire once per plan at most). */
  dead: string[];
  /** Used more than 3 x the median use of fragments that were used at all. */
  dominant: Array<{ id: string; uses: number }>;
  median: number;
};

export const SIM_RULES = ["compose-error", "same-day-fragment", "same-day-text", "text-hash-30d", "fact-twice", "shape-cap", "shape-repeat"] as const;

const START = Date.UTC(2027, 0, 4);
const isoDay = (i: number) => new Date(START + i * 86_400_000).toISOString().slice(0, 10);
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const P_KEYS = [...FAMILY_KEYS.F1, ...FAMILY_KEYS.F2, ...FAMILY_KEYS.F6, ...FAMILY_KEYS.F7.filter((k) => k.startsWith("P_"))];
const N_KEYS = [...FAMILY_KEYS.F3.filter((k) => k.startsWith("N_")), "N_FINAL_WEEK"];
const X_KEYS = FAMILY_KEYS.F3.filter((k) => k.startsWith("X_"));
const D_KEYS = [...FAMILY_KEYS.F4, ...FAMILY_KEYS.F5, "D_EXAM_EVE"];

function slotPlan(sends: number): Array<{ slot: string; hour: number; keys: readonly string[] }> {
  const out: Array<{ slot: string; hour: number; keys: readonly string[] }> = [{ slot: "prescription", hour: 6, keys: P_KEYS }];
  const extras = Math.max(0, sends - 3);
  for (let i = 0; i < extras; i++) {
    const hour = 8 + Math.floor((i * 11) / Math.max(1, extras));
    out.push(i === 0 ? { slot: "midday", hour: 12, keys: ["M_MIDDAY_MOCK", ...X_KEYS] } : { slot: `extra-${i}`, hour, keys: X_KEYS });
  }
  out.push({ slot: "nudge", hour: 20, keys: N_KEYS }, { slot: "debrief", hour: 22, keys: D_KEYS });
  return out.sort((a, b) => a.hour - b.hour).slice(0, sends);
}

/** Runs the composer for users x days x sends. Each user keeps a 30-day ledger, as production does. */
export function simulate(bankOrFragments: Bank | readonly Fragment[], o: SimOptions): SimReport {
  const bank = "byId" in bankOrFragments ? bankOrFragments : makeBank(bankOrFragments, "sim");
  const seed = o.seed ?? 1;
  const violations: Record<string, number> = Object.fromEntries(SIM_RULES.map((r) => [r, 0]));
  const examples: SimViolation[] = [];
  const uses = new Map<string, number>();
  let sends = 0;
  let composed = 0;
  const flag = (v: SimViolation) => {
    violations[v.rule]++;
    if (examples.filter((e) => e.rule === v.rule).length < 3) examples.push(v);
  };
  const plan = slotPlan(o.sends);

  for (let u = 0; u < o.users; u++) {
    const planId = `sim-${seed}-${u}`;
    const r = mulberry32(fnv1a(planId));
    const ledger: LedgerEntry[] = [];
    const milestones = new Set<string>();
    for (let d = 0; d < o.days; d++) {
      const localDate = isoDay(d);
      const base: Record<string, unknown> = { ...sampleVectors("F1", 1, fnv1a(`${planId}|${localDate}`))[0] };
      const dow = new Date(`${localDate}T00:00:00Z`).getUTCDay();
      base.weekday = WEEKDAYS[dow];
      base.weekend = dow === 0 || dow === 6;
      // The sampler aligned the day to an F1 key; redraw its context so rest, holiday and endgame days occur.
      for (const name of ["horizon", "holiday", "dayShape"]) {
        const values = FACTS.find((f) => f.name === name)!.values;
        base[name] = values[Math.floor(r() * values.length)];
      }
      const ids = new Set<string>();
      const texts = new Set<string>();
      const said = new Set<string>();
      const shapes: string[] = [];
      // A slot whose keys cannot fire on this day stays silent, as dialogueFor returns null.
      const today = plan
        .map((p) => ({ ...p, keys: p.keys.filter((k) => keyFits(k, base)) }))
        .filter((p) => p.keys.length > 0);
      for (let i = 0; i < today.length; i++) {
        const p = today[i];
        const key = p.keys[Math.floor(r() * p.keys.length)];
        const facts: FactVector = {
          ...(base as FactVector),
          family: familyOfKey(key)!,
          key,
          slot: p.slot.startsWith("extra") ? "extra" : p.slot,
          sendIndex: String(i),
          sendsToday: String(Math.max(3, today.length)),
          mind: MINDS[Math.floor(r() * MINDS.length)],
        };
        sends++;
        let c: Composed;
        try {
          c = compose({
            bank, facts, vars: { ...SAMPLE_VARS, name: "Sam" }, ledger, localDate, milestonesUsed: milestones,
            seed: seedFor({ planId, localDate, slot: p.slot, sendIndex: i, bankVersion: bank.version }),
          });
        } catch (e) {
          flag({ rule: "compose-error", user: u, localDate, sendIndex: i, detail: `${key}: ${(e as Error).message}` });
          continue;
        }
        composed++;
        const v = (rule: string, detail: string) => flag({ rule, user: u, localDate, sendIndex: i, detail });
        for (const id of c.fragmentIds) {
          if (ids.has(id)) v("same-day-fragment", id);
          ids.add(id);
          uses.set(id, (uses.get(id) ?? 0) + 1);
        }
        const text = [c.subject, c.opening, c.pressure ?? "", c.close].join("\n");
        if (texts.has(text)) v("same-day-text", c.subject);
        texts.add(text);
        if (ledger.some((e) => e.textHash === c.textHash && daysBetween(e.localDate, localDate) <= LEDGER_DAYS)) v("text-hash-30d", c.textHash);
        const again = c.mentions.filter((m) => said.has(m));
        if (again.length) v("fact-twice", again.join(", "));
        for (const m of c.mentions) said.add(m);
        if (shapes[shapes.length - 1] === c.shape) v("shape-repeat", c.shape);
        shapes.push(c.shape);
        if (shapes.filter((s) => s === c.shape).length > 2) v("shape-cap", c.shape);
        for (const m of c.milestoneIds) milestones.add(m);
        ledger.push({ localDate, slot: p.slot, sendIndex: i, shape: c.shape, fragmentIds: c.fragmentIds, mentions: c.mentions, textHash: c.textHash });
      }
      while (ledger.length && daysBetween(ledger[0].localDate, localDate) > LEDGER_DAYS) ledger.shift();
    }
  }

  const dead = bank.fragments.filter((f) => f.tier !== "milestone" && !uses.has(f.id)).map((f) => f.id);
  const counts = [...uses.values()].sort((a, b) => a - b);
  const median = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  const dominant = [...uses]
    .filter(([, n]) => median > 0 && n > 3 * median)
    .map(([id, n]) => ({ id, uses: n }))
    .sort((a, b) => b.uses - a.uses);
  return { sends, composed, violations, examples, uses, dead, dominant, median };
}
