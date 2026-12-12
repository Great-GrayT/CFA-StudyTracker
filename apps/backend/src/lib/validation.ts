import { z } from "zod";
import { availabilityPeriodsSchema } from "../core/availability";
import { TUNING_RANGES } from "../core/tuning";
import { formatSchedule, parseSchedule } from "../core/slots";

export const STEP1_PARTS = ["lecture", "eocq", "seminar"] as const;
const partsSchema = z.array(z.enum(STEP1_PARTS)).max(3);

// A crafted far-future examDate would make pace.ts's remaining-hours math
// (and anything iterating the plan's day span) churn for an unbounded span;
// 10 years comfortably covers any real CFA candidate's plan while keeping
// every date-span computation bounded. Computed per-parse (not a fixed Date
// captured at module load) so the ceiling stays 10 years from "now", not
// 10 years from server-start.
const TEN_YEARS_MS = 10 * 365 * 24 * 60 * 60 * 1000;
const examDateSchema = z.coerce.date().refine((d) => d.getTime() <= Date.now() + TEN_YEARS_MS, {
  message: "examDate must not be more than 10 years in the future",
});

export const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

// newPassword uses the same min(8) rule as registerSchema's password - "the
// same validation as registration" per the change-password route's brief.
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8),
});

export const weeklyAvailabilitySchema = z.object({
  mon: z.number().min(0),
  tue: z.number().min(0),
  wed: z.number().min(0),
  thu: z.number().min(0),
  fri: z.number().min(0),
  sat: z.number().min(0),
  sun: z.number().min(0),
});

export const createPlanSchema = z.object({
  levelId: z.string(),
  examDate: examDateSchema,
  startDate: z.coerce.date().optional(),
  weeklyAvailability: weeklyAvailabilitySchema,
});

/**
 * An IANA zone name, validated by asking the platform rather than by matching a
 * pattern. A regex that accepts anything shaped like "Area/City" would let
 * "Europe/Narnia" through, and the failure then surfaces as every email going
 * out at the wrong hour rather than as a rejected request.
 */
const timeZoneSchema = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { message: "timeZone must be a valid IANA zone name" }
);

/**
 * Where the candidate says they are, used only to colour the coach's copy with
 * local weather and daylight.
 *
 * All four fields move together: coordinates without a city name would give the
 * copy nothing to say, and a city name without coordinates could not be looked
 * up. Passing null clears the location entirely, which is how a candidate
 * withdraws it.
 *
 * Coordinates come from the client because the candidate picks their city from
 * a geocoded list, so the ranges are checked here. A valid but wrong coordinate
 * only affects that candidate's own weather lines, which is why this needs
 * range validation rather than a trust boundary.
 */
const locationSchema = z.object({
  city: z.string().min(1).max(120),
  countryCode: z.string().length(2),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  timeZone: timeZoneSchema,
});

// Built from the engine's own range table rather than retyped, so a constant
// added to core/tuning.ts cannot be forgotten here and silently rejected as an
// unknown key. strict() is what turns a typo in a client into a 400 instead of
// a setting that appears to save and never applies.
export const tuningSchema = z
  .object(
    Object.fromEntries(
      Object.keys(TUNING_RANGES).map((field) => [field, z.number().finite().optional()]),
    ) as Record<keyof typeof TUNING_RANGES, z.ZodOptional<z.ZodNumber>>,
  )
  .strict();

