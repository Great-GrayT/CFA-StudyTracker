/**
 * Composition: pick a shape, fill its roles, render the four fields. Pure:
 * (bank, facts, vars, ledger, seed) -> message plus the fragment ids that make
 * it, so a retry can re-render exactly the same text from the stored ids.
 */

import { SHAPES, type FactVector, type Shape } from "./facts.ts";
import { fragmentsFor, type Bank } from "./bank.ts";
import { SOFT_MINDS, type Mind } from "./mind.ts";
import { fnv1a, mulberry32 } from "./rng.ts";
import { eligible, hardBlocked, historyOf, ledgerFacts, pick, type History, type LedgerEntry } from "./select.ts";
import { F7_BANNED_SHAPES, FIELD_LIMITS, LENGTH_LIMITS, SHAPE_LAYOUT, TWO_THINGS_LEAD, type Fragment, type Role, type Tone } from "./schema.ts";

export type ComposedLine = { subject: string; opening: string; pressure: string | null; close: string };

export type Composed = ComposedLine & {
  shape: Shape;
  /** Subject, opening roles, pressure role, close role: layout order. */
  fragmentIds: string[];
  mentions: string[];
  textHash: string;
  milestoneIds: string[];
};

export type ComposeInput = {
  bank: Bank;
  facts: FactVector;
  vars: Readonly<Record<string, string>>;
  ledger: readonly LedgerEntry[];
  localDate: string;
  seed: number;
  milestonesUsed?: ReadonlySet<string>;
};

/** Shapes kept for frustration, fatigue and overload: no stat callout, no two-point list. */
export const SOFT_SHAPES: readonly Shape[] = ["one-liner", "reflection", "question", "micro-task", "callback"];
const MAX_PER_SHAPE = 2;
const ATTEMPTS = 6;

/** Roles a shape places, in layout order (subject first). */
export function rolesOf(shape: Shape): Role[] {
  const l = SHAPE_LAYOUT[shape];
  return ["subject", ...l.opening, ...(l.pressure ? [l.pressure] : []), l.close];
}

/** Strict render: an unknown var throws, so a message never ships with braces. */
export function renderFragment(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_w, name: string) => {
    const v = vars[name];
    if (v === undefined) throw new Error(`coach bank: var {${name}} has no value`);
    return v;
  });
}

/** Renders stored fragment ids into the four fields. Throws when an id is gone from the bank. */
export function renderStored(bank: Bank, shape: Shape, fragmentIds: readonly string[], vars: Readonly<Record<string, string>>): ComposedLine {
  const roles = rolesOf(shape);
  if (roles.length !== fragmentIds.length) throw new Error(`coach bank: ${shape} needs ${roles.length} fragments, got ${fragmentIds.length}`);
  const frags = fragmentIds.map((id) => {
    const f = bank.byId.get(id);
    if (!f) throw new Error(`coach bank: fragment ${id} is not in bank ${bank.version}`);
    return f;
  });
  return assemble(shape, frags, vars);
}

function assemble(shape: Shape, frags: readonly Fragment[], vars: Readonly<Record<string, string>>): ComposedLine {
  const l = SHAPE_LAYOUT[shape];
  const r = frags.map((f) => renderFragment(f.text, vars));
  const opening = r.slice(1, 1 + l.opening.length);
  if (shape === "two-things") opening.unshift(TWO_THINGS_LEAD);
  const pressure = l.pressure ? r[1 + l.opening.length] : null;
  return { subject: r[0], opening: opening.join(" "), pressure, close: r[r.length - 1] };
}

export function textHashOf(frags: readonly Fragment[]): string {
  return fnv1a(frags.map((f) => f.text).join("\n")).toString(16).padStart(8, "0");
}

function withinLimits(line: ComposedLine): boolean {
  return (
    line.subject.length <= LENGTH_LIMITS.subject &&
    line.opening.length <= FIELD_LIMITS.opening &&
    (line.pressure ?? "").length <= FIELD_LIMITS.pressure &&
    line.close.length <= FIELD_LIMITS.close
  );
}

/** Shapes the rules allow for this send, before checking the bank can fill them. */
export function allowedShapes(facts: FactVector, h: History, canFill: (s: Shape) => boolean = () => true): Shape[] {
  const family = String(facts.family);
  const sendIndex = Number(facts.sendIndex ?? 0);
  // Unfillable shapes go first, so a cell without suggestions or callbacks relaxes the caps instead of failing.
  const structural = SHAPES.filter(
    (s) => !(family === "F7" && F7_BANNED_SHAPES.includes(s)) && !(s === "callback" && sendIndex < 1) && canFill(s),
  );
  const last = h.todayEntries.length ? h.todayEntries[h.todayEntries.length - 1].shape : null;
  const count = (s: Shape) => h.todayEntries.filter((e) => e.shape === s).length;
  let out = structural.filter((s) => s !== last && count(s) < MAX_PER_SHAPE);
  if (out.length === 0) out = structural.filter((s) => s !== last);
  if (out.length === 0) out = structural;
  if (SOFT_MINDS.includes(facts.mind as Mind)) {
    const soft = out.filter((s) => SOFT_SHAPES.includes(s));
    if (soft.length) out = soft;
  }
  return out;
}

/**
 * Composes one message. Throws when no shape can be filled from the bank or
 * every attempt breaks a field limit; the caller then falls back to the old
 * line system.
 */
