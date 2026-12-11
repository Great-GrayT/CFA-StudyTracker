"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import {
  addDays,
  dayBreakdown,
  formatHours,
  periodColor,
  periodLetter,
  totals,
  weekdayIndex,
  type DayBreakdown,
} from "@/lib/periods";
import type { AvailabilityPeriod, Holiday, WeeklyAvailability } from "@/lib/types";
import s from "./period-calendar.module.css";

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const ROW_LABELS = ["M", "T", "W", "T", "F", "S", "S"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MINUS = "−";
const GAP = 2;
const LAB = 20; // row-label column plus its gap
const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const dayLabel = (iso: string) => `${WEEK[weekdayIndex(iso)]} ${utc(iso).getUTCDate()} ${MONTHS[utc(iso).getUTCMonth()]}`;
const weekStart = (iso: string) => addDays(iso, -weekdayIndex(iso));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

function sentence(iso: string, b: DayBreakdown, isExam: boolean): string {
  if (isExam) return `${dayLabel(iso)}: exam day`;
  let t = `${dayLabel(iso)}: ${b.holiday ? "holiday, " : ""}base ${formatHours(b.base)} h`;
  for (const p of b.parts) t += `, ${p.name} ${p.delta > 0 ? "plus" : "minus"} ${formatHours(Math.abs(p.delta))} h`;
  t += `, total ${formatHours(b.total)} h`;
  const raw = b.base + b.parts.reduce((a, p) => a + p.delta, 0);
  if (!b.holiday && raw !== b.total) t += ` (capped from ${formatHours(raw)})`;
  return t;
}

// Single hue, five steps: the bucket edges are the legend's too.
const bucket = (h: number) => (h <= 0 ? 0 : h <= 2 ? 1 : h <= 4 ? 2 : h <= 6 ? 3 : 4);
const LEVEL = ["", s.l1, s.l2, s.l3, s.l4];

/**
 * Today to exam as a heat grid: a column per week, a row per weekday. Periods
 * sit under it as lanes aligned to the week columns.
 */
export function PeriodCalendar({
  weekly,
  periods,
  holidays,
  todayIso,
  examIso,
  selectedId,
  onSelect,
}: {
  weekly: WeeklyAvailability;
  periods: AvailabilityPeriod[];
  holidays: Holiday[];
  todayIso: string;
  examIso: string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState(todayIso);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const start = weekStart(todayIso);
  const weeks = Math.max(1, Math.floor(daysBetween(start, examIso) / 7) + 1);
  const cell = Math.max(10, Math.min(22, Math.floor((width - LAB - (weeks - 1) * GAP) / weeks)));
  const pitch = cell + GAP;

  const index = useMemo(() => new Map(periods.map((p, i) => [p.id, i])), [periods]);
  const valid = useMemo(() => periods.filter((p) => p.start && p.end && p.end >= p.start), [periods]);
  const lanes = valid.filter((p) => p.end >= start && p.start <= examIso);
  const selected = valid.find((p) => p.id === selectedId) ?? null;
  const readIso = hover ?? cursor;

  const monthMarks = useMemo(() => {
    const out: Array<{ col: number; label: string }> = [];
    let prev = -1;
    for (let w = 0; w < weeks; w++) {
      // A week belongs to the month of its first in-window day, so a label never lands on a past stub.
      const d = utc(w === 0 ? todayIso : addDays(start, w * 7));
      if (d.getUTCMonth() !== prev) {
        prev = d.getUTCMonth();
        out.push({ col: w, label: MONTHS[prev] });
      }
    }
    return out;
  }, [weeks, start, todayIso]);

  const sum = useMemo(() => {
    const t = totals(todayIso, examIso, weekly, periods, holidays);
    return { ...t, diff: t.withPeriods - t.baseOnly };
  }, [todayIso, examIso, weekly, periods, holidays]);

  function onKey(e: KeyboardEvent) {
    const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[e.key];
    if (step === undefined || !(e.target as HTMLElement).closest("[data-d]")) return;
    e.preventDefault();
    let n = addDays(cursor, step);
    if (n < start) n = cursor;
    if (n > examIso) n = cursor;
    root.current?.querySelector<HTMLElement>(`[data-d="${n}"]`)?.focus();
  }

  const rb = dayBreakdown(readIso, weekly, periods, holidays);
  const style = {
    "--cell": `${cell}px`,
    "--sc": selected ? periodColor(index.get(selected.id) ?? 0) : "transparent",
  } as React.CSSProperties;

  return (
    <div ref={root} className={s.root} style={style}>
      <div className={s.frame}>
        <div className={s.board}>
          <span />
          <div className={s.months} aria-hidden>
            {monthMarks.map((m) => (
              <span key={m.col} style={{ left: m.col * pitch }}>
                {m.label}
              </span>
            ))}
          </div>
          <div className={s.rows} aria-hidden>
            {ROW_LABELS.map((l, i) => (
              <span key={i}>{l}</span>
            ))}
          </div>
          <div
            className={s.grid}
            role="group"
            aria-label="Study hours by day. Arrow keys move between days and weeks."
            onKeyDown={onKey}
            onMouseLeave={() => setHover(null)}
          >
            {Array.from({ length: weeks * 7 }, (_, n) => {
              const iso = addDays(start, n);
              if (iso > examIso) return <span key={iso} className={s.blank} aria-hidden />;
              const b = dayBreakdown(iso, weekly, periods, holidays);
              const isExam = iso === examIso;
              const inSel = !!selected && iso >= selected.start && iso <= selected.end;
              return (
                <button
                  key={iso}
                  type="button"
                  data-d={iso}
                  tabIndex={iso === cursor ? 0 : -1}
                  aria-label={sentence(iso, b, isExam)}
                  className={cn(
                    s.day,
                    !isExam && !b.holiday && LEVEL[bucket(b.total)],
                    b.holiday && s.hol,
                    iso < todayIso && s.past,
                    iso === todayIso && s.today,
                    isExam && s.exam,
                    inSel && s.sel,
                    iso === readIso && s.cur,
                  )}
                  onFocus={() => {
                    setCursor(iso);
                    setHover(null);
                  }}
                  onClick={() => setCursor(iso)}
                  onPointerOver={(e) => e.pointerType === "mouse" && setHover(iso)}
                />
              );
            })}
          </div>
        </div>
      </div>

      {lanes.length ? (
        <div className={s.lanes}>
          {lanes.map((p) => {
            const i = index.get(p.id) ?? 0;
            const a = Math.max(0, daysBetween(start, p.start));
            const z = Math.min(daysBetween(start, examIso), daysBetween(start, p.end));
            const c0 = Math.floor(a / 7);
            const c1 = Math.floor(z / 7);
            const on = p.id === selectedId;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={on}
                aria-label={`Period ${periodLetter(i)}, ${p.name || "unnamed"}`}
                className={cn(s.lane, on && s.picked)}
                style={{ "--pc": periodColor(i), width: weeks * pitch - GAP } as React.CSSProperties}
                onClick={() => onSelect(on ? null : p.id)}
              >
                <span className={s.lname}>
                  <b>{periodLetter(i)}</b>
                  {p.name || "Unnamed period"}
                  <span className={s.ldates}>{rangeLabel(p.start, p.end)}</span>
                </span>
                <span className={s.track} style={{ width: "100%" }}>
                  <i className={s.bar} style={{ left: c0 * pitch, width: (c1 - c0 + 1) * pitch - GAP }} />
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <p className={s.readout} role="status" aria-live="polite" aria-atomic="true">
        {sentence(readIso, rb, readIso === examIso)}
      </p>

      <div className={s.stats}>
        <span>
          <b>{whole.format(sum.withPeriods)} h</b> with periods
        </span>
        <span>
          <b>{whole.format(sum.baseOnly)} h</b> base week
        </span>
        <span>
          <b className={sum.diff > 0 ? s.pos : sum.diff < 0 ? s.neg : undefined}>
            {sum.diff > 0 ? "+" : sum.diff < 0 ? MINUS : ""}
            {whole.format(Math.abs(sum.diff))} h
          </b>{" "}
          from periods
        </span>
      </div>

      <ul className={s.legend} aria-label="Legend">
        <li>
          <span className={s.sw} style={{ background: "var(--raised)", boxShadow: "inset 0 0 0 1px var(--rule)" }} />0 h
        </li>
        <li>
          <span className={s.sw} style={{ background: "var(--conf-1)" }} />2 h
        </li>
        <li>
          <span className={s.sw} style={{ background: "var(--conf-2)" }} />4 h
        </li>
        <li>
          <span className={s.sw} style={{ background: "var(--conf-3)" }} />6 h
        </li>
        <li>
          <span className={s.sw} style={{ background: "var(--conf-4)" }} />
          more than 6 h
        </li>
        <li>
          <span
            className={s.sw}
            style={{ background: "repeating-linear-gradient(45deg, var(--rule-strong) 0 1px, var(--raised) 1px 4px)", boxShadow: "inset 0 0 0 1px var(--rule)" }}
          />
          Holiday
        </li>
        <li>
          <span className={s.sw}>
            <i style={{ position: "absolute", inset: 2, background: "var(--gate)", transform: "rotate(45deg)" }} />
          </span>
          Exam
        </li>
        <li>
          <span className={s.sw} style={{ outline: "2px solid var(--text)", outlineOffset: -1 }} />
          Today
        </li>
      </ul>
    </div>
  );
}

// Short "27 Dec to 1 Jan" so a lane names its dates without the reader hunting the grid.
function rangeLabel(a: string, b: string): string {
  const f = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${f(a)} to ${f(b)}`;
}
