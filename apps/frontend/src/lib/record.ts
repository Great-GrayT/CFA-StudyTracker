import { ApiError } from "./api";
import type { SessionKind } from "./hooks";
import type { DeclarationItem, StepNo } from "./types";

// Pure half of the Record sheet's presets, so applying one can be tested.

const SESSION_KINDS = new Set<string>(["content-notes", "content-video", "eocq", "questions", "review"]);

// The step engine writes its own task kinds (backend core/steps/work.ts); the
// sheet's toggle uses session kinds. Answer review is its own display type: the
// sessions API has no such kind, so it exists only while locked to a task.
export type SheetKind = SessionKind | "answer-review";
const ENGINE_TO_SHEET: Record<string, SheetKind> = {
  read: "content-notes",
  questions: "questions",
  review: "review",
  "answer-review": "answer-review",
};
const MATCHES: Record<string, SessionKind[]> = {
  read: ["content-notes", "content-video"],
  questions: ["questions", "eocq"],
};

/** The sheet kind a task displays as; undefined for mocks. */
export function sheetKindForTask(taskKind: string): SheetKind | undefined {
  if (SESSION_KINDS.has(taskKind)) return taskKind as SessionKind;
  return ENGINE_TO_SHEET[taskKind];
}

/** Manual matching by the Type toggle. Answer review tasks match only by task id. */
export function taskMatchesKind(taskKind: string, kind: SessionKind): boolean {
  if (taskKind === "answer-review") return false;
  if (taskKind === kind) return true;
  return MATCHES[taskKind]?.includes(kind) ?? false;
}

type PresetInput = { taskId?: string; losId?: string; date?: string };
type TopicLike = { id: string; readings: { id: string; los: { id: string }[] }[] };
type TaskLike = { id: string; kind: string; readingIds: string[]; packageId?: string | null; part?: string | null };
export type PresetFields = { topicId?: string; readingId?: string; kind?: SheetKind; packageId?: string; part?: string };

/**
 * The fields a preset sets, or undefined while what it needs is still loading.
 * The sheet applies the result once per preset, so a refetch never overwrites
 * what the candidate has since changed.
 */
export function resolvePreset(
  preset: PresetInput,
  topics: TopicLike[],
  day: { date: string; tasks: TaskLike[] } | undefined,
  today: string,
): PresetFields | undefined {
  if (!preset.taskId && !preset.losId) return {};
  if (topics.length === 0) return undefined;

  if (preset.taskId) {
    // Only the preset's own day can say a cell is missing; on the open render
    // the sheet may still hold the previous date's cells.
    if (!day || day.date !== (preset.date ?? today)) return undefined;
    const task = day.tasks.find((t) => t.id === preset.taskId);
    const rid = task?.readingIds[0];
    const topic = rid ? topics.find((t) => t.readings.some((r) => r.id === rid)) : undefined;
    if (task && topic) {
      // A step 1 part is a video, so its chip is Watch video.
      const kind = task.part ? "content-video" : sheetKindForTask(task.kind);
      return {
        topicId: topic.id,
        readingId: rid,
        ...(kind ? { kind } : {}),
        ...(task.part ? { part: task.part } : {}),
        ...(task.packageId ? { packageId: task.packageId } : {}),
      };
    }
  }

  if (preset.losId) {
    for (const t of topics) {
      const r = t.readings.find((rd) => rd.los.some((l) => l.id === preset.losId));
      if (r) return { topicId: t.id, readingId: r.id };
    }
  }
  return {};
}

// Self-state and question entry helpers for Record and "Did this before".

type MaterialLike = { action: string; questionCount: number | null };

/**
 * Questions the package sets for a task, or null when unknown. Answer review
 * materials carry a count too (the answers to review), which is not a count
 * to answer, so they are skipped.
 */
export function taskQuestionCount(task: { questionCount: number | null; materials: MaterialLike[] }): number | null {
  if (task.questionCount) return task.questionCount;
  const sum = task.materials
    .filter((m) => m.action !== "Review answers" && m.questionCount)
    .reduce((s, m) => s + (m.questionCount ?? 0), 0);
  return sum > 0 ? sum : null;
}

const WHOLE = /^\d+$/;

/** Message for the answered and correct fields, or null when they can be saved. */
export function questionsError(answered: string, correct: string): string | null {
  if ((answered !== "" && !WHOLE.test(answered)) || (correct !== "" && !WHOLE.test(correct))) {
    return "Use whole numbers for questions.";
  }
  const a = Number(answered);
  if (answered === "" || a === 0) return "Enter how many questions you answered.";
  if (correct === "") return "Enter how many you got correct.";
  if (Number(correct) > a) return "Correct answers cannot exceed questions answered.";
  return null;
}

/** An empty answered field takes the count of the listed question numbers. */
export function effectiveAnswered(answered: string, numberCount: number): string {
  return answered.trim() === "" && numberCount > 0 ? String(numberCount) : answered;
}

