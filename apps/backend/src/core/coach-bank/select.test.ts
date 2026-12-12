import { describe, expect, test } from "vitest";
import { frag } from "./__fixtures__/fragments.ts";
import { mulberry32 } from "./rng.ts";
import {
  daysBetween,
  eligible,
  hardBlocked,
  historyOf,
  ledgerFacts,
  penalty,
  pick,
  score,
  type LedgerEntry,
  type PickOptions,
} from "./select.ts";

const DATE = "2027-01-10";
const entry = (p: Partial<LedgerEntry>): LedgerEntry => ({
  localDate: DATE, slot: "prescription", sendIndex: 0, shape: "one-liner", fragmentIds: [], mentions: [], textHash: "h", ...p,
});
const opts = (ledger: LedgerEntry[] = [], seed = 1): PickOptions => ({
  history: historyOf(ledger, DATE),
  rng: mulberry32(seed),
  said: historyOf(ledger, DATE).saidToday,
  inMessage: new Set(),
  tone: null,
});

describe("history and ledger facts", () => {
  test("days between local dates", () => {
    expect(daysBetween("2027-01-01", "2027-01-10")).toBe(9);
  });

  test("said facts, shape counts and the last shape come from today's entries only", () => {
    const h = historyOf(
      [
        entry({ localDate: "2027-01-09", shape: "question", mentions: ["weather"] }),
        entry({ sendIndex: 0, shape: "question", mentions: ["qToday"] }),
        entry({ sendIndex: 1, shape: "reflection" }),
      ],
      DATE,
    );
    const f = ledgerFacts(h);
    expect(f["said.qToday"]).toBe(true);
    expect(f["said.weather"]).toBe(false);
    expect(f["saidShape.question"]).toBe("1");
    expect(f["saidShape.reflection"]).toBe("1");
    expect(f.lastShape).toBe("reflection");
  });

  test("entries outside 30 days are ignored", () => {
    const h = historyOf([entry({ localDate: "2026-12-01", fragmentIds: ["a"] })], DATE);
    expect(h.uses.has("a")).toBe(false);
  });
});

describe("scoring", () => {
  test("tier, then specificity, then weight", () => {
    const h = historyOf([], DATE);
    const milestone = frag({ id: "ex.a.001", role: "insight", tier: "milestone", criteria: [{ fact: "weekend", op: "eq", value: true }] });
    const ctx2 = frag({ id: "ex.a.002", role: "insight", tier: "contextual", criteria: [{ fact: "weekend", op: "eq", value: true }, { fact: "hasCity", op: "eq", value: true }], weight: 0 });
    const ctx1 = frag({ id: "ex.a.003", role: "insight", tier: "contextual", criteria: [{ fact: "weekend", op: "eq", value: true }], weight: 9 });
    expect(score(milestone, h)).toBe(2010 + 3);
    expect(score(ctx2, h)).toBe(1020);
    expect(score(ctx1, h)).toBe(1019);
  });

  test("penalty decays with age by role", () => {
    const f = frag({ id: "ex.a.001", role: "closer" });
    const h = historyOf([entry({ localDate: "2027-01-07", fragmentIds: [f.id] })], DATE);
    expect(penalty(f, h)).toBeCloseTo(20 * Math.exp(-3 / 3));
    const g = frag({ id: "ex.a.001", role: "insight" });
    expect(penalty(g, h)).toBeCloseTo(20 * Math.exp(-3 / 14));
  });
});

describe("eligibility", () => {
  const facts = { family: "F1", weekend: true };
  test("criteria must pass", () => {
    expect(eligible(frag({ id: "ex.a.001", role: "insight", criteria: [{ fact: "weekend", op: "eq", value: false }] }), facts, "reflection", new Set())).toBe(false);
  });
  test("opener form follows the shape", () => {
    const q = frag({ id: "ex.a.001", role: "opener", form: "question" });
    const plain = frag({ id: "ex.a.002", role: "opener" });
    expect(eligible(q, facts, "question", new Set())).toBe(true);
    expect(eligible(q, facts, "stat-callout", new Set())).toBe(false);
    expect(eligible(plain, facts, "question", new Set())).toBe(false);
    expect(eligible(plain, facts, "one-liner", new Set())).toBe(true);
  });
  test("a used milestone never fires again", () => {
    const m = frag({ id: "ex.a.001", role: "insight", tier: "milestone", criteria: [{ fact: "weekend", op: "eq", value: true }] });
    expect(eligible(m, facts, "reflection", new Set(["ex.a.001"]))).toBe(false);
  });
  test("a shape restriction is honoured", () => {
    const f = frag({ id: "ex.a.001", role: "insight", shapes: ["reflection"] });
    expect(eligible(f, facts, "stat-callout", new Set())).toBe(false);
  });
});

