// Recording study: the one act behind ticking a task and logging a session.
//
// A record against a plan task settles the task (status and minutes, which the
// planner and the pace model read) and writes the log rows for its outcomes
// (confidence and questions, which mastery and the coach read). Both entry
// points, a task's Record button and the Record study sheet, come here, so the
// two can never disagree about what was studied.
import type { Prisma } from "@prisma/client";
import { spread } from "../core/spread";
import { OFF_PLAN } from "../core/task-credit";

export type RecordInput = {
  status: "done" | "partial" | "pending";
  actualMinutes?: number;
  confidence?: number;
  questionsAnswered?: number;
  questionsCorrect?: number;
  questionNumbers?: number[];
  answerReviewDone?: boolean;
  answerReviewMinutes?: number;
  note?: string;
};

type Tx = Prisma.TransactionClient;

export type DuplicateOf = { id: string; recordedAt: string; offPlan: boolean };

// Reading kinds are logged as notes or video off plan and as "read" on plan; they are one thing here.
const kindGroup = (k: string) => (k === "read" || k === "content-notes" || k === "content-video" ? "read" : k);

/**
 * A record already on the plan that says the same thing as one about to be saved: same day,
 * module(s), kind, counts and minutes. Counts are compared as stored (spread over outcomes, so
 * none when a module has no outcomes). Returns the latest match, or null.
 */
export async function findDuplicateRecord(
  tx: { planTask: Tx["planTask"]; lOS: Tx["lOS"] },
  p: {
    planId: string; date: Date; readingIds: string[]; kind: string; minutes: number;
    answered: number; correct: number; excludeId?: string;
  },
): Promise<DuplicateOf | null> {
  const same = await tx.planTask.findMany({
    where: {
      planId: p.planId, date: p.date, status: { in: ["done", "partial"] }, actualMinutes: p.minutes,
      ...(p.excludeId ? { id: { not: p.excludeId } } : {}),
    },
    include: { logs: { select: { questionsAnswered: true, questionsCorrect: true, updatedAt: true } } },
  });
  const los = await tx.lOS.count({ where: { readingId: { in: p.readingIds } } });
  const want = [...p.readingIds].sort().join();
  const answered = los > 0 ? p.answered : 0;
  const correct = los > 0 ? Math.min(p.correct, p.answered) : 0;
  const hits = same
    .filter((t) => kindGroup(t.kind) === kindGroup(p.kind) && [...t.readingIds].sort().join() === want
      && t.logs.reduce((a, l) => a + l.questionsAnswered, 0) === answered
      && t.logs.reduce((a, l) => a + l.questionsCorrect, 0) === correct)
    .map((t) => ({
      id: t.id, offPlan: t.insertedBecause === OFF_PLAN,
      at: t.logs.reduce((a, l) => (l.updatedAt > a ? l.updatedAt : a), t.updatedAt),
    }))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const top = hits[0];
  return top ? { id: top.id, recordedAt: top.at.toISOString(), offPlan: top.offPlan } : null;
}

/**
 * Applies a record to a task inside the caller's transaction. A task owns its
 * rows, so recording again replaces them and "pending" (undo) deletes them.
 */
export async function recordTask(
  tx: Tx,
  userId: string,
  task: { id: string; planId: string; date: Date; estimatedMinutes: number; readingIds: string[] },
  input: RecordInput,
): Promise<{ id: string; status: string; actualMinutes: number | null }> {
  await tx.studyLogEntry.deleteMany({ where: { taskId: task.id } });

  const numbers = [...new Set(input.questionNumbers ?? [])].sort((a, b) => a - b);
  // Numbers imply how many were answered when the count is not given.
  const questionsAnswered = input.questionsAnswered ?? (numbers.length > 0 ? numbers.length : undefined);

  const cap = (n: number) => Math.min(600, Math.max(0, n));
  const updated = await tx.planTask.update({
    where: { id: task.id },
    data:
      input.status === "pending"
        ? { status: "pending", actualMinutes: null, answerReviewMinutes: null, answerReviewDone: false, questionNumbers: [] }
        : {
            status: input.status,
            actualMinutes: cap(input.actualMinutes ?? task.estimatedMinutes),
            // Kept apart so answering time stays the pace sample. Only a done task takes it: a partial's
            // credit ratio is spent over estimated, and review minutes would inflate it.
            answerReviewMinutes: input.status === "done" && input.answerReviewMinutes !== undefined
              ? cap(input.answerReviewMinutes) : null,
            answerReviewDone: input.answerReviewDone ?? false,
            // Omitted means unchanged: an edit that never showed the field must not wipe saved numbers.
            ...(input.questionNumbers !== undefined ? { questionNumbers: numbers } : {}),
          },
  });
  if (input.status === "pending") return updated;

  const los = await tx.lOS.findMany({
    where: { readingId: { in: task.readingIds } },
    select: { id: true },
    orderBy: [{ readingId: "asc" }, { order: "asc" }],
  });
  const answered = spread(questionsAnswered ?? 0, los.length);
  const correct = spread(input.questionsCorrect ?? 0, los.length);
  await tx.studyLogEntry.createMany({
    data: los.map((l, i) => ({
      userId,
      planId: task.planId,
      losId: l.id,
      confidence: input.confidence!,
      questionsAnswered: answered[i]!,
      questionsCorrect: Math.min(answered[i]!, correct[i]!),
      // Dated on the task's day: the work belongs to the day it was planned
      // for, even when recorded the morning after.
      date: task.date,
      taskId: task.id,
      note: i === 0 ? (input.note ?? null) : null,
    })),
  });
  return updated;
}
