import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fragmentSchema, type Fragment } from "./schema.ts";
import {
  checkCopy,
  checkFloors,
  countOutcomes,
  extractVars,
  findDuplicates,
  jaccard,
  lintFragment,
  renderText,
  trigrams,
  validateBankFile,
  validateFull,
} from "./validate.ts";

const frag = (patch: Record<string, unknown> = {}): Fragment =>
  fragmentSchema.parse({
    id: "s09.ack.q.001",
    role: "workAck",
    family: ["F4"],
    tier: "contextual",
    weight: 4,
    tone: ["dry"],
    criteria: [{ fact: "qToday", op: "gte", value: "10-29" }],
    mentions: ["qToday"],
    text: "{qToday} questions today. I counted them myself.",
    ...patch,
  });

const rules = (f: Fragment, slice = "s09") => lintFragment(f, { slice }).filter((i) => i.level === "error").map((i) => i.rule);

describe("render and vars", () => {
  it("extracts vars and flags broken braces", () => {
    expect(extractVars("{a} and {bB2}").names).toEqual(["a", "bB2"]);
    expect(extractVars("{a b}").problems).toHaveLength(1);
    expect(extractVars("open { brace").problems).toHaveLength(1);
  });
  it("renders known vars and leaves unknown ones", () => {
    expect(renderText("{x} and {y}", { x: "1" })).toBe("1 and {y}");
  });
});

describe("copy rules", () => {
  it.each([
    ["em dash", "Fine \u2014 really."],
    ["en dash", "Fine \u2013 really."],
    ["double hyphen", `Fine ${"-".repeat(2)} really.`],
    ["spaced hyphen", "Fine - really."],
    ["digits", "Do 3 tasks."],
    ["caps", "This is HUGE."],
    ["american", "My favorite color."],
    ["feeling", "You seem tired today."],
    ["guilt", "Why bother, really."],
    ["emoji", "Nice \u{1F600}"],
    ["double space", "Two  spaces."],
  ])("rejects %s", (_l, text) => {
    expect(checkCopy(text).some((i) => i.level === "error")).toBe(true);
  });
  it("allows acronyms, hyphenated words and vars with digits around", () => {
    expect(checkCopy("The CFA, the LOS and an EOC set. Well-earned, {qToday} times.")).toEqual([]);
  });
});

describe("lintFragment", () => {
  it("passes a clean fragment", () => {
    expect(rules(frag())).toEqual([]);
  });
  it("requires the slice prefix and ownership", () => {
    expect(rules(frag(), "s08")).toEqual(expect.arrayContaining(["id.prefix", "slice.role"]));
    expect(rules(frag({ family: ["F6"] }))).toContain("slice.family");
  });
  it("bans {name} and unknown vars", () => {
    expect(rules(frag({ text: "Hello {name}." }))).toContain("vars.banned");
    expect(rules(frag({ text: "Hello {nobody}." }))).toContain("vars.unknown");
  });
  it("needs the var's fact in mentions", () => {
    expect(rules(frag({ mentions: [] }))).toContain("vars.mentions");
  });
  it("needs criteria to guard a var", () => {
    expect(rules(frag({ criteria: [] }))).toContain("vars.guard");
    expect(
      rules(frag({ id: "s08.obs.city.001", role: "observation", mentions: ["hasCity"], criteria: [], text: "Morning in {city}." }), "s08"),
    ).toContain("vars.guard");
  });
  it("accepts mockScore when mockAgo excludes never", () => {
    const f = frag({ criteria: [{ fact: "mockAgo", op: "lte", value: "8+" }], mentions: ["mockBand"], text: "Last mock: {mockScore}%. Noted." });
    expect(rules(f)).toEqual([]);
  });
  it("enforces the length limit on the rendered text", () => {
    expect(rules(frag({ text: `{qToday} ${"very ".repeat(30)}good.` }))).toContain("length");
  });
  it("flags contradictory and family-unreachable criteria", () => {
    expect(rules(frag({ criteria: [{ fact: "qToday", op: "gte", value: "10-29" }, { fact: "key", op: "eq", value: "P_NORMAL" }] }))).toContain("criteria.family");
  });
  it("keeps F7 warm and free of pressure criteria", () => {
    const f = frag({ id: "s07.ins.x.001", role: "insight", family: ["F7"], tone: ["sharp"], criteria: [{ fact: "behind", op: "gte", value: "1-2" }], mentions: [], text: "Nearly there." });
    expect(rules(f, "s07")).toEqual(expect.arrayContaining(["f7.pressure", "f7.tone"]));
  });
  it("checks opener forms and shape lists", () => {
    const open = (p: Record<string, unknown>) =>
      frag({ id: "s01.open.x.001", role: "opener", family: ["F1"], criteria: [], mentions: [], text: "Here we are again.", ...p });
    expect(rules(open({ form: "question" }), "s01")).toContain("form");
    expect(rules(open({ shapes: ["reflection"] }), "s01")).toContain("shapes");
    expect(rules(open({ shapes: ["quote-riff"] }), "s01")).toContain("shapes");
    expect(rules(open({ form: "question", text: "Shall we?", shapes: ["question"] }), "s01")).toEqual([]);
  });
  it("needs callbacks to read the ledger", () => {
    const cb = frag({ id: "s12.cb.x.001", role: "callback", criteria: [], mentions: [], text: "As I said earlier." });
    expect(rules(cb, "s12")).toContain("callback");
    expect(rules(frag({ ...cb, criteria: [{ fact: "said.weather", op: "eq", value: true }], text: "I said it {earlierSlot}." }), "s12")).toEqual([]);
  });
});