/** Payload part for the optional question numbers; omitted when none were given. */
export function questionNumbersPayload(numbers: number[]): { questionNumbers?: number[] } {
  return numbers.length > 0 ? { questionNumbers: numbers } : {};
}

/** The step a task belongs to, or null for mocks and tasks written before the engine. */
export function stepForTask(task: { step: number | null }): StepNo | null {
  return task.step && task.step >= 1 && task.step <= 4 ? (task.step as StepNo) : null;
}

/**
 * The server's ordering rule, checked early for a clear message. `doneSteps`
 * holds "readingId|step" for what is already stated or done.
 */
export function declarationError(items: { readingId: string; step: StepNo }[], doneSteps: Set<string>): string | null {
  const has = new Set([...doneSteps, ...items.map((i) => `${i.readingId}|${i.step}`)]);
  for (const i of items) {
    if (i.step === 3 && !has.has(`${i.readingId}|1`)) return "Review needs the first read first";
    if (i.step === 4 && !has.has(`${i.readingId}|2`)) return "Review questions need the initial questions first";
  }
  return null;
}

/** Reads carry a confidence, question steps carry counts; both are optional. */
export function declarationItem(
  readingId: string,
  step: StepNo,
  f: { confidence: number; answered: string; correct: string; date?: string; parts?: string[] },
): DeclarationItem {
  const item: DeclarationItem = { readingId, step, ...(f.date ? { date: f.date } : {}) };
  if (step === 1 || step === 3) {
    if (f.confidence >= 1) item.confidence = f.confidence;
    // Empty means all of step 1; sent explicitly so a repeat clears an earlier subset.
    if (step === 1 && f.parts) item.parts = f.parts;
  } else if (f.answered !== "" && WHOLE.test(f.answered)) {
    item.answered = Number(f.answered);
    if (f.correct !== "" && WHOLE.test(f.correct)) item.correct = Number(f.correct);
  }
  return item;
}

/**
 * The package a picked part belongs to, so the Package select follows the picker. None when the
 * candidate already changed the package after picking, or when the part's package is unknown.
 */
export function packageForPart(owner: { id: string } | undefined, packageEditedAfterPick: boolean): string | null {
  return owner && !packageEditedAfterPick ? owner.id : null;
}

/** The part picker's label, naming the package its parts come from. */
export function partLegend(owner: { name: string } | undefined): string {
  return owner ? `Which video (${owner.name})` : "Which video";
}

// ---- Answer review choice, duplicate warning, clearing a review later -----------------------

/** "Did you review the answers?" has no default: a silent "no" is how reviews stayed owed forever. */
export type ReviewChoice = "yes" | "later";

/** The inline reason the record buttons are off while a question record has no choice. */
export function reviewHint(asksQuestions: boolean, choice: ReviewChoice | null): string | null {
  return asksQuestions && choice === null ? "Choose whether you reviewed the answers to record this." : null;
}

/** Later owes the review (it lands in tomorrow's plan); minutes count only when reviewed. */
export function reviewPayload(
  asksQuestions: boolean,
  choice: ReviewChoice | null,
  minutes: string,
): { answerReviewDone?: boolean; answerReviewMinutes?: number } {
  if (!asksQuestions || choice === null) return {};
  if (choice === "later") return { answerReviewDone: false };
  return { answerReviewDone: true, ...(minutes !== "" ? { answerReviewMinutes: Number(minutes) } : {}) };
}

export type DuplicateInfo = { id: string; recordedAt: string; offPlan: boolean };

/** The earlier record a 409 names, or null for any other failure. */
export function duplicateOf(err: unknown): DuplicateInfo | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const dup = (err.body as { duplicateOf?: DuplicateInfo } | undefined)?.duplicateOf;
  return dup && typeof dup.recordedAt === "string" ? dup : null;
}

/** Clock time of the earlier record; the zone is a parameter so tests do not depend on the machine. */
export function duplicateMessage(dup: DuplicateInfo, timeZone?: string): string {
  const at = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone })
    .format(new Date(dup.recordedAt));
  return `This looks like the same session you recorded at ${at}. Record it again?`;
}

/** A recorded question task whose answer review is still owed. */
export function needsAnswerReview(rec: { type: string; kind?: string; status?: string; answerReviewDone?: boolean }): boolean {
  return rec.type === "task" && (rec.kind === "questions" || rec.kind === "eocq")
    && (rec.status === "done" || rec.status === "partial") && rec.answerReviewDone === false;
}

/** Body of the review-only PATCH: the flag and optional minutes, nothing else. */
export function markReviewedPayload(minutes: string): { answerReviewDone: true; answerReviewMinutes?: number } {
  return { answerReviewDone: true, ...(minutes !== "" ? { answerReviewMinutes: Number(minutes) } : {}) };
}
