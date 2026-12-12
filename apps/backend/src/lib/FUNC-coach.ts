// The sender: the only impure layer of the email coach. Composes the four
// pure layers (slots, coach-state, coach-dialogue, the renderer) with real
// data and sends exactly once per (plan, local date, slot).
//
// The order of operations below is load bearing, not incidental:
//   1. resolve due slots from the plan's own timezone
//   2. honour emailCoach (off / debrief-only / all)
//   3. regenerate the plan FIRST when a streak demands it; abort the whole
//      run on failure, because a coach emailing a stale list is worse than
//      silence
//   4. classify state, pick the dialogue, skip (not fail) on a null pick
//   5. claim the EmailSend row inside a transaction before sending, so a
//      concurrent or retried run loses the race instead of duplicating
//   6. send; record sentAt on success, failedAttempts/lastError on failure,
//      and never let a send failure touch plan state
import { db } from "./db";
import { sendMail, type Mail } from "./FUNC-mail";
import { generateHorizon } from "./FUNC-schedule";
import { renderCoachMail, type ComposedDialogue, type MailData, type MailTask } from "./FUNC-mail-render";
import { dueSlots, localDateFor, parseSchedule, type DaySlot, type Slot } from "../core/slots";
import { classify, type CoachInput } from "../core/coach-state";
import { daySlots, messagesFor } from "../core/coach-ladder";
import { greetingName, ladderFacts, type LadderFacts } from "../core/coach-facts";
import { getProjection, stepOf, type Projection } from "./FUNC-projection";
import { dialogueFor, type DialogueKey, type DialogueVars, type LineContext } from "../core/coach-dialogue";
import { hoursOn, parsePeriods, type AvailabilityPeriod } from "../core/availability";
import { missedStudyDays, type WeeklyAvailability } from "../core/pace";
import { holidayFacts } from "../core/holiday";
import { unsubscribeUrl } from "./FUNC-unsubscribe";
import { splitLoggedWork } from "../core/logged-work";
import { weatherTags, type Observation } from "../core/weather";
import { coachBankEnabled, compose, getCoachBank, renderStored, type LedgerEntry } from "../core/coach-bank/index";
import { buildDayFacts, slotFacts, streakRun, type DayFacts } from "../core/coach-bank/query";
import { seedFor } from "../core/coach-bank/rng";
import type { Shape } from "../core/coach-bank/facts";
import { observationFor } from "./FUNC-weather";
// Namespace import, not destructured, matching the convention this codebase
// documents in FUNC-push.ts and cron/tick/route.ts: a destructured value import
// binds the function at import time, before any spy is installed, so a test
// spying on pushModule.sendPushToUser would never intercept the call made here.
import * as pushModule from "./FUNC-push";
import type { PushPayload } from "./FUNC-push";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Date.UTC's getDay() ordering (0 = Sunday); same convention core/pace.ts and
// FUNC-schedule.ts both use for plan dates, duplicated here per this
// codebase's existing pattern of not sharing these tiny helpers across files
// (see cron/tick/route.ts, progress/route.ts).

const KIND_LABELS: Record<string, string> = {
  read: "Reading",
  "answer-review": "Answer review",
  "content-notes": "Notes",
  "content-video": "Lecture",
  eocq: "End-of-chapter questions",
  questions: "Practice questions",
  seminar: "Seminar",
  review: "Review",
  mock: "Mock exam",
  "mock-review": "Mock review",
};

function startOfUTCDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function addUTCDays(d: Date, days: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days));
}

function toISODate(d: Date): string {
  return startOfUTCDay(d).toISOString().slice(0, 10);
}

type Sender = (mail: Mail) => Promise<void>;

type TodayTask = {
  id: string;
  kind: string;
  readingIds: string[];
  estimatedMinutes: number;
  status: string;
  insertedBecause: string | null;
};

/** Consecutive missed study days immediately before `yesterday`, walking
 * back no further than the plan's own start. Reuses missedStudyDays (the
 * spec: "the existing missedStudyDays already computes correctly") twice
 * over the same window: once with the real logs to find what was missed,
 * once with none at all to find which days were study days in the first
 * place (a non-study day must never break or extend the streak). */
async function computeStreakDays(
  planId: string,
  weeklyAvailability: Record<string, number>,
  periods: AvailabilityPeriod[],
  startDate: Date,
  yesterday: Date,
): Promise<number> {
  const from = startOfUTCDay(startDate);
  if (yesterday.getTime() < from.getTime()) return 0;

  const [logs, holidayRows] = await Promise.all([
    db.studyLogEntry.findMany({ where: { planId }, select: { date: true } }),
    db.planHoliday.findMany({ where: { planId } }),
  ]);
  const loggedDates = logs.map((l) => l.date);
  const holidays = holidayRows.filter((h) => !h.released).map((h) => ({ start: h.startDate, end: h.endDate }));
  const availability = weeklyAvailability as unknown as WeeklyAvailability;

  const missedSet = new Set(missedStudyDays(availability, loggedDates, { from, to: yesterday }, holidays, periods));
  const studyDaySet = new Set(missedStudyDays(availability, [], { from, to: yesterday }, holidays, periods));

  let streakDays = 0;
  let cursor = yesterday;
  while (cursor.getTime() >= from.getTime()) {
    const iso = toISODate(cursor);
    if (studyDaySet.has(iso)) {
      if (missedSet.has(iso)) {
        streakDays++;
      } else {
        break; // a logged study day stops the streak
      }
    }
    cursor = addUTCDays(cursor, -1);
  }
  return streakDays;
}

