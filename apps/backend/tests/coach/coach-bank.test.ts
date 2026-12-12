// The coach on the fragment bank: utterances persisted before sending, retries
// that repeat themselves exactly, and the old lines whenever the bank is off,
// missing or broken.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../../src/lib/db";
import { resetDb } from "../helpers/test-db";
import { setupPlanWithTasks } from "../helpers/fixtures";
import { previewCoach, runCoachForPlan } from "../../src/lib/FUNC-coach";
import { resetCoachBankCache } from "../../src/core/coach-bank/index";
import type { Mail } from "../../src/lib/FUNC-mail";

const FIX = join(process.cwd(), "src", "core", "coach-bank", "__fixtures__");
const OK_BANK = join(FIX, "bank-ok");
const fixture = JSON.parse(readFileSync(join(OK_BANK, "ex.json"), "utf8")) as { fragments: Array<{ role: string; text: string }> };
const SUBJECTS = new Set(fixture.fragments.filter((f) => f.role === "subject").map((f) => f.text));

const MORNING = new Date("2027-01-04T07:00:00Z");
const NIGHT = new Date("2027-01-04T23:00:00Z");

async function bankPlan(coachBank: boolean | "unset" = true): Promise<string> {
  const { planId } = await setupPlanWithTasks({ timeZone: "UTC" });
  if (coachBank !== "unset") await db.studyPlan.update({ where: { id: planId }, data: { tuning: { coachBank } } });
  return planId;
}

function capture() {
  const mails: Mail[] = [];
  return { mails, sender: async (m: Mail) => void mails.push(m) };
}

describe("coach on the fragment bank", () => {
  beforeEach(async () => {
    await resetDb();
    process.env.COACH_BANK_DIR = OK_BANK;
    resetCoachBankCache();
  });
  afterEach(() => {
    delete process.env.COACH_BANK_DIR;
    resetCoachBankCache();
  });

  test("a send composes from the bank and writes its utterance first", async () => {
    const planId = await bankPlan();
    const { mails, sender } = capture();
    const out = await runCoachForPlan(planId, MORNING, sender);
    expect(out.sent).toEqual(["prescription"]);
    expect(SUBJECTS.has(mails[0].subject)).toBe(true);

    const rows = await db.coachUtterance.findMany({ where: { planId } });
    expect(rows).toHaveLength(1);
    const u = rows[0];
    expect(u).toMatchObject({ localDate: "2027-01-04", slot: "prescription", sendIndex: 0 });
    expect(u.dialogueKey).toMatch(/^P_/);
    expect(u.fragmentIds.length).toBeGreaterThanOrEqual(3);
    expect(u.bankVersion).toMatch(/^[0-9a-f]{8}$/);
    // EmailSend still records the key.
    expect((await db.emailSend.findFirstOrThrow({ where: { planId, slot: "prescription" } })).dialogueKey).toBe(u.dialogueKey);
    expect(mails[0].text).not.toMatch(/[{}@]/);
  });

  test("a retry re-renders the stored fragments to the same text", async () => {
    const planId = await bankPlan();
    const failed: Mail[] = [];
    const first = await runCoachForPlan(planId, MORNING, async (m) => {
      failed.push(m);
      throw new Error("smtp refused");
    });
    expect(first.failed).toEqual(["prescription"]);
    const stored = await db.coachUtterance.findFirstOrThrow({ where: { planId } });

    const { mails, sender } = capture();
    const second = await runCoachForPlan(planId, new Date("2027-01-04T07:15:00Z"), sender);
    expect(second.sent).toEqual(["prescription"]);
    expect(mails[0].subject).toBe(failed[0].subject);
    expect(mails[0].text).toBe(failed[0].text);
    const again = await db.coachUtterance.findMany({ where: { planId } });
    expect(again).toHaveLength(1);
    expect(again[0].fragmentIds).toEqual(stored.fragmentIds);
  });

  test("the day's sends share no fragment and each one is in the ledger", async () => {
    const planId = await bankPlan();
    await runCoachForPlan(planId, MORNING, async () => {});
    await runCoachForPlan(planId, NIGHT, async () => {});
    const rows = await db.coachUtterance.findMany({ where: { planId }, orderBy: { sendIndex: "asc" } });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const ids = rows.flatMap((r) => r.fragmentIds);
    expect(new Set(ids).size).toBe(ids.length);
    expect(rows[0].sendIndex).toBeLessThan(rows[rows.length - 1].sendIndex);
  });

  test("preview shows the stored line once sent and writes nothing before", async () => {
    const planId = await bankPlan();
    const before = await previewCoach(planId, MORNING, { slot: "prescription" });
    expect(SUBJECTS.has(before.message!.subject)).toBe(true);
    expect(await db.coachUtterance.count({ where: { planId } })).toBe(0);

    const { mails, sender } = capture();
    await runCoachForPlan(planId, MORNING, sender);
    const after = await previewCoach(planId, MORNING, { slot: "prescription" });
    expect(after.message!.subject).toBe(mails[0].subject);
  });

  test("a broken bank falls back to the old lines and says so once", async () => {
    process.env.COACH_BANK_DIR = join(FIX, "bank-bad");
    resetCoachBankCache();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const planId = await bankPlan();
    const { mails, sender } = capture();
    const out = await runCoachForPlan(planId, MORNING, sender);
    expect(out.sent).toEqual(["prescription"]);
    expect(SUBJECTS.has(mails[0].subject)).toBe(false);
    expect(await db.coachUtterance.count({ where: { planId } })).toBe(0);
    expect(error.mock.calls.some((c) => String(c[0]).includes("fragment bank invalid"))).toBe(true);
    error.mockRestore();
  });

  test("an empty bank directory falls back too", async () => {
    process.env.COACH_BANK_DIR = join(FIX, "does-not-exist");
    resetCoachBankCache();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const planId = await bankPlan();
    const out = await runCoachForPlan(planId, MORNING, async () => {});
    expect(out.sent).toEqual(["prescription"]);
    expect(await db.coachUtterance.count({ where: { planId } })).toBe(0);
    error.mockRestore();
  });

  test("tuning.coachBank false keeps the plan on the old lines", async () => {
    const planId = await bankPlan(false);
    const { mails, sender } = capture();
    await runCoachForPlan(planId, MORNING, sender);
    expect(SUBJECTS.has(mails[0].subject)).toBe(false);
    expect(await db.coachUtterance.count({ where: { planId } })).toBe(0);
  });

  test("a plan without the switch uses the default (off until rollout)", async () => {
    const planId = await bankPlan("unset");
    await runCoachForPlan(planId, MORNING, async () => {});
    expect(await db.coachUtterance.count({ where: { planId } })).toBe(0);
  });
});