describe("pick", () => {
  const pool = Array.from({ length: 10 }, (_, i) => frag({ id: `ex.p.${String(i).padStart(3, "0")}`, role: "insight", weight: i }));

  test("deterministic for a seed", () => {
    expect(pick(pool, opts([], 7))!.id).toBe(pick(pool, opts([], 7))!.id);
  });

  test("only the top five scores are ever chosen", () => {
    const seen = new Set<string>();
    for (let s = 0; s < 300; s++) seen.add(pick(pool, opts([], s))!.id);
    expect([...seen].sort()).toEqual(["ex.p.005", "ex.p.006", "ex.p.007", "ex.p.008", "ex.p.009"]);
  });

  test("specificity leads: a matching contextual fragment beats every filler", () => {
    const special = frag({ id: "ex.p.100", role: "insight", tier: "contextual", criteria: [{ fact: "weekend", op: "eq", value: true }] });
    let wins = 0;
    for (let s = 0; s < 200; s++) if (pick([...pool, special], opts([], s))!.id === special.id) wins++;
    expect(wins).toBeGreaterThan(190);
  });

  test("a fragment used earlier today is hard-blocked", () => {
    const one = [pool[9], pool[0]];
    const ledger = [entry({ fragmentIds: [pool[9].id] })];
    for (let s = 0; s < 50; s++) expect(pick(one, opts(ledger, s))!.id).toBe(pool[0].id);
  });

  test("openers are blocked for seven days, closers for two", () => {
    const op = frag({ id: "ex.o.001", role: "opener", weight: 9 });
    const op2 = frag({ id: "ex.o.002", role: "opener", weight: 0 });
    const ledger6 = [entry({ localDate: "2027-01-04", fragmentIds: [op.id] })];
    expect(pick([op, op2], opts(ledger6))!.id).toBe(op2.id);
    const cl = frag({ id: "ex.c.001", role: "closer", weight: 9 });
    const cl2 = frag({ id: "ex.c.002", role: "closer", weight: 0 });
    const ledger2 = [entry({ localDate: "2027-01-08", fragmentIds: [cl.id] })];
    const ledger1 = [entry({ localDate: "2027-01-09", fragmentIds: [cl.id] })];
    expect(pick([cl, cl2], { ...opts(ledger1), rng: () => 0 })!.id).toBe(cl2.id);
    // Two days on, the closer is free again (only the decayed penalty remains).
    expect(hardBlocked(cl, historyOf(ledger2, DATE), new Set(), new Set())).toBe(false);
    expect(hardBlocked(cl, historyOf(ledger1, DATE), new Set(), new Set())).toBe(true);
  });

  test("a fact said earlier today blocks fragments that mention it", () => {
    const w = frag({ id: "ex.w.001", role: "observation", mentions: ["weather"], weight: 9 });
    const plain = frag({ id: "ex.w.002", role: "observation" });
    const ledger = [entry({ mentions: ["weather"] })];
    for (let s = 0; s < 20; s++) expect(pick([w, plain], opts(ledger, s))!.id).toBe(plain.id);
  });

  test("tone agreement filters when it can", () => {
    const dry = frag({ id: "ex.t.001", role: "closer", tone: ["dry"], weight: 9 });
    const warm = frag({ id: "ex.t.002", role: "closer", tone: ["warm"], weight: 0 });
    for (let s = 0; s < 20; s++) expect(pick([dry, warm], { ...opts([], s), tone: new Set(["warm"] as const) })!.id).toBe(warm.id);
  });

  test("when everything is blocked the least recently used goes out", () => {
    const a = frag({ id: "ex.l.001", role: "insight" });
    const b = frag({ id: "ex.l.002", role: "insight" });
    const ledger = [
      entry({ localDate: "2027-01-02", fragmentIds: [b.id] }),
      entry({ localDate: "2027-01-05", fragmentIds: [a.id] }),
      entry({ fragmentIds: [a.id, b.id] }),
    ];
    // Both used today; b's previous use is older but its latest is today too, so the tie goes to id order.
    expect(pick([a, b], opts(ledger))!.id).toBe("ex.l.001");
    const ledger2 = [entry({ localDate: "2027-01-05", fragmentIds: [a.id] }), entry({ fragmentIds: [b.id] }), entry({ sendIndex: 1, fragmentIds: [a.id] })];
    expect(pick([a, b], opts(ledger2))).not.toBeNull();
  });

  test("an empty pool returns null", () => {
    expect(pick([], opts())).toBeNull();
  });
});

describe("strict picks and soft preferences", () => {
  test("strict returns null instead of relaxing a hard block", () => {
    const a = frag({ id: "ex.s.001", role: "observation" });
    const ledger = [entry({ fragmentIds: [a.id] })];
    expect(pick([a], { ...opts(ledger), strict: true })).toBeNull();
    expect(pick([a], opts(ledger))).not.toBeNull();
  });

  test("a preference applies only among unblocked fragments", () => {
    const gentle = frag({ id: "ex.p.gentle", role: "suggestion", tone: ["gentle"] });
    const plain = frag({ id: "ex.p.plain", role: "suggestion", tone: ["dry"] });
    const prefer = (f: { tone: readonly string[] }) => f.tone.includes("gentle");
    for (let s = 0; s < 20; s++) expect(pick([gentle, plain], { ...opts([], s), prefer })!.id).toBe(gentle.id);
    const ledger = [entry({ fragmentIds: [gentle.id] })];
    for (let s = 0; s < 20; s++) expect(pick([gentle, plain], { ...opts(ledger, s), prefer, strict: true })!.id).toBe(plain.id);
  });
});