function titleForTask(task: TodayTask, readingNames: Map<string, string>): string {
  const names = task.readingIds.map((id) => readingNames.get(id)).filter((n): n is string => !!n);
  const label = KIND_LABELS[task.kind] ?? task.kind;
  return names.length > 0 ? `${names.join(", ")} (${label})` : label;
}

/** Unweighted LOS coverage for this plan's level: fraction of LOS with at
 * least one log entry on this plan. The weighted version (pace.ts's
 * weightedCoveragePercent) needs a full topic-weight join this composition
 * layer doesn't otherwise need; unweighted is an honest simplification for
 * the coach's own copy, not a claim of exactness. */
async function coveragePercentFor(planId: string, levelId: string): Promise<number> {
  const totalLos = await db.lOS.count({ where: { reading: { topic: { levelId } } } });
  if (totalLos === 0) return 0;
  const coveredLos = await db.lOS.count({
    where: { reading: { topic: { levelId } }, logs: { some: { planId } } },
  });
  return Math.round((coveredLos / totalLos) * 100);
}

function isUniqueConstraintViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "P2002";
}

/** Records why a delivery failed, against the row that was claimed for it. */
async function recordFailure(id: string, err: unknown): Promise<void> {
  await db.emailSend.update({
    where: { id },
    data: {
      failedAttempts: { increment: 1 },
      lastError: err instanceof Error ? err.message : String(err),
    },
  });
}

/** A failed delivery is retried on later runs up to this many attempts. */
const MAX_SEND_ATTEMPTS = 3;

/** Claims the (planId, localDate, slot, channel) row before anything is sent. The
 * unique index is the actual guard: a concurrent or retried run loses the
 * race here, inside the DB, rather than by any application-level check that
 * could itself race.
 *
 * An existing row is re-claimed only when its last attempt recorded a failure.
 * Clearing lastError is the claim: a second run racing for the same retry finds
 * it already null and gets nothing. A row with no recorded failure is an
 * attempt still in flight (or one that crashed mid-send) and is never touched,
 * since sending it again could deliver twice. */
async function claimSend(
  planId: string,
  localDate: string,
  slot: Slot,
  channel: "email" | "push",
  dialogueKey: string,
): Promise<{ id: string } | null> {
  try {
    return await db.$transaction((tx) =>
      tx.emailSend.create({ data: { planId, localDate, slot, channel, dialogueKey } }),
    );
  } catch (err) {
    if (!isUniqueConstraintViolation(err)) throw err;
  }
  const retry = await db.emailSend.updateMany({
    where: {
      planId,
      localDate,
      slot,
      channel,
      sentAt: null,
      lastError: { not: null },
      failedAttempts: { lt: MAX_SEND_ATTEMPTS },
    },
    data: { lastError: null, dialogueKey },
  });
  if (retry.count === 0) return null;
  return db.emailSend.findFirstOrThrow({
    where: { planId, localDate, slot, channel },
    select: { id: true },
  });
}

/**
 * What one run did, per channel.
 *
 * `sent`/`failed` stay email-only and keep their original names so existing
 * callers are unaffected; push gets its own pair. `skipped` is shared and means
 * "no delivery on any channel", the only sense in which a slot is truly
 * skipped.
 */
export type CoachRunResult = {
  sent: Slot[];
  skipped: Slot[];
  failed: Slot[];
  pushSent: Slot[];
  pushFailed: Slot[];
};

/**
 * Which slots a preference allows. The closed set is documented on the
 * StudyPlan columns; an unrecognised value falls through to "all" rather than
 * to silence, because silence is the failure mode a candidate cannot see and
 * therefore cannot report.
 */
function slotsAllowedBy(preference: string, due: Slot[]): Slot[] {
  if (preference === "off") return [];
  if (preference === "debrief-only") return due.filter((s) => s === "debrief");
  return due;
}

// The day's slot list, per plan, local date and schedule. Building it costs a state read and a
// projection, so once it is known and every due slot is sent a sweep tick skips the plan outright.
const DAY_SLOTS_MAX = 2000;
const daySlotCache = new Map<string, DaySlot[]>();
const daySlotKey = (planId: string, localDate: string, schedule: unknown) =>
  `${planId}|${localDate}|${JSON.stringify(schedule)}`;
function rememberDaySlots(key: string, slots: DaySlot[]) {
  daySlotCache.delete(key);
  daySlotCache.set(key, slots);
  if (daySlotCache.size > DAY_SLOTS_MAX) daySlotCache.delete(daySlotCache.keys().next().value!);
}

