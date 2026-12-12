export type NextTaskInput = {
  id: string;
  date: Date;
  order: number;
  kind: string;
  step: number | null;
  part?: string | null;
  readingIds: string[];
  estimatedMinutes: number;
  status: string;
  offPlan: boolean;
};

export type StudyNextTask = {
  taskId: string;
  date: string;
  kind: string;
  step: number | null;
  part: string | null;
  topicName: string;
  readingNames: string[];
  estimatedMinutes: number;
};

/**
 * The plan's next pending tasks, in plan order. Today's cells are excluded
 * because Today's work already lists them; off-plan cells are records of
 * past sessions, not upcoming work.
 */
export function nextPlanTasks(
  tasks: NextTaskInput[],
  readings: Map<string, { name: string; topicName: string }>,
  todayISO: string,
  limit: number,
): StudyNextTask[] {
  return tasks
    .filter((t) => t.status === "pending" && !t.offPlan && t.date.toISOString().slice(0, 10) > todayISO)
    .sort((a, b) => a.date.getTime() - b.date.getTime() || a.order - b.order)
    .slice(0, limit)
    .map((t) => {
      const found = t.readingIds.map((id) => readings.get(id)).filter((r): r is { name: string; topicName: string } => !!r);
      return {
        taskId: t.id,
        date: t.date.toISOString().slice(0, 10),
        kind: t.kind,
        step: t.step,
        part: t.part ?? null,
        topicName: found[0]?.topicName ?? "",
        readingNames: found.map((r) => r.name),
        estimatedMinutes: t.estimatedMinutes,
      };
    });
}
