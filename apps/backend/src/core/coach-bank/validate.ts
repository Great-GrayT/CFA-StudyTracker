/**
 * Script critics for the fragment bank. Pure: takes parsed JSON, returns
 * issues and reports. The CLI in scripts/coach-bank-validate.ts only does IO.
 */

import {
  ABSENT_VALUE,
  FAMILIES,
  FAMILY_KEYS,
  FACTS,
  MENTIONABLE_FACTS,
  PRESSURE_FACTS,
  SHAPES,
  evaluateCriteria,
  possibleValues,
  slotOfKey,
  alignToKey,
  validateCriteria,
  type Criterion,
  type Family,
  type FactVector,
} from "./facts.ts";
import {
  ACRONYMS,
  BANNED_VARS,
  CORE_ROLES,
  EXAMPLE_SLICE,
  F7_BANNED_SHAPES,
  LENGTH_LIMITS,
  ROLES,
  SLICES,
  VARS,
  bankFileSchema,
  shapesForRole,
  type Fragment,
  type Role,
  type SliceId,
} from "./schema.ts";

export type Issue = { level: "error" | "warning"; rule: string; id?: string; file?: string; message: string };

const err = (rule: string, message: string, id?: string): Issue => ({ level: "error", rule, id, message });
const warn = (rule: string, message: string, id?: string): Issue => ({ level: "warning", rule, id, message });

// vars and render

const VAR_RE = /\{([^{}]*)\}/g;

/** Var names in a text, in order, with brace syntax problems. */
export function extractVars(text: string): { names: string[]; problems: string[] } {
  const names: string[] = [];
  const problems: string[] = [];
  for (const m of text.matchAll(VAR_RE)) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(m[1])) problems.push(`malformed var "{${m[1]}}"`);
    else names.push(m[1]);
  }
  const stripped = text.replace(VAR_RE, "");
  if (/[{}]/.test(stripped)) problems.push("unbalanced { or }");
  return { names, problems };
}

/** Substitutes known vars; unknown ones are left in place so the caller can flag them. */
export function renderText(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(VAR_RE, (whole, name: string) => (name in vars ? vars[name] : whole));
}

export const SAMPLE_VARS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(VARS).map(([k, v]) => [k, v.sample]),
);

// copy rules