export async function runCoachForPlan(
  planId: string,
  now: Date,
  sender: Sender = sendMail,
): Promise<CoachRunResult> {
  const plan = await db.studyPlan.findUniqueOrThrow({ where: { id: planId } });
  const localDate = localDateFor(now, plan.timeZone);
  const todayDate = new Date(localDate + "T00:00:00Z");
  const yesterday = addUTCDays(todayDate, -1);

  const existingSends = await db.emailSend.findMany({ where: { planId, localDate } });
  const sentOn = (channel: string): Set<Slot> =>
    new Set(
      existingSends
        .filter((row) => row.channel === channel && row.sentAt !== null)
        .map((row) => row.slot as Slot),
    );

  const schedule = parseSchedule(plan.coachSchedule);
  // Before the first anchor nothing can be due, ladder or not: the cheap exit.
  const anchorsDue = dueSlots(now, plan.timeZone, [], schedule);

  const sent: Slot[] = [];
  const skipped: Slot[] = [];
  const failed: Slot[] = [];
  const pushSent: Slot[] = [];
  const pushFailed: Slot[] = [];

  if (anchorsDue.length === 0 || (plan.emailCoach === "off" && plan.pushCoach === "off")) {
    skipped.push(...anchorsDue);
    return { sent, skipped, failed, pushSent, pushFailed };
  }

  // Deliberately not pre-filtered by what has already gone out, because what
  // counts as sent now differs per channel. Each channel filters its own list
  // below, and the atomic claim stays the real guard either way.
  const emailAlready = sentOn("email");
  const pushAlready = sentOn("push");
  const wanted = (due: Slot[]) => ({
    emailSlots: slotsAllowedBy(plan.emailCoach, due).filter((s) => !emailAlready.has(s)),
    pushSlots: slotsAllowedBy(plan.pushCoach, due).filter((s) => !pushAlready.has(s)),
  });
  const anchorWanted = wanted(anchorsDue);
  const anchorCandidates = anchorsDue.filter(
    (s) => anchorWanted.emailSlots.includes(s) || anchorWanted.pushSlots.includes(s),
  );

  // Cheap exit: with the day's list known, a plan whose due slots are all sent costs no more queries.
  const slotKey = daySlotKey(planId, localDate, schedule);
  const knownSlots = daySlotCache.get(slotKey);
  if (knownSlots) {
    const dueKnown = dueSlots(now, plan.timeZone, [], schedule, knownSlots);
    const { emailSlots: e, pushSlots: p } = wanted(dueKnown);
    const open = dueKnown.filter((s) => e.includes(s) || p.includes(s));
    if (open.length === 0) {
      skipped.push(...dueKnown);
      return { sent, skipped, failed, pushSent, pushFailed };
    }
  }

  const weeklyAvailability = plan.weeklyAvailability as Record<string, number>;
  const streakDays = await computeStreakDays(planId, weeklyAvailability, parsePeriods(plan.availabilityPeriods), plan.startDate, yesterday);

  let droppedCount = 0;
  if (anchorCandidates.includes("prescription") && streakDays >= 1) {
    try {
      const result = await generateHorizon(planId, localDate);
      droppedCount = result.deleted;
    } catch (err) {
      // The whole point of the email is that the list is current. A coach
      // emailing yesterday's list is worse than silence: abort entirely,
      // not just the prescription slot. Nothing is claimed, so the next sweep
      // tries again; logged because otherwise this reads as a mute coach.
      console.error(`FUNC-coach: regenerating plan ${planId} failed, sending nothing`, err);
      return { sent: [], skipped: anchorCandidates, failed: [], pushSent: [], pushFailed: [] };
    }
  }

  // No placeholder fallback for the app URL: a deployment missing it would
  // send mail in which every link, unsubscribe included, is dead.
  const appUrl = process.env.FRONTEND_BASE_URL;
  if (!appUrl) {
    console.error(
      `FUNC-coach: FRONTEND_BASE_URL is not set, refusing to send for plan ${planId}. ` +
        `Every link in the email, unsubscribe included, would be dead.`,
    );
    return { sent: [], skipped: anchorCandidates, failed: [], pushSent: [], pushFailed: [] };
  }

  const built = await buildCoachContext(plan, now, localDate, streakDays, droppedCount, appUrl);
  const { state, vars, mailData, context, user, emailUnsubscribe, slots } = built;

  // The ladder's own list: anchors plus whatever midday and extras today's
  // state earns. Slots already sent are filtered per channel below and again by
  // the claim, so a recomputed list never re-sends.
  rememberDaySlots(slotKey, slots);
  const due = dueSlots(now, plan.timeZone, [], schedule, slots);
  const { emailSlots, pushSlots } = wanted(due);

  // Any slot either channel still wants. Everything expensive below
  // (classifying state, building the mail) runs once and feeds both channels,
  // so it is gated on the union rather than per channel.
  const candidateSlots = due.filter((s) => emailSlots.includes(s) || pushSlots.includes(s));
  skipped.push(...due.filter((s) => !candidateSlots.includes(s)));

  if (candidateSlots.length === 0) {
    return { sent, skipped, failed, pushSent, pushFailed };
  }

  // Once the exam has passed the coach signs off, exactly once, and then stops.
  // The uniqueness guard is per local DATE, so without this the sign-off, whose
  // own copy says there will be no further emails, would be sent every single
  // morning for the rest of the plan's life.
  let signedOff = false;
  if (state.horizon === "past") {
    signedOff =
      (await db.emailSend.count({ where: { planId, dialogueKey: "P_PAST" } })) > 0;
  }

  // Push is not claimed without a device, so a phone registered later the
  // same day still receives the slot instead of finding it already "sent".
  const hasDevice = (await db.pushSubscription.count({ where: { userId: plan.userId } })) > 0;

  for (const slot of candidateSlots) {
    const key = dialogueFor(slot, state);
    if (key === null) {
      skipped.push(slot);
      continue;
    }
    if (key === "P_PAST" && signedOff) {
      skipped.push(slot);
      continue;
    }

    // Rendered ONCE for both channels. Two render calls could legitimately pick
    // different variants, since the picker rotates by date, and the candidate
    // would then get a notification contradicting their inbox.
    //
    // localDate is what rotates the variant, and the context is what lets the
    // horizon, phase and weather tags narrow the pool. Omitting either would
    // collapse every pool to one fixed line for the life of the plan.
    //
    // With the fragment bank on, the composed line is persisted before any
    // send, so both channels and every retry render the same fragment ids.
    const composed = await bankLine(planId, built, localDate, slot, key, true);
    const { subject, html, text, push } = renderCoachMail(
      key,
      vars,
      mailData,
      localDate,
      context,
      // Tagged per slot so the three daily notifications coexist instead of
      // replacing one another, while a retry of the same slot still collapses
      // into one.
      `coach-${slot}`,
      composed ?? undefined,
    );

    let claimedEither = false;

    if (emailSlots.includes(slot)) {
      const claimed = await claimSend(planId, localDate, slot, "email", key);
      if (claimed) {
        claimedEither = true;
        try {
          await sender({
            to: user.email,
            subject,
            html,
            text,
            priority: "high",
            headers: {
              // RFC 8058 one-click. The Post header is what turns the
              // List-Unsubscribe URL into Gmail's and Outlook's own native
              // control, and it POSTs, which is why the route separates a GET
              // that confirms from a POST that acts.
              "List-Unsubscribe": `<${emailUnsubscribe}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
          });
          await db.emailSend.update({ where: { id: claimed.id }, data: { sentAt: now } });
          sent.push(slot);
        } catch (err) {
          await recordFailure(claimed.id, err);
          failed.push(slot);
        }
      }
    }

    // An independent delivery with its own claim. A candidate with email off
    // and push on must still receive exactly one notification per slot per day,
    // and a bounced email must not suppress the phone: same message, different
    // send.
    if (pushSlots.includes(slot) && hasDevice) {
      const claimed = await claimSend(planId, localDate, slot, "push", key);
      if (claimed) {
        claimedEither = true;
        try {
          const result = await pushModule.sendPushToUser(plan.userId, { ...push, urgent: true });
          if (result.delivered === 0) {
            throw new Error(`no device accepted the push (${result.failed} failed)`);
          }
          await db.emailSend.update({ where: { id: claimed.id }, data: { sentAt: now } });
          pushSent.push(slot);
        } catch (err) {
          await recordFailure(claimed.id, err);
          pushFailed.push(slot);
        }
      }
    }

    // Neither channel claimed: both lost the race to a concurrent or earlier
    // run of this exact slot.
    if (!claimedEither) {
      skipped.push(slot);
    }
  }

  return { sent, skipped, failed, pushSent, pushFailed };
}

export type CoachContext = {
  /** The day's send list from the ladder, in time order. */
  slots: DaySlot[];
  state: ReturnType<typeof classify>;
  vars: DialogueVars;
  mailData: MailData;
  context: LineContext;
  user: { id: string; email: string };
  emailUnsubscribe: string;
  /** Fragment bank inputs, null when the plan has the bank switched off or its facts failed to load. */
  bank: CoachBankContext | null;
};

export type CoachBankContext = {
  day: DayFacts;
  /** The last 30 days of utterances, oldest first; the send loop appends as it composes. */
  ledger: LedgerEntry[];
  milestones: Set<string>;
};

/**
 * Everything the coach knows about a plan's day: its state and the variables
 * its copy needs. Shared by the real run and the preview, so a preview shows
 * exactly what a send would. Reads only; regeneration is the caller's call.
 */
export async function buildCoachContext(
  plan: Awaited<ReturnType<typeof db.studyPlan.findUniqueOrThrow>>,
  now: Date,
  localDate: string,
  streakDays: number,
  droppedCount: number,
  appUrl: string,
): Promise<CoachContext> {
  const planId = plan.id;
  const todayDate = new Date(localDate + "T00:00:00Z");
  const weeklyAvailability = plan.weeklyAvailability as Record<string, number>;

  const todayTasks: TodayTaskRow[] = await db.planTask.findMany({
    where: { planId, date: todayDate },
    orderBy: { order: "asc" },
    select: {
      id: true, kind: true, readingIds: true, estimatedMinutes: true, status: true, insertedBecause: true,
      actualMinutes: true, workMinutes: true, answerReviewMinutes: true, answerReviewDone: true, postponedFrom: true, step: true,
    },
  });

  const readingIds = [...new Set(todayTasks.flatMap((t) => t.readingIds))];
  const readingRows = readingIds.length
    ? await db.reading.findMany({ where: { id: { in: readingIds } }, select: { id: true, name: true } })
    : [];
  const readingNames = new Map(readingRows.map((r) => [r.id, r.name]));

  const taskMinutes = todayTasks.reduce((sum, t) => sum + t.estimatedMinutes, 0);
  const availableMinutes = hoursOn(localDate, weeklyAvailability, parsePeriods(plan.availabilityPeriods));

  const holidayRows = await db.planHoliday.findMany({ where: { planId } });
  // The full three-act picture rather than just "is today off". The day before
  // a break and the first day back are both higher-leverage than the break,
  // and both used to receive copy that ignored the break entirely.
  const holiday = holidayFacts(holidayRows, todayDate);
  const isHoliday = holiday.isHoliday;

  const hasRequeued = todayTasks.some((t) => t.insertedBecause !== null);
  const hasMock = todayTasks.some((t) => t.kind === "mock" || t.kind === "mock-review");
  const taskCount = todayTasks.length;
  const tasksDone = todayTasks.filter((t) => t.status === "done").length;

  // What was actually studied today, resolved to readings so it can be compared
  // against what was asked for. Counting tasks ticked is not enough: a candidate
  // who studied the prescribed reading without ticking the box, and one who
  // studied two hours of something else entirely, both tick zero boxes and used
  // to come out as having done nothing.
  const todayLogs = await db.studyLogEntry.findMany({
    where: { planId, date: { gte: todayDate, lt: addUTCDays(todayDate, 1) } },
    select: { losId: true, questionsAnswered: true, questionsCorrect: true, confidence: true, date: true, note: true, selfDeclared: true },
  });
  const loggedTodayCount = todayLogs.length;
  const extraLogged = Math.max(0, loggedTodayCount - taskCount);

  const loggedLos = loggedTodayCount
    ? await db.lOS.findMany({
        where: { id: { in: [...new Set(todayLogs.map((l) => l.losId))] } },
        select: { id: true, readingId: true, reading: { select: { name: true } } },
      })
    : [];
  const losToReading = new Map(loggedLos.map((l) => [l.id, l]));

  // Per log entry, not per distinct reading: three sessions on one hard topic is
  // three pieces of work and must not be credited as one.
  const studiedReadingIds = todayLogs
    .map((l) => losToReading.get(l.losId)?.readingId)
    .filter((id): id is string => id !== undefined);
  const split = splitLoggedWork(studiedReadingIds, readingIds);

  // Named so the copy can say what they studied instead. Falls back to a
  // neutral phrase rather than an empty string, since the renderer throws on an
  // unsupplied variable and a blank topic name would read as a bug.
  const firstOffPlan = todayLogs
    .map((l) => losToReading.get(l.losId))
    .find((l) => l !== undefined && !readingIds.includes(l.readingId));
  const offPlanTopic = firstOffPlan?.reading.name ?? "something off the list";

  // NOT clamped at zero. A negative value is how the state model recognises
  // that the exam has passed, and clamping it would pin a finished plan to
  // "today is the exam" forever, so the coach would keep wishing the candidate
  // luck every morning for the rest of time.
  const daysToExam = Math.round(
    (startOfUTCDay(plan.examDate).getTime() - todayDate.getTime()) / MS_PER_DAY,
  );
  const planStart = startOfUTCDay(plan.startDate).getTime();
  const planTotalDays = Math.max(
    0,
    Math.round((startOfUTCDay(plan.examDate).getTime() - planStart) / MS_PER_DAY),
  );
  const planElapsedDays = Math.max(0, Math.round((todayDate.getTime() - planStart) / MS_PER_DAY));

  // Engine facts. A plan the engine cannot project (no catalog yet) reads as
  // on plan rather than stopping the coach.
  let facts: LadderFacts | null = null;
  let projection: Projection | null = null;
  try {
    projection = await getProjection(planId, localDate);
    facts = ladderFacts(projection, daysToExam, plan.belowPassAccepted);
  } catch (err) {
    console.error(`FUNC-coach: projection failed for plan ${planId}, coaching without engine facts`, err);
    facts = null;
  }

  const input: CoachInput = {
    stage: facts?.stage,
    daysBehind: facts?.daysBehind,
    belowPass: facts?.belowPass,
    infeasible: facts?.infeasible,
    streakDays,
    taskMinutes,
    availableMinutes,
    isHoliday,
    hasRequeued,
    hasMock,
    taskCount,
    tasksDone,
    extraLogged,
    onPlanLogged: split.onPlan,
    offPlanLogged: split.offPlan,
    daysToExam,
    planTotalDays,
    planElapsedDays,
    holidayStartsTomorrow: holiday.holidayStartsTomorrow,
    holidayYesterday: holiday.holidayYesterday,
    holidayTomorrow: holiday.holidayTomorrow,
  };
  const state = classify(input);

  const user = await db.user.findUniqueOrThrow({ where: { id: plan.userId } });
  const coveragePercent = await coveragePercentFor(planId, plan.levelId);
  const firstTask = todayTasks[0] ? titleForTask(todayTasks[0], readingNames) : "today's plan";
  const vars: DialogueVars = {
    name: greetingName(user.email),
    daysToExam,
    streak: streakDays,
    todayMinutes: taskMinutes,
    taskCount,
    coveragePercent,
    // No backlog-depth projection exists yet in this codebase (pace.ts has
    // no "projected finish date"); the exam date is the honest placeholder
    // until that projection is built, and no test pins this value.
    finishDate: toISODate(plan.examDate),
    droppedCount,
    // What actually rolls into tomorrow, as distinct from what regeneration
    // deleted this morning. The debrief has no regeneration behind it, so
    // droppedCount is zero there and copy about tomorrow needs this instead.
    requeueCount: Math.max(0, taskCount - tasksDone),
    firstTask,
    offPlanCount: split.offPlan,
    offPlanTopic,
    restDays: holiday.restDays,
    dayOfBlock: holiday.dayOfBlock,
    n: tasksDone,
    stage: state.stage,
    daysBehind: state.daysBehind,
    overdueList: facts?.overdueList ?? "nothing overdue",
    readiness: facts?.readiness ?? 0,
    readinessPlan: facts?.readinessPlan ?? 0,
    extraReason: facts?.extraReason ?? "none",
  };

  const mailTasks: MailTask[] = todayTasks.map((t) => ({
    title: titleForTask(t, readingNames),
    minutes: t.estimatedMinutes,
    done: t.status === "done",
  }));
  // Per channel, because the signature covers the channel: an email footer link
  // must not be editable into one that silences the phone.
  const emailUnsubscribe = unsubscribeUrl(planId, "email", appUrl);

  const mailData: MailData = {
    tasks: mailTasks,
    coveragePercent,
    daysToExam,
    planUrl: `${appUrl}/plan/today`,
    unsubscribeUrl: emailUnsubscribe,
  };

  // Weather, when the candidate has told us where they are. Everything about
  // this is best effort: no location, a dead forecast service or a malformed
  // response all end the same way, with `weather` undefined and the untagged
  // copy carrying the day. Weather must never be able to stop an email.
  let weather: LineContext["weather"];
  let observation: Observation | null = null;
  if (plan.latitude !== null && plan.longitude !== null) {
    try {
      observation = (await observationFor(plan.latitude, plan.longitude, localDate)) ?? null;
      if (observation) weather = weatherTags(observation);
    } catch {
      // observationFor already swallows its own failures; this is belt and
      // braces so a future change in there cannot cost a candidate their email.
    }
  }
  const context: LineContext = { horizon: state.horizon, phase: state.phase, weather };

  // Past the exam and on the eve or day the coach does not pile on, so only the
  // anchors remain (the past sign-off rides the morning one).
  const quiet = state.horizon === "past" || state.horizon === "exam-eve" || state.horizon === "exam-day";
  const count = quiet
    ? 3
    : messagesFor({
        stage: state.stage,
        daysBehind: state.daysBehind,
        belowPass: state.belowPass,
        restDay: state.shape === "rest",
        pastExam: false,
      });
  const slots = daySlots({
    planId,
    localDate,
    schedule: parseSchedule(plan.coachSchedule),
    count,
    // Four messages are the mock window's midday only there; one day behind
    // outside it makes the fourth a random extra.
    midday: state.stage === "mock-window" && count === 4,
  });

  let bank: CoachBankContext | null = null;
  if (coachBankEnabled(plan.tuning)) {
    try {
      bank = await loadBankContext({
        plan, now, localDate, todayDate, state, vars, coveragePercent, projection, observation,
        tasks: todayTasks, logs: todayLogs,
      });
    } catch (err) {
      warnOnce(`facts:${planId}`, `FUNC-coach: fragment bank facts failed for plan ${planId}, using the old lines`, err);
    }
  }

  return { slots, state, vars, mailData, context, user, emailUnsubscribe, bank };
}

// ---- fragment bank -----------------------------------------------------------

const warned = new Set<string>();
/** Logs a fallback once per process and reason, so a broken bank is visible without flooding the sweep. */
function warnOnce(key: string, message: string, err?: unknown): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.error(message, err ?? "");
}

const LEDGER_LOAD_DAYS = 30;
const FINISHED_STATUSES = ["done", "partial", "completed"];

/** Minutes after local midnight of an instant in the plan's zone. */
function localMinutes(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

type TodayTaskRow = TodayTask & {
  actualMinutes: number | null; workMinutes: number | null; answerReviewMinutes: number | null;
  answerReviewDone: boolean; postponedFrom: Date | null; step: number | null;
};
type TodayLogRow = { questionsAnswered: number; questionsCorrect: number; confidence: number; date: Date; note: string | null; selfDeclared: boolean };

/** The reads behind the fact query: work, accuracy, mocks, streaks and the 30-day ledger. */
async function loadBankContext(i: {
  plan: Awaited<ReturnType<typeof db.studyPlan.findUniqueOrThrow>>;
  now: Date;
  localDate: string;
  todayDate: Date;
  state: ReturnType<typeof classify>;
  vars: DialogueVars;
  coveragePercent: number;
  projection: Projection | null;
  observation: Observation | null;
  tasks: TodayTaskRow[];
  logs: TodayLogRow[];
}): Promise<CoachBankContext> {
  const { plan, localDate, todayDate } = i;
  const planId = plan.id;
  const tz = plan.timeZone;
  const weekAgo = addUTCDays(todayDate, -7);
  const ledgerFrom = toISODate(addUTCDays(todayDate, -LEDGER_LOAD_DAYS));

  const [priorLogs, studiedLogs, doneTasks, declarations, mock, postponed7d, reviewsOwed, utterances, milestones] = await Promise.all([
    db.studyLogEntry.findMany({
      where: { planId, selfDeclared: false, date: { gte: weekAgo, lt: todayDate } },
      select: { questionsAnswered: true, questionsCorrect: true, date: true },
    }),
    db.studyLogEntry.findMany({ where: { planId, selfDeclared: false, date: { lt: addUTCDays(todayDate, 1) } }, select: { date: true } }),
    db.planTask.findMany({ where: { planId, status: { in: FINISHED_STATUSES }, date: { lte: todayDate } }, select: { date: true } }),
    db.stepDeclaration.findMany({
      where: { planId, confidence: { not: null }, createdAt: { gte: todayDate, lt: addUTCDays(todayDate, 1) } },
      select: { confidence: true },
    }),
    db.mockExam.findFirst({ where: { planId, date: { lt: addUTCDays(todayDate, 1) } }, orderBy: { date: "desc" }, select: { date: true, scorePercent: true } }),
    db.planTask.count({ where: { planId, postponedFrom: { not: null }, date: { gte: addUTCDays(todayDate, -6), lte: todayDate } } }),
    // Finished question work whose answers are still unreviewed: the reviews the engine still owes.
    db.planTask.count({
      where: {
        planId, status: { in: FINISHED_STATUSES }, answerReviewDone: false, kind: { not: "answer-review" },
        date: { gte: addUTCDays(todayDate, -LEDGER_LOAD_DAYS), lte: todayDate },
        OR: [{ step: { in: [2, 4] } }, { kind: "questions" }],
      },
    }),
    db.coachUtterance.findMany({ where: { planId, localDate: { gte: ledgerFrom, lte: localDate } }, orderBy: [{ localDate: "asc" }, { sendIndex: "asc" }] }),
    db.coachMilestone.findMany({ where: { planId }, select: { fragmentId: true } }),
  ]);

  const logs = i.logs.filter((l) => !l.selfDeclared);
  const schedule = parseSchedule(plan.coachSchedule);
  const nudgeMinutes = schedule.nudge.hour * 60 + schedule.nudge.minute;

  // Late sessions over the last three study days, today included.
  const firstByDay = new Map<string, number>();
  for (const l of [...priorLogs, ...logs]) {
    const day = toISODate(l.date);
    const m = localMinutes(l.date, tz);
    firstByDay.set(day, Math.min(firstByDay.get(day) ?? Infinity, m));
  }
  const lastThree = [...firstByDay.keys()].sort().slice(-3);
  const lateDaysOfLast3 = lastThree.filter((d) => firstByDay.get(d)! > nudgeMinutes).length;

  const studied = new Set([...studiedLogs.map((l) => toISODate(l.date)), ...doneTasks.map((t) => toISODate(t.date))]);
  const periods = parsePeriods(plan.availabilityPeriods);
  const weekly = plan.weeklyAvailability as Record<string, number>;
  const start = toISODate(plan.startDate);
  const runFrom = toISODate(addUTCDays(todayDate, -400)) > start ? toISODate(addUTCDays(todayDate, -400)) : start;
  const run = streakRun(studied, (iso) => hoursOn(iso, weekly, periods) > 0, localDate, runFrom);

  const daily = i.projection?.daily ?? [];
  const sum = (from: string, to: string) => {
    const rows = daily.filter((d) => d.date >= from && d.date <= to);
    return rows.length ? { plannedMin: rows.reduce((a, d) => a + d.plannedMin, 0), doneMin: rows.reduce((a, d) => a + d.doneMin, 0) } : null;
  };
  const monday = toISODate(addUTCDays(todayDate, -((todayDate.getUTCDay() + 6) % 7)));
  const yesterday = toISODate(addUTCDays(todayDate, -1));
  const windows = (i.projection?.sections ?? []).flatMap((s) => s.modules.flatMap((m) => m.windows));
  const passedToday = windows.filter((w) => w.doneOn === localDate);

  const day = buildDayFacts({
    localDate,
    latitude: plan.latitude,
    city: plan.city,
    observation: i.observation,
    state: i.state,
    coveragePercent: i.coveragePercent,
    tasksToday: i.tasks.map((t) => ({
      estimatedMinutes: t.estimatedMinutes, actualMinutes: t.actualMinutes, workMinutes: t.workMinutes,
      answerReviewMinutes: t.answerReviewMinutes, answerReviewDone: t.answerReviewDone, status: t.status,
      postponed: t.postponedFrom !== null, step: stepOf({ step: t.step, kind: t.kind }),
    })),
    postponed7d,
    logsToday: logs.map((l) => ({
      questionsAnswered: l.questionsAnswered, questionsCorrect: l.questionsCorrect, confidence: l.confidence,
      localMinutes: localMinutes(l.date, tz), note: l.note,
    })),
    logsPrior7d: priorLogs,
    declarationConfidenceToday: declarations.map((d) => d.confidence!),
    reviewsOwed,
    stepsPassedToday: passedToday.filter((w) => w.step >= 2).length,
    readingsDoneToday: passedToday.filter((w) => w.step === 1).length,
    week: sum(monday, localDate),
    last3: sum(toISODate(addUTCDays(todayDate, -2)), localDate),
    yesterday: sum(yesterday, yesterday),
    latestMock: mock ? { daysAgo: Math.max(0, Math.round((todayDate.getTime() - startOfUTCDay(mock.date).getTime()) / MS_PER_DAY)), score: mock.scorePercent } : null,
    streakRun: run,
    lateDaysOfLast3,
    nudgeMinutes,
    coachTone: (plan.tuning as Record<string, unknown> | null)?.coachTone as string | undefined,
    // name is greetingName(email) already; the raw email never reaches copy.
    baseVars: { ...i.vars },
  });

  return {
    day,
    ledger: utterances.map((u) => ({
      localDate: u.localDate, slot: u.slot, sendIndex: u.sendIndex, shape: u.shape,
      fragmentIds: u.fragmentIds, mentions: u.mentions, textHash: u.textHash,
    })),
    milestones: new Set(milestones.map((m) => m.fragmentId)),
  };
}

/**
 * The bank's line for one slot, or null to use the old line system. A stored
 * utterance for (plan, date, slot) is re-rendered from its fragment ids, so a
 * retry says exactly what the first attempt said. With `persist`, a new
 * composition is written before anything is sent.
 */
async function bankLine(
  planId: string,
  ctx: CoachContext,
  localDate: string,
  slot: Slot,
  key: DialogueKey,
  persist: boolean,
): Promise<ComposedDialogue | null> {
  if (!ctx.bank) return null;
  const load = getCoachBank();
  if (load.status !== "ok") {
    warnOnce(`load:${load.reason}`, `FUNC-coach: fragment bank ${load.status} (${load.reason}), using the old lines`);
    return null;
  }
  const { bank } = load;
  const b = ctx.bank;
  try {
    const at = ctx.slots.findIndex((d) => d.slot === slot);
    const today = b.ledger.filter((e) => e.localDate === localDate && e.slot !== slot);
    const sendIndex = at >= 0 ? at : today.length;
    const self = ctx.slots[at] ?? { hour: 12, minute: 0 };
    const earlierEntry = today.filter((e) => e.sendIndex < sendIndex).pop();
    const earlierSlot = earlierEntry ? ctx.slots.find((d) => d.slot === earlierEntry.slot) : undefined;
    const { facts, vars } = slotFacts(b.day, {
      key, slot, sendIndex, sendsToday: ctx.slots.length, hour: self.hour, minute: self.minute,
      earlier: earlierSlot ? { hour: earlierSlot.hour, minute: earlierSlot.minute } : null,
    });

    // Preview reads it too, so it shows what was actually sent.
    const stored = await db.coachUtterance.findUnique({ where: { planId_localDate_slot: { planId, localDate, slot } } });
    if (stored) return renderStored(bank, stored.shape as Shape, stored.fragmentIds, vars);

    const c = compose({
      bank, facts, vars, ledger: b.ledger, localDate, milestonesUsed: b.milestones,
      seed: seedFor({ planId, localDate, slot, sendIndex, bankVersion: bank.version }),
    });
    const line: ComposedDialogue = { subject: c.subject, opening: c.opening, pressure: c.pressure, close: c.close };
    if (!persist) return line;

    try {
      await db.coachUtterance.create({
        data: {
          planId, localDate, slot, sendIndex, dialogueKey: key, shape: c.shape, fragmentIds: c.fragmentIds,
          mentions: c.mentions, textHash: c.textHash, bankVersion: bank.version,
        },
      });
    } catch (err) {
      if (!isUniqueConstraintViolation(err)) throw err;
      // A concurrent run wrote it first: say what it says.
      const won = await db.coachUtterance.findUniqueOrThrow({ where: { planId_localDate_slot: { planId, localDate, slot } } });
      return renderStored(bank, won.shape as Shape, won.fragmentIds, vars);
    }
    if (c.milestoneIds.length) {
      await db.coachMilestone.createMany({ data: c.milestoneIds.map((fragmentId) => ({ planId, fragmentId, localDate })), skipDuplicates: true });
      for (const m of c.milestoneIds) b.milestones.add(m);
    }
    b.ledger.push({ localDate, slot, sendIndex, shape: c.shape, fragmentIds: c.fragmentIds, mentions: c.mentions, textHash: c.textHash });
    return line;
  } catch (err) {
    warnOnce(`compose:${planId}:${(err as Error).message}`, `FUNC-coach: fragment bank failed for plan ${planId} ${slot}, using the old lines`, err);
    return null;
  }
}

export type CoachPreview = {
  /** The day's slot list with local times, as the ladder would send it now. */
  daySlots: Array<{ slot: Slot; time: string }>;
  slot: Slot | null;
  /** The event the coach chose, or null when it would stay quiet. */
  key: DialogueKey | null;
  state: { horizon: string; phase: string; streakDays: number; tasksDone: number; taskCount: number };
  message: { subject: string; text: string; html: string; push: PushPayload } | null;
};

/**
 * What the coach would send, without sending, claiming the day's slot or
 * rebuilding the plan. Either the slot (the coach picks the event from the
 * candidate's real state, as at send time) or a specific event (rendered with
 * the same real numbers, to read any message the coach can write).
 */
export async function previewCoach(
  planId: string,
  now: Date,
  target: { slot: Slot } | { key: DialogueKey },
): Promise<CoachPreview> {
  const plan = await db.studyPlan.findUniqueOrThrow({ where: { id: planId } });
  const localDate = localDateFor(now, plan.timeZone);
  const yesterday = addUTCDays(new Date(localDate + "T00:00:00Z"), -1);
  const streakDays = await computeStreakDays(
    planId,
    plan.weeklyAvailability as Record<string, number>,
    parsePeriods(plan.availabilityPeriods),
    plan.startDate,
    yesterday,
  );
  const appUrl = process.env.FRONTEND_BASE_URL ?? "";
  const built = await buildCoachContext(plan, now, localDate, streakDays, 0, appUrl);

  const pad = (n: number) => String(n).padStart(2, "0");
  const daySlotList = built.slots.map((d) => ({ slot: d.slot, time: `${pad(d.hour)}:${pad(d.minute)}` }));
  const slot = "slot" in target ? target.slot : null;
  const key = "slot" in target ? dialogueFor(target.slot, built.state) : target.key;
  const state = {
    horizon: built.state.horizon,
    phase: built.state.phase,
    streakDays,
    tasksDone: built.vars.n,
    taskCount: built.vars.taskCount,
  };
  if (key === null) return { daySlots: daySlotList, slot, key, state, message: null };

  // A slot preview shows the bank's line (stored if already sent, else composed without writing it).
  const composed = slot ? await bankLine(planId, built, localDate, slot, key, false) : null;
  const rendered = renderCoachMail(key, built.vars, built.mailData, localDate, built.context, "coach-preview", composed ?? undefined);
  return { daySlots: daySlotList, slot, key, state, message: rendered };
}
