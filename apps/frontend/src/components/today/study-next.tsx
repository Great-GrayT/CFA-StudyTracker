"use client";

import { useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { FlatLos } from "@/lib/hooks";
import { minutesShort, type ReviewRow, type StudyNextRow } from "@/lib/today";
import { RegionError } from "@/components/states/region-states";
import { useIsCut } from "@/components/states/truncated-text";

const shortDate = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function StudyNext({
  rows,
  review,
  byId,
  loading,
  error,
  online,
  onRetry,
}: {
  rows: StudyNextRow[] | undefined;
  review: ReviewRow[] | undefined;
  byId: Map<string, FlatLos>;
  loading: boolean;
  error: unknown;
  online: boolean;
  onRetry: () => void;
}) {
  // The outcome sheet opens from ?los= on whatever page the row lives on.
  const pathname = usePathname();

  return (
    <section aria-labelledby="study-next" className="flex flex-col gap-2">
      <h2 id="study-next" className="text-[16px] font-semibold">
        Study next
      </h2>
      {loading ? (
        <ol aria-hidden="true" className="flex flex-col">
          {[0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="flex min-h-11 items-center gap-3 md:min-h-9">
              <Skeleton className="h-3.5 w-4 rounded-sm" />
              <Skeleton className="h-3.5 flex-1 rounded-sm" />
              <Skeleton className="h-3.5 w-14 rounded-sm" />
            </li>
          ))}
        </ol>
      ) : !rows && error ? (
        <RegionError error={error} online={online} onRetry={onRetry} />
      ) : !rows || rows.length === 0 ? (
        <p className="text-muted-foreground text-[14px]">Nothing scheduled after today.</p>
      ) : (
        <ol className="flex flex-col">
          {rows.map((row, i) => (
            <TaskRow key={row.taskId} row={row} index={i} />
          ))}
        </ol>
      )}
      {!loading && review && review.length > 0 ? (
        <div className="mt-3 flex flex-col gap-1">
          <h3 id="due-for-review" className="text-muted-foreground text-[13px] font-medium">
            Due for review
          </h3>
          <ol aria-labelledby="due-for-review" className="flex flex-col">
            {review.map((row, i) => (
              <Row key={row.losId} row={row} index={i} los={byId.get(row.losId)} pathname={pathname} />
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

function TaskRow({ row, index }: { row: StudyNextRow; index: number }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const cut = useIsCut(textRef, row.title);
  return (
    <li>
      <Tooltip open={cut ? undefined : false}>
        <TooltipTrigger asChild>
          <div tabIndex={0} className="focus-visible:ring-ring -mx-2 flex min-h-11 items-center gap-3 rounded-sm px-2 py-1 outline-hidden focus-visible:ring-2 md:min-h-9">
            <span className="text-muted-foreground w-4 shrink-0 text-[13px] tabular-nums">{index + 1}</span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span ref={textRef} className="font-ui line-clamp-2 text-[15px] leading-snug">
                {row.title}
              </span>
              <span className="text-muted-foreground truncate text-[12px]">
                {shortDate.format(new Date(`${row.date}T00:00:00Z`))}
                {row.step ? `, ${row.step}` : ""}
              </span>
            </span>
            <span className="text-muted-foreground shrink-0 text-right text-[12px] tabular-nums">{minutesShort(row.minutes)}</span>
          </div>
        </TooltipTrigger>
        <TooltipContent side="top" align="start" className="max-w-xs">
          {row.title}
        </TooltipContent>
      </Tooltip>
    </li>
  );
}

function Row({
  row,
  index,
  los,
  pathname,
}: {
  row: ReviewRow;
  index: number;
  los: FlatLos | undefined;
  pathname: string;
}) {
  const text = los?.text ?? "This outcome is not in the current curriculum.";
  const textRef = useRef<HTMLSpanElement>(null);
  const cut = useIsCut(textRef, text);
  return (
    <li>
      {/* On the link, so focus alone shows the full outcome; only when it is cut,
          so whole text is never announced twice. */}
      <Tooltip open={cut ? undefined : false}>
        <TooltipTrigger asChild>
          <Link
            href={`${pathname}?los=${encodeURIComponent(row.losId)}`}
            scroll={false}
            className="hover:bg-accent focus-visible:ring-ring -mx-2 flex min-h-11 items-center gap-3 rounded-sm px-2 py-1 outline-hidden focus-visible:ring-2 md:min-h-9"
          >
            <span className="text-muted-foreground w-4 shrink-0 text-[13px] tabular-nums">{index + 1}</span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span ref={textRef} className="font-prose truncate text-[16px] leading-snug">
                {text}
              </span>
              {los ? <span className="text-muted-foreground truncate text-[12px]">{los.readingName}</span> : null}
            </span>
            <span
              className="text-foreground shrink-0 text-right text-[12px] tabular-nums"
            >
              {row.label}
            </span>
          </Link>
        </TooltipTrigger>
        <TooltipContent side="top" align="start" className="max-w-xs">
          {text}
        </TooltipContent>
      </Tooltip>
    </li>
  );
}
