"use client";

import { useState } from "react";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePatchHoliday, usePatchPlanSettings, usePlannerState, useProjection } from "@/lib/hooks";
import { ApiError } from "@/lib/api";
import { fitNotes, fitState, releaseText } from "@/lib/fit";
import { cn } from "@/lib/utils";

const focus = "focus-visible:ring-ring rounded-sm outline-hidden focus-visible:ring-2";

/**
 * Whether the setup can reach a pass. While it cannot and the candidate has
 * not agreed, a warning with two ways out; after they agree, a quiet badge
 * that keeps the fact one tap from Pace.
 */
export function FitBanner({ planId, className }: { planId: string | undefined; className?: string }) {
  const projection = useProjection(planId);
  const planner = usePlannerState(planId);
  const patch = usePatchPlanSettings(planId);
  const patchHoliday = usePatchHoliday(planId);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [kept, setKept] = useState(false);

  const p = projection.data;
  if (!p || !planner.data) return null;
  const state = fitState(p.fit, planner.data.belowPassAccepted);
  if (state === "ok") return null;
  const notes = fitNotes(p.fit);
  const suggested = p.fit.suggestReleaseHolidayIds ?? [];
  const when = releaseText(suggested, p.holidays);

  if (state === "below-pass") {
    return (
      <p className={cn("text-[13px]", className)}>
        <Link
          href="/progress?tab=pace"
          className={cn(
            focus,
            "text-alarm-ink inline-flex min-h-9 items-center gap-1.5 font-medium underline-offset-4 hover:underline max-md:min-h-11",
          )}
        >
          <TriangleAlert aria-hidden="true" className="size-3.5" />
          Below-pass plan
        </Link>
      </p>
    );
  }

  function accept() {
    patch.mutate(
      { belowPassAccepted: true },
      {
        onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not save that. Try again."),
      },
    );
  }

  async function release() {
    try {
      for (const id of suggested) await patchHoliday.mutateAsync({ id, released: true });
      setConfirmOpen(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save that. Try again.");
    }
  }

  if (suggested.length > 0 && when && !kept) {
    return (
      <section aria-label="Plan fit" className={cn("border-border flex flex-col gap-2 border-y py-3", className)}>
        <p className="text-alarm-ink flex items-start gap-1.5 text-[14px] font-medium" role="alert">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Not enough time before the exam. Studying through {when} would fit the plan.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="max-md:h-11" onClick={() => setConfirmOpen(true)}>
            Study through it
          </Button>
          <Button variant="outline" size="sm" className="max-md:h-11" onClick={() => setKept(true)}>
            Keep my holidays
          </Button>
        </div>
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Study through your holiday?</DialogTitle>
              <DialogDescription>
                {when} will count as study days. You can restore the holiday later in Setup.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={patchHoliday.isPending}>
                Cancel
              </Button>
              <Button onClick={() => void release()} disabled={patchHoliday.isPending}>
                {patchHoliday.isPending ? "Saving" : "Study through it"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    );
  }

  return (
    <section aria-label="Plan fit" className={cn("border-border flex flex-col gap-2 border-y py-3", className)}>
      <p className="text-alarm-ink flex items-start gap-1.5 text-[14px] font-medium" role="alert">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        Your setup cannot fit a passing plan before the exam.
      </p>
      {notes.length > 0 ? (
        <ul className="text-muted-foreground text-[13px] md:pl-[22px]">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm" className="max-md:h-11">
          <Link href="/plan?tab=setup">Change setup</Link>
        </Button>
        <Button size="sm" className="max-md:h-11" disabled={patch.isPending} onClick={accept}>
          {patch.isPending ? "Saving" : "Continue with the best plan"}
        </Button>
      </div>
    </section>
  );
}
