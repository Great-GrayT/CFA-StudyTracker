/**
 * Salience selection for one role. Pure: (candidates, facts, history, rng) ->
 * fragment. Spec "Rules and scoring" and the hard blocks under "Memory".
 */

import { evaluateCriteria, MENTIONABLE_FACTS, SHAPES, type Criterion, type FactVector, type Shape } from "./facts.ts";
import { TIER_SCORE, type Fragment, type Role, type Tone } from "./schema.ts";

/** One persisted send, as the ledger keeps it. */
export type LedgerEntry = {
  localDate: string;
  slot: string;
  sendIndex: number;
  shape: string;
  fragmentIds: readonly string[];
  mentions: readonly string[];
  textHash: string;
};

/** Penalty decay constant in days, per role. */
export const TAU: Record<Role, number> = {
  subject: 10, opener: 7, observation: 14, workAck: 14, insight: 14, callback: 14, suggestion: 5, closer: 3,
};
/** A fragment of these roles is hard-blocked for this many days after use. */
export const BLOCK_DAYS: Partial<Record<Role, number>> = { subject: 7, opener: 7, closer: 2 };
export const LEDGER_DAYS = 30;
export const TOP_K = 5;
/** Softmax temperature over scores: 10 points (one criterion) is a factor of e^(10/15). */
const TEMPERATURE = 15;

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export type History = {
  /** Fragment id -> ages in days of each use within the ledger window. */
  uses: ReadonlyMap<string, readonly number[]>;
  /** Ids used earlier today. */
  today: ReadonlySet<string>;
  /** Facts mentioned earlier today. */
  saidToday: ReadonlySet<string>;
  /** textHashes within the window. */
  hashes: ReadonlySet<string>;
  /** Today's entries in send order. */
  todayEntries: readonly LedgerEntry[];
};

export function historyOf(ledger: readonly LedgerEntry[], localDate: string): History {
  const uses = new Map<string, number[]>();
  const today = new Set<string>();
  const saidToday = new Set<string>();
  const hashes = new Set<string>();
  const todayEntries: LedgerEntry[] = [];
  for (const e of ledger) {
    const age = daysBetween(e.localDate, localDate);
    if (age < 0 || age > LEDGER_DAYS) continue;
    hashes.add(e.textHash);
    for (const id of e.fragmentIds) {
      const list = uses.get(id) ?? [];
      list.push(age);
      uses.set(id, list);
    }
    if (age === 0) {
      todayEntries.push(e);
      for (const id of e.fragmentIds) today.add(id);
      for (const m of e.mentions) saidToday.add(m);
    }
  }
  todayEntries.sort((a, b) => a.sendIndex - b.sendIndex);
  return { uses, today, saidToday, hashes, todayEntries };
}

/** The ledger facts a fragment may test: said.<fact>, saidShape.<shape>, lastShape. */
export function ledgerFacts(h: History): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const m of MENTIONABLE_FACTS) out[`said.${m}`] = h.saidToday.has(m);
  for (const s of SHAPES) {
    const n = h.todayEntries.filter((e) => e.shape === s).length;
    out[`saidShape.${s}`] = String(Math.min(2, n));
  }
  out.lastShape = h.todayEntries.length ? h.todayEntries[h.todayEntries.length - 1].shape : "none";
  return out;
}

export function penalty(f: Fragment, h: History): number {
  const tau = TAU[f.role];
  return (h.uses.get(f.id) ?? []).reduce((a, age) => a + 20 * Math.exp(-age / tau), 0);
}

export function score(f: Fragment, h: History): number {
  return 1000 * TIER_SCORE[f.tier] + 10 * f.criteria.length + f.weight - penalty(f, h);
}