export function compose(input: ComposeInput): Composed {
  const { bank, vars, localDate } = input;
  const milestonesUsed = input.milestonesUsed ?? new Set<string>();
  const h = historyOf(input.ledger, localDate);
  const facts: FactVector = { ...input.facts, ...ledgerFacts(h) };
  const family = String(facts.family);
  const soft = SOFT_MINDS.includes(facts.mind as Mind);

  const cache = new Map<string, Fragment[]>();
  // Criteria do not depend on the shape, so each fragment is tested once per compose.
  const passes = new Map<string, boolean>();
  // A fragment whose vars have no value today, or that renders past its role cap, is not a candidate.
  const rendered = new Map<string, string | null>();
  const renderedOf = (f: Fragment): string | null => {
    if (!rendered.has(f.id)) {
      let r: string | null;
      try {
        r = renderFragment(f.text, vars);
      } catch {
        r = null;
      }
      rendered.set(f.id, r !== null && r.length <= LENGTH_LIMITS[f.role] ? r : null);
    }
    return rendered.get(f.id)!;
  };
  const pool = (role: Role, shape: Shape): Fragment[] => {
    const k = `${role}|${shape}`;
    let list = cache.get(k);
    if (!list) {
      list = fragmentsFor(bank, family, role).filter((f) => {
        let ok = passes.get(f.id);
        if (ok === undefined) passes.set(f.id, (ok = eligible(f, facts, null, milestonesUsed) && renderedOf(f) !== null));
        return ok && eligible(f, facts, shape, milestonesUsed, false);
      });
      cache.set(k, list);
    }
    return list;
  };

  const fillable = allowedShapes(facts, h, (s) => rolesOf(s).every((r) => pool(r, s).length > 0));
  if (fillable.length === 0) throw new Error(`coach bank: no shape can be filled for ${family} ${String(facts.key)}`);
  // Prefer shapes whose every role still has an unblocked fragment, so the LRU fallback stays rare.
  const none = new Set<string>();
  const open = fillable.filter((s) => rolesOf(s).every((r) => pool(r, s).some((f) => !hardBlocked(f, h, h.saidToday, none))));
  const candidates = open.length ? open : fillable;

  // Smaller ask for a stretched candidate: gentle suggestions, preferred only
  // among unblocked ones so a thin gentle cell never forces a same-day repeat.
  const prefer = (role: Role) => (soft && role === "suggestion" ? (f: Fragment) => f.tone.includes("gentle") : undefined);

  /** One fill of one shape; null when a strict pick finds every candidate hard-blocked. */
  const attempt = (shape: Shape, rng: () => number, strict: boolean): Composed | null => {
    const openingCount = SHAPE_LAYOUT[shape].opening.length;
    let openingUsed = shape === "two-things" ? TWO_THINGS_LEAD.length + 1 : 0;
    const roles = rolesOf(shape);
    const said = new Set(h.saidToday);
    const inMessage = new Set<string>();
    let tone: Set<Tone> | null = null;
    const chosen = new Map<number, Fragment>();
    // Body first so tone agreement settles before the subject, which is its own field.
    const order = [...roles.keys()].slice(1).concat(0);
    for (const i of order) {
      const role = roles[i];
      let list = pool(role, shape);
      if (i >= 2 && i <= openingCount) {
        // Later opening parts fit the room the earlier ones left.
        const room = FIELD_LIMITS.opening - openingUsed - 1;
        const fits = list.filter((f) => renderedOf(f)!.length <= room);
        if (fits.some((f) => !hardBlocked(f, h, said, inMessage))) list = fits;
      }
      const f = pick(list, { history: h, rng, said, inMessage, tone: role === "subject" ? null : tone, strict, prefer: prefer(role) });
      if (!f) {
        if (strict) return null;
        throw new Error(`coach bank: ${role} empty for ${family} ${shape}`);
      }
      if (i >= 1 && i <= openingCount) openingUsed += renderedOf(f)!.length + (i > 1 ? 1 : 0);
      chosen.set(i, f);
      inMessage.add(f.id);
      for (const m of f.mentions) said.add(m);
      if (role !== "subject") {
        const shared: Set<Tone> = tone ? new Set(f.tone.filter((t) => tone!.has(t))) : new Set(f.tone);
        tone = shared.size ? shared : tone ?? new Set(f.tone);
      }
    }
    const frags = roles.map((_, i) => chosen.get(i)!);
    const line = assemble(shape, frags, vars);
    return {
      ...line,
      shape,
      fragmentIds: frags.map((f) => f.id),
      mentions: [...new Set(frags.flatMap((f) => f.mentions))],
      textHash: textHashOf(frags),
      milestoneIds: frags.filter((f) => f.tier === "milestone").map((f) => f.id),
    };
  };
  const ok = (c: Composed | null): c is Composed => c !== null && withinLimits(c) && !h.hashes.has(c.textHash);
  const rngFor = (n: number) => mulberry32(n === 0 ? input.seed : fnv1a(`${input.seed}#${n}`));

  // Strict pass: seeded shapes first, then every candidate shape in turn, and
  // no hard block relaxed. Only when none of them fills cleanly does the LRU
  // fallback below bend a rule, so a send still never fails.
  for (let n = 0; n < ATTEMPTS + candidates.length; n++) {
    const rng = rngFor(n);
    const shape = n < ATTEMPTS ? candidates[Math.floor(rng() * candidates.length)] : candidates[n - ATTEMPTS];
    const c = attempt(shape, rng, true);
    if (ok(c)) return c;
  }
  let last: Composed | null = null;
  for (let n = 0; n < ATTEMPTS; n++) {
    const rng = rngFor(n);
    const shape = candidates[Math.floor(rng() * candidates.length)];
    const c = attempt(shape, rng, false);
    last = c;
    if (ok(c)) return c;
  }
  if (last && withinLimits(last)) return last;
  throw new Error(`coach bank: no composition within field limits for ${family} ${String(facts.key)}`);
}