export const patchPlanSchema = z.object({
  examDate: examDateSchema.optional(),
  weeklyAvailability: weeklyAvailabilitySchema.optional(),
  availabilityPeriods: availabilityPeriodsSchema.optional(),
  timeZone: timeZoneSchema.optional(),
  // Closed sets, matching the StudyPlan column comments. One per channel,
  // because wanting the full written briefing in your inbox and only the
  // evening prod on your phone is a normal preference that a single setting
  // could not express.
  emailCoach: z.enum(["all", "debrief-only", "off"]).optional(),
  // Must survive parseSchedule unchanged, so a time the coach would ignore is
  // a 400 here rather than a setting that saves and silently never applies.
  coachSchedule: z
    .object({ prescription: z.string(), nudge: z.string(), debrief: z.string() })
    .strict()
    .refine((t) => JSON.stringify(formatSchedule(parseSchedule(t))) === JSON.stringify({
      prescription: t.prescription, nudge: t.nudge, debrief: t.debrief,
    }), { message: "Times must be HH:MM, morning before evening before night" })
    .nullable()
    .optional(),
  pushCoach: z.enum(["all", "debrief-only", "off"]).optional(),
  // null clears it; omitted leaves it untouched.
  location: locationSchema.nullable().optional(),
  // Which sequence the first pass follows, and when the review phase starts.
  // Closed sets, matching core/tuning.ts, which is the only thing that reads
  // them. An unrecognised value is a 400 rather than a silent fallback: a
  // candidate who picked a mode from a list is entitled to get that mode or an
  // error, never a different one.
  planMode: z
    .enum(["effort-return", "curriculum-strict", "curriculum-topic"])
    // effort-return is gone; a client that still sends it gets the default order.
    .transform((m) => (m === "effort-return" ? ("curriculum-topic" as const) : m))
    .optional(),
  reviewPolicy: z
    .enum(["decay-triggered", "after-coverage", "weekly-interleave", "fixed-date"])
    .optional(),
  // null clears it. Only read under the fixed-date policy.
  reviewStartDate: z.coerce.date().nullable().optional(),
  // The planner constants. Shape is checked here, RANGE is not: a number
  // outside its range is accepted, clamped by parseTuning and reported back,
  // so one bad field in a settings form does not cost the candidate the good
  // fields they changed in the same request. A key the engine does not read,
  // or a value that is not a number, IS a 400, because both mean the client
  // and the server disagree about what exists.
  tuning: tuningSchema.optional(),
  // Package slugs per step, best first. Slugs are checked against the catalogue in the route.
  stepPriority: z
    .record(z.enum(["1", "2", "3", "4", "5"]), z.array(z.string().min(1).max(100)).max(20))
    .optional(),
  lesReadingHours: z.number().int().min(50).max(400).optional(),
  belowPassAccepted: z.boolean().optional(),
});

/**
 * What the candidate had already studied before this plan existed, declared per
 * topic area because that is the resolution anyone actually remembers.
 *
 * accuracyPercent is nullable because "I read it and did no questions" is a
 * real answer, and demanding an accuracy for zero questions would force the
 * candidate to invent one.
 */
const sourceId = z.string().min(1).max(100);

/**
 * One row of the prior-work form: a topic, or one module of it (readingId),
 * and where each kind of work was done. A source is a package id, or
 * "cfai-curriculum" for the official curriculum. Null means not done.
 *
 * The original form sent { read, questionsAnswered, accuracyPercent } with no
 * sources; that shape is still accepted and maps to unattributed work, "read"
 * meaning the whole first pass (notes and videos).
 */
const priorWorkDeclarationSchema = z
  .object({
    topicId: z.string().min(1),
    readingId: z.string().min(1).optional(),
    notesFrom: sourceId.nullable().optional(),
    videosFrom: sourceId.nullable().optional(),
    questions: z
      .object({
        from: sourceId.nullable(),
        answered: z.number().int().min(0).max(100_000),
        accuracyPercent: z.number().min(0).max(100).nullable(),
      })
      .nullable()
      .optional(),
    confidence: z.number().int().min(1).max(5).nullable().optional(),
    // The day the work was done; the plan's first day when left out.
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), "Not a date").nullable().optional(),
    read: z.boolean().optional(),
    // Per module only: the step 1 resource types done; absent or empty means all of step 1.
    parts: partsSchema.optional(),
    questionsAnswered: z.number().int().min(0).max(100_000).optional(),
    accuracyPercent: z.number().min(0).max(100).nullable().optional(),
  })
  .transform((d) => {
    const legacyRead = d.read === true;
    const legacyQuestions =
      d.questionsAnswered !== undefined && d.questionsAnswered > 0
        ? { from: null, answered: d.questionsAnswered, accuracyPercent: d.accuracyPercent ?? null }
        : null;
    return {
      topicId: d.topicId,
      readingId: d.readingId ?? null,
      // Legacy "read" has no source; UNATTRIBUTED marks it so storage keeps
      // packageId null rather than inventing one.
      notesFrom: d.notesFrom ?? (legacyRead ? UNATTRIBUTED : null),
      videosFrom: d.videosFrom ?? (legacyRead ? UNATTRIBUTED : null),
      questions: d.questions ?? legacyQuestions,
      confidence: d.confidence ?? null,
      date: d.date ?? null,
      parts: d.readingId ? d.parts ?? [] : [],
    };
  });

/** A declared kind of work with no named source (the original form's shape). */
export const UNATTRIBUTED = "unattributed";

export type PriorWorkDeclaration = z.output<typeof priorWorkDeclarationSchema>;

