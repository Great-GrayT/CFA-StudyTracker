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
import { MAX_HOURS } from "@/lib/hours";
import type { AvailabilityPeriod, Holiday, WeeklyAvailability } from "@/lib/types";
import s from "./period-calendar.module.css";

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MINUS = "−";
const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const dayLabel = (iso: string) => {
  const d = utc(iso);
  return `${WEEK[weekdayIndex(iso)]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`;
};
const monthStart = (y: number, m: number) => new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);

function sentence(iso: string, b: DayBreakdown, isExam: boolean): string {
  if (isExam) return `${dayLabel(iso)}: exam day`;
  let t = `${dayLabel(iso)}: ${b.holiday ? "holiday, " : ""}base ${formatHours(b.base)} h`;
  for (const p of b.parts) t += `, ${p.name} ${p.delta > 0 ? "plus" : "minus"} ${formatHours(Math.abs(p.delta))} h`;
  t += `, total ${formatHours(b.total)} h`;
  const raw = b.base + b.parts.reduce((a, p) => a + p.delta, 0);
  if (!b.holiday && raw !== b.total) t += ` (capped from ${formatHours(raw)})`;
  return t;
}

function status(iso: string, b: DayBreakdown, isExam: boolean, today: string): string {
  if (isExam) return "Exam day, not counted";
  if (iso < today) return "Past day, not in the totals";
  if (iso === today) return "Today";
  if (b.holiday) return "Holiday, no study";
  if (b.parts.length) return `Changed by ${b.parts.length} ${b.parts.length > 1 ? "periods" : "period"}`;
  return "Base week, no period applies";
}