describe("duplicates", () => {
  it("trigram Jaccard is 1 for equal text and low for different text", () => {
    expect(jaccard(trigrams("Same words here."), trigrams("same words, here"))).toBe(1);
    expect(jaccard(trigrams("The desk awaits."), trigrams("Rain over the harbour all day."))).toBeLessThan(0.3);
  });
  it("flags ids, exact and near duplicates", () => {
    const a = frag();
    const b = frag({ id: "s09.ack.q.002", text: "{qToday} questions today. I counted them all myself." });
    const c = frag({ id: "s09.ack.q.003", text: "{qToday} questions today. I counted them myself!" });
    const issues = findDuplicates([a, b, c, a].map((fragment) => ({ fragment, file: "s09.json" })));
    const kinds = issues.map((i) => i.rule);
    expect(kinds).toEqual(expect.arrayContaining(["dup.id", "dup.near", "dup.exact"]));
  });
  it("cross-file mode skips same-file pairs", () => {
    const a = frag();
    const b = frag({ id: "s09.ack.q.002", text: "{qToday} questions today. I counted them all myself." });
    expect(findDuplicates([a, b].map((fragment) => ({ fragment, file: "s09.json" })), { crossFileOnly: true })).toEqual([]);
  });
});

describe("file and full mode", () => {
  it("the worked example is clean", () => {
    const json = JSON.parse(readFileSync(join(__dirname, "bank", "example.json"), "utf8"));
    const rep = validateBankFile(json, "example.json");
    expect(rep.issues).toEqual([]);
    expect(rep.fragments).toHaveLength(5);
  });
  it("reports schema errors with the fragment id", () => {
    const rep = validateBankFile({ slice: "s09", fragments: [{ ...frag(), weight: 12 }] }, "s09.json");
    expect(rep.issues[0]).toMatchObject({ rule: "schema", id: "s09.ack.q.001" });
  });
  it("needs the declared slice to match the file name", () => {
    const rep = validateBankFile({ slice: "s08", fragments: [frag({ id: "s08.ack.q.001" })] }, "s09.json");
    expect(rep.issues.map((i) => i.rule)).toContain("file.slice");
  });
  it("counts openers x reachable cores per family", () => {
    const open = (i: number) => frag({ id: `s04.open.x.${String(i).padStart(3, "0")}`, role: "opener", criteria: [], mentions: [], text: `Opener ${i}` });
    const core = (i: number, crit: unknown[] = []) =>
      frag({ id: `s09.ack.x.${String(i).padStart(3, "0")}`, criteria: crit, mentions: [], text: `Core ${i}` });
    const fr = [open(1), open(2), core(1), core(2), core(3, [{ fact: "key", op: "eq", value: "P_NORMAL" }])];
    const f4 = countOutcomes(fr).find((c) => c.family === "F4")!;
    expect(f4.openers).toBe(2);
    expect(f4.cores).toBe(2);
    expect(f4.strict).toBe(4);
  });
  it("floors fail on a thin bank and pass on a thick one", () => {
    const mk = (role: string, n: number) =>
      Array.from({ length: n }, (_, i) => frag({ id: `s03.${role}.x.${String(i).padStart(3, "0")}`, role, family: ["F3"], criteria: [], mentions: [], text: `${role} ${i}` }));
    const thin = checkFloors(mk("subject", 5), 50).find((r) => r.family === "F3")!;
    expect(thin.failing).toBe(50);
    const thick = checkFloors([...mk("subject", 12), ...mk("opener", 12), ...mk("insight", 24)], 50).find((r) => r.family === "F3")!;
    expect(thick.failing).toBe(0);
  });
  it("full mode fails an empty bank on counts", () => {
    const rep = validateFull([], { vectors: 70 });
    expect(rep.errors).toBeGreaterThan(0);
    expect(rep.crossIssues.some((i) => i.rule === "count.strict")).toBe(true);
  });
});

describe("key-consistent vectors", () => {
  it("every sampled vector is a day that could send its key", async () => {
    const { sampleVectors } = await import("./validate.ts");
    const { FAMILIES, keyFits } = await import("./facts.ts");
    for (const fam of FAMILIES) {
      for (const v of sampleVectors(fam, 300, 7)) expect(keyFits(String(v.key), v)).toBe(true);
    }
  });

  it("endgame keys only fit their horizon, rest keys only a rest day", async () => {
    const { keyFits } = await import("./facts.ts");
    expect(keyFits("D_EXAM_EVE", { horizon: "exam-eve" })).toBe(true);
    expect(keyFits("D_EXAM_EVE", { horizon: "far" })).toBe(false);
    expect(keyFits("N_FINAL_WEEK", { horizon: "final-week", dayShape: "normal" })).toBe(true);
    expect(keyFits("N_FIRST", { horizon: "final-week", dayShape: "normal" })).toBe(false);
    expect(keyFits("P_REST_MID", { horizon: "far", dayShape: "rest", holiday: "mid-break" })).toBe(true);
    expect(keyFits("P_REST_MID", { horizon: "far", dayShape: "rest", holiday: "none" })).toBe(false);
  });
});