export const priorWorkSchema = z.object({
  declarations: z.array(priorWorkDeclarationSchema).max(50),
});

/**
 * Submitting a task from the day view. "partial" must say how long was worked,
 * because those minutes are the only measure of how much material it covered;
 * "done" defaults to the estimate; "pending" undoes a submission.
 */
const questionNumbersSchema = z.array(z.number().int().min(1).max(5000)).max(2000);

export const submitTaskSchema = z
  .object({
    status: z.enum(["done", "partial", "pending"]),
    actualMinutes: z.number().int().min(1).max(600).optional(),
    // A submission is also the log of the session, so it carries what a log
    // carries. Confidence is required for done and partial.
    confidence: z.number().int().min(1).max(5).optional(),
    questionsAnswered: z.number().int().min(0).max(1000).optional(),
    questionsCorrect: z.number().int().min(0).max(1000).optional(),
    questionNumbers: questionNumbersSchema.optional(),
    // Question tasks owe a review of the answers; saying it is done is what clears the debt.
    answerReviewDone: z.boolean().optional(),
    answerReviewMinutes: z.number().int().min(0).max(600).optional(),
    // Set after a 409 duplicate warning to record the same session again on purpose.
    confirmDuplicate: z.boolean().optional(),
    note: z.string().max(2000).optional(),
    // Editing a recorded task: move it to another day or re-tag its package.
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), "Not a date").optional(),
    packageId: z.string().min(1).optional(),
  })
  .refine((b) => b.status !== "partial" || b.actualMinutes !== undefined, {
    message: "A partial submission needs the minutes worked",
    path: ["actualMinutes"],
  })
  .refine((b) => b.status === "pending" || b.confidence !== undefined, {
    message: "Say how confident you are, 1 to 5",
    path: ["confidence"],
  })
  .refine((b) => (b.questionsCorrect ?? 0) <= (b.questionsAnswered ?? 0), {
    message: "More correct than answered",
    path: ["questionsCorrect"],
  });

// Clearing the owed review of an already recorded task, with nothing else resent.
export const answerReviewOnlySchema = z
  .object({
    answerReviewDone: z.literal(true),
    answerReviewMinutes: z.number().int().min(0).max(600).optional(),
  })
  .strict();

/**
 * Deleting an account.
 *
 * The phrase is checked HERE, with z.literal, so an invalid body and a
 * mistyped phrase are the same rejection and neither reaches the credential
 * check. It must match exactly: no trimming, no case folding. Accepting
 * "Delete My Account" would mean accepting that the candidate was pattern
 * matching rather than reading, which is the one thing the phrase exists to
 * rule out.
 *
 * All three credentials are optional because which one is REQUIRED depends on
 * what the account has, and only the route knows that. Checking it here would
 * have to duplicate that logic and the two copies would drift.
 */
export const DELETE_ACCOUNT_PHRASE = "delete my account";

export const deleteAccountSchema = z.object({
  confirmation: z.literal(DELETE_ACCOUNT_PHRASE),
  password: z.string().optional(),
  totpCode: z.string().optional(),
  recoveryCode: z.string().optional(),
});

export const createHolidaySchema = z.object({
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  note: z.string().optional(),
});

export const patchHolidaySchema = z.object({ released: z.boolean() });

export const planPackageSchema = z.object({
  packageId: z.string(),
  roles: z.array(z.enum(["content", "questions", "mocks"])).min(1),
});

export const createPackageSchema = z.object({
  name: z.string().min(1),
});

// Same shape as createPlanSchema, minus initialLogs (an export/import file
// carries plan-level packages, not raw log history) and plus an optional
// packages list - the plan's PlanPackage tags, same shape as
// planPackageSchema, so a plan can round-trip its package roles on import.
export const importPlanSchema = z.object({
  levelId: z.string(),
  examDate: examDateSchema,
  startDate: z.coerce.date().optional(),
  weeklyAvailability: weeklyAvailabilitySchema,
  packages: z.array(planPackageSchema).optional(),
});

export const mockTopicScoreSchema = z
  .object({
    topicId: z.string().min(1),
    answered: z.number().int().min(0).max(1000),
    correct: z.number().int().min(0).max(1000),
  })
  .refine((t) => t.correct <= t.answered, { message: "More correct than answered", path: ["correct"] });