/** Static eligibility: criteria, shape restriction, opener form, used milestones. A null shape skips the shape checks. */
export function eligible(
  f: Fragment,
  facts: FactVector,
  shape: Shape | null,
  milestonesUsed: ReadonlySet<string>,
  checkCriteria = true,
): boolean {
  if (shape !== null && f.shapes && !f.shapes.includes(shape)) return false;
  if (shape !== null && f.role === "opener") {
    const form = f.form ?? "plain";
    if (shape === "question" ? form !== "question" : shape === "quote-riff" ? form !== "quote" : form !== "plain") return false;
  }
  if (f.tier === "milestone" && milestonesUsed.has(f.id)) return false;
  return !checkCriteria || evaluateCriteria(f.criteria as Criterion[], facts);
}

/** Hard blocks: same-day id, role block window, a fact already said, an id already in this message. */
export function hardBlocked(f: Fragment, h: History, said: ReadonlySet<string>, inMessage: ReadonlySet<string>): boolean {
  if (inMessage.has(f.id) || h.today.has(f.id)) return true;
  const window = BLOCK_DAYS[f.role];
  if (window !== undefined && (h.uses.get(f.id) ?? []).some((age) => age < window)) return true;
  return f.mentions.some((m) => said.has(m));
}

export type PickOptions = {
  history: History;
  rng: () => number;
  /** Facts said today or earlier in this message. */
  said: ReadonlySet<string>;
  inMessage: ReadonlySet<string>;
  /** Tones the message so far shares; null before the first body fragment. */
  tone: ReadonlySet<Tone> | null;
  /** Return null instead of relaxing a hard block, so the composer can try another shape first. */
  strict?: boolean;
  /** Soft preference applied after the hard blocks, so it never starves the pool. */
  prefer?: (f: Fragment) => boolean;
};

const byScoreThenId = (a: { s: number; f: Fragment }, b: { s: number; f: Fragment }) =>
  b.s - a.s || (a.f.id < b.f.id ? -1 : a.f.id > b.f.id ? 1 : 0);

/**
 * Seeded weighted choice among the top 5 scores of the unblocked candidates.
 * When every candidate is hard-blocked, the least recently used one goes out,
 * so a send never fails on a thin cell. That fallback relaxes the softest rule
 * first: the role's block window, then the said-today rule, and only then the
 * same-day id rule.
 */
export function pick(candidates: readonly Fragment[], o: PickOptions): Fragment | null {
  if (candidates.length === 0) return null;
  let open = candidates.filter((f) => !hardBlocked(f, o.history, o.said, o.inMessage));
  if (open.length === 0) {
    if (o.strict) return null;
    const notToday = (f: Fragment) => !o.inMessage.has(f.id) && !o.history.today.has(f.id);
    const unsaid = candidates.filter((f) => notToday(f) && !f.mentions.some((m) => o.said.has(m)));
    if (unsaid.length) return leastRecentlyUsed(unsaid, o);
    const fresh = candidates.filter(notToday);
    return leastRecentlyUsed(fresh.length ? fresh : candidates, o);
  }
  if (o.prefer) {
    const preferred = open.filter(o.prefer);
    if (preferred.length) open = preferred;
  }
  if (o.tone && o.tone.size) {
    const tone = o.tone;
    const agree = open.filter((f) => f.tone.some((t) => tone.has(t)));
    if (agree.length) open = agree;
  }
  const scored = open.map((f) => ({ f, s: score(f, o.history) })).sort(byScoreThenId).slice(0, TOP_K);
  const max = scored[0].s;
  const weights = scored.map((x) => Math.exp((x.s - max) / TEMPERATURE));
  const total = weights.reduce((a, w) => a + w, 0);
  let r = o.rng() * total;
  for (let i = 0; i < scored.length; i++) {
    r -= weights[i];
    if (r < 0) return scored[i].f;
  }
  return scored[scored.length - 1].f;
}

function leastRecentlyUsed(candidates: readonly Fragment[], o: PickOptions): Fragment | null {
  const pool = candidates.filter((f) => !o.inMessage.has(f.id));
  if (pool.length === 0) return null;
  const lastAge = (f: Fragment) => {
    const ages = o.history.uses.get(f.id);
    return ages && ages.length ? Math.min(...ages) : Infinity;
  };
  return [...pool].sort((a, b) => lastAge(b) - lastAge(a) || (a.id < b.id ? -1 : 1))[0];
}