const AMERICAN = /\b(colors?|colored|favors?|favored|favorites?|honors?|honored|behaviors?|centers?|centered|theaters?|labors?|gray|catalogs?|math|mom|analyze[ds]?|traveled|traveling|canceled|canceling|fall semester)\b/i;
const FEELING_PHRASE = /\b(you (seem|feel|sound|must be feeling|look)|you'?re (feeling|stressed|anxious|overwhelmed|frustrated|tired|exhausted|sad|worried|nervous|upset|burnt out|burned out)|you are (feeling|stressed|anxious|overwhelmed|frustrated|tired|exhausted|sad|worried|nervous|upset))\b/i;
const FEELING_WORD = /\b(stressed|anxious|anxiety|overwhelmed|frustrated|exhausted|depressed|worried|nervous|upset|sad)\b/i;
const GIVE_UP = /\b(give up|giving up|why bother|no point|too late|quit|we noticed you were away|you were away|ashamed|lazy|pathetic)\b/i;

/** Copy rules over raw text (vars still in braces). */
export function checkCopy(text: string, id?: string): Issue[] {
  const out: Issue[] = [];
  if (/[\u2014\u2013]/.test(text)) out.push(err("copy.dash", "em or en dash; use a comma, colon or full stop", id));
  if (text.includes("-".repeat(2))) out.push(err("copy.dash", 'double hyphen', id));
  if (/\s-\s/.test(text)) out.push(err("copy.dash", 'spaced hyphen used as a dash (" - ")', id));
  if (/\p{Extended_Pictographic}/u.test(text)) out.push(err("copy.emoji", "emoji", id));
  if (text !== text.trim() || /\s{2,}/.test(text)) out.push(err("copy.space", "leading, trailing or double whitespace", id));
  const bare = text.replace(VAR_RE, " ");
  if (/[0-9]/.test(bare)) out.push(err("copy.digits", "numbers only through vars; write words or use a var", id));
  for (const w of bare.match(/\b[A-Z][A-Z']+\b/g) ?? []) {
    if (!ACRONYMS.includes(w)) out.push(err("copy.caps", `ALL CAPS word "${w}"; allowed acronyms: ${ACRONYMS.join(", ")}`, id));
  }
  const us = bare.match(AMERICAN);
  if (us) out.push(err("copy.british", `American spelling "${us[0]}"; use British spelling`, id));
  const feel = bare.match(FEELING_PHRASE);
  if (feel) out.push(err("copy.feeling", `names a feeling ("${feel[0]}"); name behaviour instead`, id));
  else {
    const fw = bare.match(FEELING_WORD);
    if (fw) out.push(warn("copy.feeling", `feeling word "${fw[0]}"; fine about the coach or the exam, never about the user`, id));
  }
  const gu = bare.match(GIVE_UP);
  if (gu) out.push(err("copy.guilt", `give-up or guilt phrase "${gu[0]}"`, id));
  return out;
}

// one fragment

export type LintContext = { slice: string };

/** Every per-fragment rule except duplicates. Assumes the fragment passed zod. */
export function lintFragment(f: Fragment, ctx: LintContext): Issue[] {
  const out: Issue[] = [];
  const id = f.id;
  const E = (rule: string, msg: string) => out.push(err(rule, msg, id));

  if (!id.startsWith(`${ctx.slice}.`)) E("id.prefix", `id must start with "${ctx.slice}."`);

  // Ownership
  if (ctx.slice !== EXAMPLE_SLICE) {
    const def = SLICES[ctx.slice as SliceId];
    if (def) {
      if (!def.roles.includes(f.role)) E("slice.role", `${ctx.slice} does not own role ${f.role} (owns ${def.owns})`);
      const stray = f.family.filter((x) => !def.families.includes(x));
      if (stray.length) E("slice.family", `${ctx.slice} does not own ${stray.join(", ")} (owns ${def.families.join(", ")})`);
      if (f.tier === "milestone" && !def.milestones) E("slice.milestone", `only s06, s07 and s12 write milestone fragments`);
      if (ctx.slice === "s12" && f.role !== "callback" && f.tier !== "milestone") E("slice.role", "s12 writes callbacks, or milestone fragments of any role");
    }
  }

  // Criteria
  const criteria = f.criteria as Criterion[];
  const cErrs = validateCriteria(criteria);
  for (const m of cErrs) E("criteria", m);
  const criteriaOk = cErrs.length === 0;
  const famDomains = new Map<Family, Map<string, Set<string>>>();
  if (criteriaOk) {
    for (const fam of f.family) {
      const dom = possibleValues(criteria, fam);
      famDomains.set(fam, dom);
      const dead = [...dom].find(([, d]) => d.size === 0);
      if (dead) E("criteria.family", `unreachable in ${fam} (${dead[0]} has no value left); drop ${fam} from family or fix criteria`);
    }
  }
  if (f.family.includes("F7")) {
    const p = criteria.find((c) => PRESSURE_FACTS.includes(c.fact));
    if (p) E("f7.pressure", `F7 keeps the warm voice; no pressure criteria (${p.fact})`);
    if (!f.tone.includes("warm") && !f.tone.includes("gentle")) E("f7.tone", "F7 fragments carry warm or gentle tone");
  }
  if (f.tier === "milestone" && criteria.length === 0) E("milestone", "a milestone needs criteria naming its moment");

  // Shape eligibility
  if (f.form !== undefined && f.role !== "opener") E("form", "form applies to openers only");
  if (f.form === "question" && !f.text.includes("?")) E("form", 'question form needs a "?"');
  if (f.shapes) {
    const legal = shapesForRole(f.role);
    const bad = f.shapes.filter((s) => !legal.includes(s));
    if (bad.length) E("shapes", `${f.role} never appears in ${bad.join(", ")}; legal: ${legal.join(", ")}`);
    if (f.family.includes("F7") && f.shapes.some((s) => F7_BANNED_SHAPES.includes(s))) E("shapes", "F7 excludes stat-callout");
    if (f.role === "opener") {
      const form = f.form ?? "plain";
      if (f.shapes.includes("question") && form !== "question") E("shapes", "question shape needs form question");
      if (f.shapes.includes("quote-riff") && form !== "quote") E("shapes", "quote-riff needs form quote");
    }
  }
  if (f.role === "callback") {
    const ledger = criteria.some((c) => c.fact.startsWith("said.") || c.fact.startsWith("saidShape."));
    if (!ledger) E("callback", "a callback needs a said.<fact> or saidShape.<shape> criterion");
  }

  // Mentions
  for (const m of f.mentions) {
    if (!MENTIONABLE_FACTS.includes(m)) E("mentions", `"${m}" is not a mentionable fact`);
  }
  if (new Set(f.mentions).size !== f.mentions.length) E("mentions", "repeated mention");

  // Vars
  const { names, problems } = extractVars(f.text);
  for (const p of problems) E("vars", p);
  for (const v of names) {
    if (v in BANNED_VARS) {
      E("vars.banned", `{${v}} is banned: ${BANNED_VARS[v]}`);
      continue;
    }
    const def = (VARS as Record<string, (typeof VARS)[keyof typeof VARS]>)[v];
    if (!def) {
      E("vars.unknown", `{${v}} is not an allowed var`);
      continue;
    }
    if ("mentions" in def && def.mentions && !f.mentions.includes(def.mentions)) {
      E("vars.mentions", `{${v}} states ${def.mentions}; add "${def.mentions}" to mentions`);
    }
    if ("guard" in def && def.guard && criteriaOk) {
      const g = def.guard;
      for (const [fam, dom] of famDomains) {
        const d = dom.get(g.fact) ?? new Set<string>();
        const allowed: readonly string[] = g.allowed;
        const leak = [...d].filter((x) => !allowed.includes(x)).map((x) => (x === ABSENT_VALUE ? "absent" : x));
        if (leak.length) {
          E("vars.guard", `{${v}} needs ${g.fact} pinned to ${g.allowed.join("/")}${f.family.length > 1 ? ` in ${fam}` : ""}, criteria still allow ${leak.join(", ")}: ${g.hint}`);
          break;
        }
      }
    }
  }

  // Copy and length (on the trial render)
  out.push(...checkCopy(f.text, id));
  const rendered = renderText(f.text, SAMPLE_VARS);
  if (/[{}]/.test(rendered)) E("render", `braces left after render: "${rendered}"`);
  const limit = LENGTH_LIMITS[f.role];
  if (rendered.length > limit) E("length", `${f.role} renders to ${rendered.length} chars, limit ${limit}: "${rendered}"`);
  return out;
}

// duplicates

/** Lowercase, vars collapsed to one token, punctuation dropped. */
export function normalizeText(text: string): string {
  return text
    .replace(VAR_RE, " # ")
    .toLowerCase()
    .replace(/[^a-z0-9# ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function trigrams(text: string): Set<string> {
  const s = ` ${normalizeText(text)} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export const NEAR_DUP_THRESHOLD = 0.55;

export type Located = { fragment: Fragment; file: string };

/**
 * Exact and near duplicates within a role. With `crossFileOnly`, pairs inside
 * one file are skipped (the per-file pass already reported them).
 */
export function findDuplicates(items: readonly Located[], opts: { crossFileOnly?: boolean } = {}): Issue[] {
  const out: Issue[] = [];
  const seenIds = new Map<string, string>();
  for (const { fragment: f, file } of items) {
    const prev = seenIds.get(f.id);
    if (prev !== undefined && !(opts.crossFileOnly && prev === file)) out.push({ ...err("dup.id", `duplicate id (also in ${prev})`, f.id), file });
    else seenIds.set(f.id, file);
  }
  const byRole = new Map<Role, { loc: Located; norm: string; tri: Set<string> }[]>();
  for (const loc of items) {
    const list = byRole.get(loc.fragment.role) ?? [];
    list.push({ loc, norm: normalizeText(loc.fragment.text), tri: trigrams(loc.fragment.text) });
    byRole.set(loc.fragment.role, list);
  }
  for (const list of byRole.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (opts.crossFileOnly && a.loc.file === b.loc.file) continue;
        const where = a.loc.file === b.loc.file ? "" : ` (${a.loc.file})`;
        if (a.norm === b.norm) {
          out.push({ ...err("dup.exact", `same text as ${a.loc.fragment.id}${where}`, b.loc.fragment.id), file: b.loc.file });
          continue;
        }
        const s = jaccard(a.tri, b.tri);
        if (s >= NEAR_DUP_THRESHOLD) {
          out.push({ ...err("dup.near", `trigram Jaccard ${s.toFixed(2)} with ${a.loc.fragment.id}${where}`, b.loc.fragment.id), file: b.loc.file });
        }
      }
    }
  }
  // Subjects must be unique within a family, case-insensitive after render.
  const subj = new Map<string, string>();
  for (const { fragment: f, file } of items) {
    if (f.role !== "subject") continue;
    const r = renderText(f.text, SAMPLE_VARS).toLowerCase();
    for (const fam of f.family) {
      const k = `${fam}|${r}`;
      const prev = subj.get(k);
      if (prev && prev !== f.id) out.push({ ...err("dup.subject", `subject repeats ${prev} in ${fam}`, f.id), file });
      else subj.set(k, f.id);
    }
  }
  return dedupeIssues(out);
}

function dedupeIssues(list: Issue[]): Issue[] {
  const seen = new Set<string>();
  return list.filter((i) => {
    const k = `${i.rule}|${i.id}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// file mode

export type FileReport = { file: string; slice?: string; fragments: Fragment[]; issues: Issue[] };

export function validateBankFile(json: unknown, file: string): FileReport {
  const parsed = bankFileSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => {
      const path = i.path.join(".");
      const idx = i.path[0] === "fragments" && typeof i.path[1] === "number" ? i.path[1] : undefined;
      const id = idx !== undefined ? (json as { fragments?: { id?: string }[] })?.fragments?.[idx]?.id : undefined;
      return { ...err("schema", `${path}: ${i.message}`, id), file };
    });
    return { file, fragments: [], issues };
  }
  const { slice, fragments } = parsed.data;
  const base = file.replace(/\\/g, "/").split("/").pop()!.replace(/\.json$/, "");
  const issues: Issue[] = [];
  const expected = base === "example" ? EXAMPLE_SLICE : base;
  if (slice !== expected) issues.push(err("file.slice", `file ${base}.json must declare slice "${expected}"`));
  for (const f of fragments) issues.push(...lintFragment(f, { slice }));
  issues.push(...findDuplicates(fragments.map((f) => ({ fragment: f, file }))));
  return { file, slice, fragments, issues: issues.map((i) => ({ ...i, file })) };
}

/** Counts per role against the slice's targets, for progress lines. */
export function sliceProgress(slice: string, fragments: readonly Fragment[]): string[] {
  const def = SLICES[slice as SliceId];
  if (!def) return [];
  const count = (pred: (f: Fragment) => boolean) => fragments.filter(pred).length;
  return Object.entries(def.targets).map(([k, target]) => {
    const n =
      k === "total" ? fragments.length : k === "milestone" ? count((f) => f.tier === "milestone") : count((f) => f.role === k && f.tier !== "milestone");
    return `${k} ${n}/${target}`;
  });
}

// full mode: outcome counts

export const STRICT_FLOOR = 5000;

export type FamilyCount = {
  family: Family;
  subjects: number;
  openers: number;
  observation: number;
  workAck: number;
  insight: number;
  cores: number;
  suggestions: number;
  closers: number;
  callbacks: number;
  strict: number;
  nominal: number;
};

const reachable = (f: Fragment, fam: Family) =>
  f.family.includes(fam) && f.tier !== "milestone" && validateCriteria(f.criteria as Criterion[]).length === 0 &&
  [...possibleValues(f.criteria as Criterion[], fam).values()].every((d) => d.size > 0);

/**
 * Spec counting rule: distinct ordered fragment-id tuples before substitution.
 * Strict floor = openers x reachable cores per family (milestones excluded,
 * since they fire once). Nominal is the stat-callout product, printed only.
 */
export function countOutcomes(fragments: readonly Fragment[]): FamilyCount[] {
  return FAMILIES.map((family) => {
    const by = (role: Role) => fragments.filter((f) => f.role === role && reachable(f, family)).length;
    const c = {
      subjects: by("subject"),
      openers: by("opener"),
      observation: by("observation"),
      workAck: by("workAck"),
      insight: by("insight"),
      suggestions: by("suggestion"),
      closers: by("closer"),
      callbacks: by("callback"),
    };
    const cores = c.observation + c.workAck + c.insight;
    return {
      family,
      ...c,
      cores,
      strict: c.openers * cores,
      nominal: c.subjects * c.openers * c.workAck * c.insight * c.closers,
    };
  });
}

// full mode: per-vector floors

export const FLOORS: Record<Family, { subject: number; opener: number; core: number }> = {
  F1: { subject: 10, opener: 10, core: 10 },
  F2: { subject: 10, opener: 10, core: 10 },
  F3: { subject: 12, opener: 12, core: 24 },
  F4: { subject: 10, opener: 10, core: 10 },
  F5: { subject: 10, opener: 10, core: 10 },
  F6: { subject: 10, opener: 10, core: 10 },
  F7: { subject: 10, opener: 10, core: 10 },
};

/** mulberry32, local so the validator has no engine dependency. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Vector sampler: each fact uniform over its buckets, then key, slot and the
 * day context (horizon, holiday, dayShape) made consistent with the family,
 * so a floor is never judged on a day that cannot send the key.
 */
export function sampleVectors(family: Family, n: number, seed: number): FactVector[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const out: FactVector[] = [];
  for (let i = 0; i < n; i++) {
    const v: Record<string, string | boolean | string[] | undefined> = {};
    for (const def of FACTS) {
      if (def.optional && r() < 0.2) continue;
      if (def.kind === "bool") v[def.name] = r() < 0.5;
      else if (def.kind === "set") {
        const tags = def.values.filter((t) => t !== "none" && r() < 0.15);
        v[def.name] = tags.length ? tags : ["none"];
      } else v[def.name] = pick(def.values);
    }
    const key = pick(FAMILY_KEYS[family]);
    v.family = family;
    v.key = key;
    alignToKey(key, v, pick);
    v.slot = slotOfKey(key);
    v.sendIndex = v.slot === "prescription" ? "0" : pick(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]);
    v.weekend = v.weekday === "sat" || v.weekday === "sun";
    if (v.daylight === undefined) delete v.afterDark;
    if (v.mockAgo === "never") delete v.mockBand;
    else if (v.mockBand === undefined) v.mockBand = pick(["<60", "60-70", "70+"]);
    const first = v.sendIndex === "0";
    for (const m of MENTIONABLE_FACTS) v[`said.${m}`] = first ? false : r() < 0.1;
    for (const s of SHAPES) v[`saidShape.${s}`] = first ? "0" : pick(["0", "0", "1"]);
    v.lastShape = first ? "none" : pick(SHAPES);
    out.push(v);
  }
  return out;
}

export type FloorReport = {
  family: Family;
  vectors: number;
  failing: number;
  min: { subject: number; opener: number; core: number };
  worst?: FactVector;
};

export function checkFloors(fragments: readonly Fragment[], vectorsPerFamily: number, seed = 1): FloorReport[] {
  return FAMILIES.map((family, fi) => {
    const pool = (roles: readonly Role[]) =>
      fragments.filter((f) => roles.includes(f.role) && f.family.includes(family) && f.tier !== "milestone");
    const subj = pool(["subject"]);
    const open = pool(["opener"]);
    const core = pool(CORE_ROLES);
    const floor = FLOORS[family];
    const rep: FloorReport = { family, vectors: vectorsPerFamily, failing: 0, min: { subject: Infinity, opener: Infinity, core: Infinity } };
    let worstScore = Infinity;
    for (const v of sampleVectors(family, vectorsPerFamily, seed * 31 + fi)) {
      const n = (xs: Fragment[]) => xs.filter((f) => evaluateCriteria(f.criteria as Criterion[], v)).length;
      const s = n(subj), o = n(open), c = n(core);
      rep.min.subject = Math.min(rep.min.subject, s);
      rep.min.opener = Math.min(rep.min.opener, o);
      rep.min.core = Math.min(rep.min.core, c);
      if (s < floor.subject || o < floor.opener || c < floor.core) {
        rep.failing++;
        const score = s / floor.subject + o / floor.opener + c / floor.core;
        if (score < worstScore) {
          worstScore = score;
          rep.worst = v;
        }
      }
    }
    if (vectorsPerFamily === 0) rep.min = { subject: 0, opener: 0, core: 0 };
    return rep;
  });
}

// full mode

export type FullReport = {
  files: FileReport[];
  crossIssues: Issue[];
  counts: FamilyCount[];
  floors: FloorReport[];
  errors: number;
  warnings: number;
};

/** Every file through file mode, then cross-file duplicates, counts and floors. */
export function validateFull(files: readonly { file: string; json: unknown }[], opts: { vectors?: number; seed?: number } = {}): FullReport {
  const reports = files.map(({ file, json }) => validateBankFile(json, file));
  const located = reports.flatMap((r) => r.fragments.map((fragment) => ({ fragment, file: r.file })));
  const crossIssues = findDuplicates(located, { crossFileOnly: true });
  const fragments = located.map((l) => l.fragment);
  const counts = countOutcomes(fragments);
  for (const c of counts) {
    if (c.strict < STRICT_FLOOR) crossIssues.push(err("count.strict", `${c.family} strict outcomes ${c.strict} < ${STRICT_FLOOR} (${c.openers} openers x ${c.cores} cores)`));
  }
  const total = opts.vectors ?? 20000;
  const floors = checkFloors(fragments, Math.ceil(total / FAMILIES.length), opts.seed ?? 1);
  for (const f of floors) {
    if (f.failing > 0) {
      const fl = FLOORS[f.family];
      crossIssues.push(err("floor", `${f.family}: ${f.failing}/${f.vectors} vectors under floor (min subject ${f.min.subject}/${fl.subject}, opener ${f.min.opener}/${fl.opener}, core ${f.min.core}/${fl.core})`));
    }
  }
  // The send simulation lives in simulate.ts (it needs the composer, which imports this file);
  // the CLI runs it after this report and adds its violations as errors.
  const all = [...reports.flatMap((r) => r.issues), ...crossIssues];
  return {
    files: reports,
    crossIssues,
    counts,
    floors,
    errors: all.filter((i) => i.level === "error").length,
    warnings: all.filter((i) => i.level === "warning").length,
  };
}

export { ROLES };
