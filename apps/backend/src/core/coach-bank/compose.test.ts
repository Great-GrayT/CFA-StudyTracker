import { describe, expect, test } from "vitest";
import { frag, syntheticBank } from "./__fixtures__/fragments.ts";
import { makeBank } from "./bank.ts";
import { allowedShapes, compose, renderFragment, renderStored, rolesOf, SOFT_SHAPES, type ComposeInput } from "./compose.ts";
import { historyOf, type LedgerEntry } from "./select.ts";
import { FIELD_LIMITS } from "./schema.ts";

const bank = syntheticBank();
const DATE = "2027-01-10";
const facts = { family: "F1", key: "P_NORMAL", slot: "prescription", sendIndex: "0", mind: "steady", weather: ["rain"] };
const input = (p: Partial<ComposeInput> = {}): ComposeInput => ({
  bank, facts, vars: { name: "Ana" }, ledger: [], localDate: DATE, seed: 1, ...p,
});
const asEntry = (c: ReturnType<typeof compose>, sendIndex: number, localDate = DATE): LedgerEntry => ({
  localDate, slot: `s${sendIndex}`, sendIndex, shape: c.shape, fragmentIds: c.fragmentIds, mentions: c.mentions, textHash: c.textHash,
});

describe("compose", () => {
  test("is deterministic for a seed and varies across seeds", () => {
    expect(compose(input())).toEqual(compose(input()));
    const texts = new Set(Array.from({ length: 20 }, (_, s) => compose(input({ seed: s })).opening));
    expect(texts.size).toBeGreaterThan(10);
  });

  test("fills all four fields within their limits", () => {
    for (let s = 0; s < 100; s++) {
      const c = compose(input({ seed: s }));
      expect(c.subject.length).toBeGreaterThan(0);
      expect(c.opening.length).toBeGreaterThan(0);
      expect(c.opening.length).toBeLessThanOrEqual(FIELD_LIMITS.opening);
      expect((c.pressure ?? "").length).toBeLessThanOrEqual(FIELD_LIMITS.pressure);
      expect(c.close.length).toBeLessThanOrEqual(FIELD_LIMITS.close);
      expect(c.fragmentIds).toHaveLength(rolesOf(c.shape).length);
      expect(c.opening + (c.pressure ?? "")).not.toMatch(/[{}]/);
    }
  });

  test("two-things opens with its fixed lead", () => {
    for (let s = 0; s < 200; s++) {
      const c = compose(input({ seed: s }));
      if (c.shape === "two-things") {
        expect(c.opening.startsWith("Two things. ")).toBe(true);
        return;
      }
    }
    throw new Error("two-things never chosen");
  });

  test("never callback on the first send, never stat-callout in F7", () => {
    for (let s = 0; s < 200; s++) {
      expect(compose(input({ seed: s })).shape).not.toBe("callback");
      expect(compose(input({ seed: s, facts: { ...facts, family: "F7", key: "P_FINAL_WEEK" } })).shape).not.toBe("stat-callout");
    }
  });

  test("a day of sends never repeats a shape back to back, caps each at two, and repeats no fragment", () => {
    const ledger: LedgerEntry[] = [];
    const used = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const c = compose(input({ seed: 100 + i, ledger, facts: { ...facts, family: "F3", key: "N_FIRST", sendIndex: String(i) } }));
      const prev = ledger[ledger.length - 1];
      if (prev) expect(c.shape).not.toBe(prev.shape);
      for (const id of c.fragmentIds) {
        expect(used.has(id)).toBe(false);
        used.add(id);
      }
      ledger.push(asEntry(c, i));
    }
    const counts = new Map<string, number>();
    for (const e of ledger) counts.set(e.shape, (counts.get(e.shape) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
  });

  test("a fact said earlier today is not said again", () => {
    const ledger = [{ localDate: DATE, slot: "a", sendIndex: 0, shape: "question", fragmentIds: [], mentions: ["weather"], textHash: "x" }];
    for (let s = 0; s < 100; s++) {
      expect(compose(input({ seed: s, ledger, facts: { ...facts, sendIndex: "1" } })).mentions).not.toContain("weather");
    }
  });

  test("soft minds get soft shapes", () => {
    for (let s = 0; s < 100; s++) {
      expect(SOFT_SHAPES).toContain(compose(input({ seed: s, facts: { ...facts, mind: "fatigue" } })).shape);
    }
  });

  test("allowedShapes relaxes caps rather than returning nothing", () => {
    const shapes = ["stat-callout", "question", "one-liner", "reflection", "micro-task", "quote-riff", "two-things", "callback"];
    const ledger = shapes.flatMap((shape, i) => [0, 1].map((k) => ({ localDate: DATE, slot: `${i}${k}`, sendIndex: i * 2 + k, shape, fragmentIds: [], mentions: [], textHash: `${i}${k}` })));
    const out = allowedShapes({ ...facts, sendIndex: "11" }, historyOf(ledger, DATE));
    expect(out.length).toBeGreaterThan(0);
    expect(out).not.toContain("callback");
  });

  test("avoids a textHash used in the last 30 days", () => {
    const first = compose(input());
    const ledger = [{ ...asEntry(first, 0, "2027-01-01") }];
    expect(compose(input({ ledger })).textHash).not.toBe(first.textHash);
  });

  test("a retry re-renders the stored ids to identical text", () => {
    const c = compose(input({ vars: { name: "Ana", city: "Lisbon" } }));
    expect(renderStored(bank, c.shape, c.fragmentIds, { name: "Ana", city: "Lisbon" })).toEqual({
      subject: c.subject, opening: c.opening, pressure: c.pressure, close: c.close,
    });
  });

  test("renderStored throws when an id has left the bank", () => {
    const c = compose(input());
    expect(() => renderStored(makeBank([], "empty"), c.shape, c.fragmentIds, {})).toThrow();
  });

  test("an empty family cannot compose", () => {
    expect(() => compose(input({ bank: makeBank([], "empty") }))).toThrow(/no shape/);
  });

  test("milestones fire, are reported, and never again once used", () => {
    const m = frag({ id: "ex.mile.001", role: "insight", tier: "milestone", criteria: [{ fact: "slot", op: "eq", value: "prescription" }], tone: ["warm"] });
    const b = makeBank([...bank.fragments, m], "m");
    let fired = 0;
    for (let s = 0; s < 50; s++) {
      const c = compose(input({ bank: b, seed: s }));
      if (c.fragmentIds.includes(m.id)) {
        fired++;
        expect(c.milestoneIds).toEqual([m.id]);
      }
      expect(compose(input({ bank: b, seed: s, milestonesUsed: new Set([m.id]) })).fragmentIds).not.toContain(m.id);
    }
    expect(fired).toBeGreaterThan(0);
  });

  test("a soft mind never repeats today's only gentle suggestion while other suggestions are free", () => {
    const gentle = frag({ id: "ex.sug.gentle.001", role: "suggestion", tone: ["gentle", "warm"], text: "Go gently." });
    const others = Array.from({ length: 10 }, (_, i) => frag({ id: `ex.sug.dry.${i}`, role: "suggestion", tone: ["dry", "warm"], text: `Go dry ${i}.` }));
    const b = makeBank([...bank.fragments.filter((f) => !(f.role === "suggestion" && f.family.includes("F1"))), gentle, ...others], "g");
    // Earlier sends spend the caps of every soft shape without a suggestion, so only question and micro-task remain.
    const ledger = ["one-liner", "reflection", "callback", "one-liner", "reflection", "callback"].map((shape, i) => ({
      localDate: DATE, slot: `s${i}`, sendIndex: i, shape, fragmentIds: i === 0 ? [gentle.id] : [], mentions: [], textHash: `x${i}`,
    }));
    for (let s = 0; s < 60; s++) {
      const c = compose(input({ bank: b, seed: s, ledger, facts: { ...facts, mind: "fatigue", sendIndex: "6" } }));
      expect(["question", "micro-task"]).toContain(c.shape);
      expect(c.fragmentIds).not.toContain(gentle.id);
    }
  });

  test("tries another shape before stating a fact twice in one message", () => {
    // Every workAck and insight mentions accToday, so only shapes that use one of them can fill cleanly.
    const b = makeBank(
      bank.fragments.map((f) => (f.family.includes("F1") && (f.role === "workAck" || f.role === "insight") ? { ...f, mentions: ["accToday"] } : f)),
      "acc",
    );
    for (let s = 0; s < 60; s++) {
      const c = compose(input({ bank: b, seed: s }));
      const n = c.fragmentIds.filter((id) => b.byId.get(id)!.mentions.includes("accToday")).length;
      expect(n).toBeLessThanOrEqual(1);
    }
  });

  test("a cell without suggestions or callbacks relaxes the shape caps rather than failing", () => {
    const b = makeBank(bank.fragments.filter((f) => !(f.family.includes("F1") && (f.role === "suggestion" || f.role === "callback"))), "nosugg");
    const ledger: LedgerEntry[] = [];
    for (let i = 0; i < 12; i++) {
      const c = compose(input({ bank: b, seed: 300 + i, ledger, facts: { ...facts, sendIndex: String(i) } }));
      if (ledger.length) expect(c.shape).not.toBe(ledger[ledger.length - 1].shape);
      ledger.push(asEntry(c, i));
    }
  });

  test("render is strict about vars", () => {
    expect(renderFragment("In {city}.", { city: "Oslo" })).toBe("In Oslo.");
    expect(() => renderFragment("In {city}.", {})).toThrow(/city/);
  });
});