// scorePercent may be left out when topicScores carry it; the route derives it.
export const createMockExamSchema = z.object({
  planId: z.string(),
  date: z.coerce.date(),
  scorePercent: z.number().int().min(0).max(100).optional(),
  packageId: z.string().optional(),
  note: z.string().optional(),
  sessionRef: z.string().min(1).max(200).optional(),
  topicScores: z.array(mockTopicScoreSchema).max(30).optional(),
}).refine((b) => b.scorePercent !== undefined || (b.topicScores?.length ?? 0) > 0, {
  message: "A score or per-topic scores are required",
  path: ["scorePercent"],
});

// Edit in place: any field may change; topic scores replace the whole set.
export const updateMockExamSchema = z.object({
  date: z.coerce.date().optional(),
  scorePercent: z.number().int().min(0).max(100).optional(),
  topicScores: z.array(mockTopicScoreSchema).max(30).optional(),
});

export const declarationsSchema = z.object({
  items: z
    .array(
      z
        .object({
          readingId: z.string().min(1),
          step: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
          confidence: z.number().int().min(1).max(5).optional(),
          answered: z.number().int().min(0).max(5000).optional(),
          correct: z.number().int().min(0).max(5000).optional(),
          // Step 1 only: the resource types done; absent or empty means all of step 1.
          parts: partsSchema.optional(),
          // The day the work was done; the plan's first day on create when left out.
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), "Not a date").optional(),
        })
        .refine((d) => d.answered === undefined || d.correct === undefined || d.correct <= d.answered, {
          message: "More correct than answered",
          path: ["correct"],
        }),
    )
    .min(1)
    .max(200),
});

export const subscribePushSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  // Sent by the browser itself: the proxy in front of this API replaces the
  // User-Agent header with its own.
  userAgent: z.string().max(512).optional(),
});

export const unsubscribePushSchema = z.object({
  endpoint: z.string().url(),
});

export const createLogSchema = z
  .object({
    planId: z.string(),
    losId: z.string(),
    confidence: z.number().int().min(1).max(5),
    questionsAnswered: z.number().int().min(0),
    questionsCorrect: z.number().int().min(0).optional(),
    packageId: z.string().optional(),
    note: z.string().optional(),
    // Optional: lets a candidate log yesterday's session instead of only
    // "now". Absent means "today", same as before this field existed. The
    // route checks this against the plan's startDate/today (needs the DB
    // row), not here.
    date: z.coerce.date().optional(),
    // Recording against a plan task makes this the same record as the task's
    // own Record button: the task is settled and owns the rows.
    taskId: z.string().min(1).optional(),
    finished: z.boolean().optional(),
    actualMinutes: z.number().int().min(1).max(600).optional(),
  })
  // The DB default (0) only applies when the column is omitted entirely; a
  // request's explicit value still needs this same-request cross-field check.
  .refine((data) => (data.questionsCorrect ?? 0) <= data.questionsAnswered, {
    message: "questionsCorrect cannot exceed questionsAnswered",
    path: ["questionsCorrect"],
  });

/** Kinds a candidate can log themselves; the rest are the planner's own. */
export const SESSION_KINDS = ["content-notes", "content-video", "eocq", "questions", "review"] as const;

// A study session shaped like a plan cell: one module, one kind, one package.
export const createSessionSchema = z
  .object({
    readingId: z.string().min(1),
    kind: z.enum(SESSION_KINDS),
    packageId: z.string().min(1).optional(),
    minutes: z.number().int().min(1).max(600),
    confidence: z.number().int().min(1).max(5),
    questionsAnswered: z.number().int().min(0).optional(),
    questionsCorrect: z.number().int().min(0).optional(),
    questionNumbers: questionNumbersSchema.optional(),
    // Question sessions owe an answer review; saying it is done clears the debt.
    answerReviewDone: z.boolean().optional(),
    answerReviewMinutes: z.number().int().min(0).max(600).optional(),
    confirmDuplicate: z.boolean().optional(),
    // A calendar day in the plan's own time zone; absent means today there.
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    note: z.string().max(2000).optional(),
    taskId: z.string().min(1).optional(),
    finished: z.boolean().optional(),
    // Step 1 resource type the session covers, when the module's package is split by type.
    part: z.enum(STEP1_PARTS).optional(),
  })
  .refine((d) => (d.questionsCorrect ?? 0) <= (d.questionsAnswered ?? 0), {
    message: "questionsCorrect cannot exceed questionsAnswered",
    path: ["questionsCorrect"],
  });

export const forgotPasswordSchema = z.object({
  email: z.string().email(),
});

// The minimum matches registerSchema: a reset must not be a way to set a
// weaker password than signing up would allow.
export const resetPasswordSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8),
});