/**
 * Today to exam, month by month, Monday first. A day is a button with a bar of
 * hours out of 12; periods sit under each week as coloured bands.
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
  const scroller = useRef<HTMLDivElement>(null);
  const fromBand = useRef(false);
  const [cursor, setCursor] = useState(todayIso);
  const [hover, setHover] = useState<string | null>(null);

  const first = todayIso.slice(0, 8) + "01";
  const valid = useMemo(() => periods.filter((p) => p.end >= p.start && p.start && p.end), [periods]);
  const index = useMemo(() => new Map(periods.map((p, i) => [p.id, i])), [periods]);
  const selected = valid.find((p) => p.id === selectedId) ?? null;
  const readIso = hover ?? cursor;

  // Row focus scrolls the period into view; a band click must not move what was clicked.
  useEffect(() => {
    if (fromBand.current) {
      fromBand.current = false;
      return;
    }
    const sc = scroller.current;
    if (!sc || !selected) return;
    const target = selected.start < todayIso ? todayIso : selected.start > examIso ? examIso : selected.start;
    const el = sc.querySelector<HTMLElement>(`[data-d="${target}"]`);
    if (!el) return;
    const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 40;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    sc.scrollTo({ top: Math.max(0, top), behavior: reduce ? "auto" : "smooth" });
  }, [selected, todayIso, examIso]);

  const months = useMemo(() => {
    const f = utc(todayIso);
    const l = utc(examIso);
    const out: Array<{ y: number; m: number }> = [];
    let y = f.getUTCFullYear();
    let m = f.getUTCMonth();
    while (y < l.getUTCFullYear() || (y === l.getUTCFullYear() && m <= l.getUTCMonth())) {
      out.push({ y, m });
      if (++m > 11) {
        m = 0;
        y++;
      }
    }
    return out;
  }, [todayIso, examIso]);

  const sum = useMemo(() => {
    const t = totals(todayIso, examIso, weekly, periods, holidays);
    let study = 0;
    let off = 0;
    for (let d = todayIso; d < examIso; d = addDays(d, 1)) (dayBreakdown(d, weekly, [], holidays).holiday ? off++ : study++);
    return { ...t, study, off };
  }, [todayIso, examIso, weekly, periods, holidays]);

  function onKey(e: KeyboardEvent) {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step === undefined || !(e.target as HTMLElement).closest("[data-d]")) return;
    e.preventDefault();
    let n = addDays(cursor, step);
    if (n < first) n = first;
    if (n > examIso) n = examIso;
    scroller.current?.querySelector<HTMLElement>(`[data-d="${n}"]`)?.focus();
  }

  const rb = dayBreakdown(readIso, weekly, periods, holidays);
  const diff = sum.withPeriods - sum.baseOnly;
  const verdict =
    diff === 0
      ? `Your periods leave the total unchanged at ${whole.format(sum.withPeriods)} h.`
      : `Your periods ${diff > 0 ? "add" : "remove"} ${whole.format(Math.abs(diff))} h, for ${whole.format(sum.withPeriods)} h before the exam.`;

  return (
    <div className={s.root}>
      <div className={s.readout} role="status" aria-live="polite" aria-atomic="true">
        <b>{sentence(readIso, rb, readIso === examIso)}</b>
        <span>{status(readIso, rb, readIso === examIso, todayIso)}</span>
      </div>

      <div
        ref={scroller}
        className={s.cal}
        role="group"
        aria-label="Study hours by day. Arrow keys move between days."
        style={{ "--sc": selected ? periodColor(index.get(selected.id) ?? 0) : "transparent" } as React.CSSProperties}
        onKeyDown={onKey}
        onMouseLeave={() => setHover(null)}
      >
        {months.map(({ y, m }) => {
          const ms = monthStart(y, m);
          const ml = monthEnd(y, m);
          const weeks: string[] = [];
          for (let ws = addDays(ms, -weekdayIndex(ms)); ws <= ml; ws = addDays(ws, 7)) weeks.push(ws);
          return (
            <section key={ms} className={s.mon} aria-labelledby={`pc-${ms}`}>
              <h4 id={`pc-${ms}`}>
                {MONTHS[m]} {y}
              </h4>
              <div className={s.wh} aria-hidden>
                {WEEK.map((w) => (
                  <div key={w}>{w}</div>
                ))}
              </div>
              {weeks.map((ws) => {
                const lo = ws < ms ? ms : ws;
                const hi = [addDays(ws, 6), ml, examIso].reduce((a, b) => (a < b ? a : b));
                const active = valid.filter((p) => p.start <= hi && p.end >= lo);
                return (
                  <div key={ws} className={s.wkb}>
                    <div className={s.wk}>
                      {Array.from({ length: 7 }, (_, k) => {
                        const iso = addDays(ws, k);
                        if (iso < ms || iso > ml || iso > examIso) return <div key={k} className={s.blank} aria-hidden />;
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
                              iso < todayIso && s.past,
                              iso === todayIso && s.today,
                              b.holiday && s.hol,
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
                          >
                            <span className={s.dn}>{utc(iso).getUTCDate()}</span>
                            {isExam ? (
                              <>
                                <span className={s.dia} />
                                <span className={s.lb}>Exam</span>
                              </>
                            ) : b.holiday ? (
                              <span className={s.lb}>Holiday</span>
                            ) : (
                              <>
                                <span className={s.trk}>
                                  <i className={s.fill} style={{ height: `${(b.total / MAX_HOURS) * 100}%` }} />
                                  {b.total !== b.base ? (
                                    <u className={s.baseLine} style={{ bottom: `${(b.base / MAX_HOURS) * 100}%` }} />
                                  ) : null}
                                </span>
                                <span className={s.hv}>{formatHours(b.total)}</span>
                              </>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {active.length ? (
                      <div className={s.bands}>
                        {active.map((p, r) => {
                          const i = index.get(p.id) ?? 0;
                          const a = p.start > lo ? p.start : lo;
                          const z = p.end < hi ? p.end : hi;
                          const col = (iso: string) => Math.round((Date.parse(iso) - Date.parse(ws)) / 864e5);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              tabIndex={-1}
                              aria-pressed={p.id === selectedId}
                              aria-label={`Period ${periodLetter(i)}, ${p.name}`}
                              className={s.band}
                              style={{ "--pc": periodColor(i), gridColumn: `${col(a) + 1} / ${col(z) + 2}`, gridRow: r + 1 } as React.CSSProperties}
                              onClick={() => {
                                fromBand.current = true;
                                onSelect(p.id === selectedId ? null : p.id);
                              }}
                            >
                              <span>{periodLetter(i)}</span>
                              <span>{p.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>

      <ul className={s.legend} aria-label="Legend">
        <li>
          <span className={s.lg} style={{ background: "var(--rule)" }}>
            <i style={{ position: "absolute", left: 4, right: 4, bottom: 0, height: "70%", background: "var(--claimed)" }} />
          </span>
          Bar is hours out of 12
        </li>
        <li>
          <span className={s.lg}>
            <u style={{ position: "absolute", left: 0, right: 0, top: 5, borderTop: "1.5px solid var(--text)" }} />
          </span>
          Line is the base week
        </li>
        <li>
          <span className={s.lg} style={{ background: "var(--step-1)", color: "var(--on-gate)", fontSize: 10, fontWeight: 700, lineHeight: "14px", textAlign: "center" }}>
            A
          </span>
          Band is a period
        </li>
        <li>
          <span
            className={s.lg}
            style={{ background: "repeating-linear-gradient(45deg, var(--rule-strong) 0 1px, var(--raised) 1px 5px)", boxShadow: "inset 0 0 0 1px var(--rule)" }}
          />
          Holiday
        </li>
        <li>
          <span className={s.lg}>
            <i style={{ position: "absolute", left: 2, top: 2, width: 10, height: 10, background: "var(--gate)", transform: "rotate(45deg)" }} />
          </span>
          Exam
        </li>
      </ul>

      <div className={s.sum}>
        <p className={s.verdict}>{verdict}</p>
        <div className={s.figs}>
          <div className={s.fig}>
            <b>{whole.format(sum.withPeriods)} h</b>
            <span>With periods, today to exam</span>
          </div>
          <div className={s.fig}>
            <b>{whole.format(sum.baseOnly)} h</b>
            <span>Base week only</span>
          </div>
          <div className={s.fig}>
            <b className={diff > 0 ? s.pos : diff < 0 ? s.neg : undefined}>
              {diff > 0 ? "+" : diff < 0 ? MINUS : ""}
              {whole.format(Math.abs(diff))} h
            </b>
            <span>
              Difference, over {sum.study} study days and {sum.off} holiday days
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
