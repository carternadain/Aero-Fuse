"use client";

// How each day went for your net worth: a month at a time with the dollar change written on the day,
// your best and worst days beside it, and the full detail of whichever day you point at or tap.

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { api, fmtPct } from "@/lib/api";
import { haptic } from "@/lib/bus";
import { isHidden } from "@/lib/privacy";
import { fmtUsd } from "./NetWorth";
import Skeleton from "./Skeleton";
import { Empty } from "./ui";

interface Snapshot { date: string; net_worth: number }
interface Day { date: string; usd: number; pct: number; worth: number; since: string | null }

const DAY = 86_400_000;
const TOP = 3;
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const show = (d: string, o: Intl.DateTimeFormatOptions) => utc(d).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
const short = (d: string) => show(d, { month: "short", day: "numeric" });
const signed = (n: number) => (isHidden() ? fmtUsd(n) : `${n < 0 ? "−" : "+"}${fmtUsd(Math.abs(n))}`);
const tone = (n: number) => (n >= 0 ? "text-up" : "text-down");
const shiftMonth = (m: string, by: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + by, 1)).toISOString().slice(0, 7); };

/** Small enough for a square on a phone: +340, −1.2k. Shows the percent when balances are hidden. */
function tiny(d: Day): string {
  if (isHidden()) return fmtPct(d.pct, 1);
  const a = Math.abs(d.usd), s = d.usd < 0 ? "−" : "+";
  return a >= 99_950 ? `${s}${Math.round(a / 1000)}k` : a >= 999.5 ? `${s}${(a / 1000).toFixed(1)}k` : `${s}${Math.round(a)}`;
}

const tint = (pct: number) => // a 3% day is full strength
  `color-mix(in srgb, ${pct >= 0 ? "var(--color-up)" : "var(--color-down)"} ${Math.round(14 + Math.min(1, Math.abs(pct) / 3) * 34)}%, var(--color-panel))`;

function Extremes({ title, days, on, onPick }: { title: string; days: Day[]; on?: string; onPick: (d: Day) => void }) {
  return (
    <div className="min-w-0">
      <h3 className="px-2 text-note font-semibold text-dim">{title}</h3>
      {days.length === 0 && <p className="px-2 py-2 text-note text-dim">None yet</p>}
      <ul className="mt-1">
        {days.map((d) => (
          <li key={d.date}>
            <button type="button" onClick={() => onPick(d)} aria-pressed={on === d.date}
                    className={`w-full min-h-11 flex items-center justify-between gap-2 rounded-lg px-2 text-left tabular-nums hover:bg-panel2/60 focus-visible:outline-2 focus-visible:outline-cyan ${on === d.date ? "bg-panel2" : ""}`}>
              <span className="text-body text-txt">{short(d.date)}</span>
              <span className="text-right leading-tight">
                <span className={`block text-body font-bold ${tone(d.usd)}`}>{signed(d.usd)}</span>
                <span className="block text-caption text-dim">{fmtPct(d.pct)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function NetWorthCalendar() {
  const [snaps, setSnaps] = useState<Snapshot[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [month, setMonth] = useState<string | null>(null); // null = the latest one
  const [picked, setPicked] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  const load = () => { setFailed(false); api.get<Snapshot[]>("/api/networth/history").then(setSnaps).catch(() => setFailed(true)); };
  useEffect(load, []);

  const { days, byDate, best, worst } = useMemo(() => {
    const days: Day[] = [];
    const s = snaps ?? [];
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1], b = s[i];
      if (!a.net_worth) continue;
      const gap = Math.round((utc(b.date).getTime() - utc(a.date).getTime()) / DAY);
      days.push({ date: b.date, usd: b.net_worth - a.net_worth, pct: ((b.net_worth - a.net_worth) / Math.abs(a.net_worth)) * 100, worth: b.net_worth, since: gap > 1 ? a.date : null });
    }
    const bySize = [...days].sort((x, y) => y.usd - x.usd);
    return {
      days, byDate: new Map(days.map((d) => [d.date, d])),
      best: bySize.filter((d) => d.usd > 0).slice(0, TOP), worst: bySize.filter((d) => d.usd < 0).reverse().slice(0, TOP),
    };
  }, [snaps]);

  const last = days[days.length - 1];
  const m = month ?? last?.date.slice(0, 7) ?? "";
  const first = days[0]?.date.slice(0, 7) ?? "";
  const inMonth = days.filter((d) => d.date.startsWith(m));
  const sum = inMonth.reduce((t, d) => t + d.usd, 0);
  const ups = inMonth.filter((d) => d.usd >= 0).length;
  const focusDay = byDate.get(hover ?? "") ?? byDate.get(picked ?? "") ?? inMonth[inMonth.length - 1] ?? last;

  const cells = useMemo(() => {
    if (!m) return [];
    const [y, mo] = m.split("-").map(Number);
    const lead = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
    const n = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return [...Array<null>(lead).fill(null), ...Array.from({ length: n }, (_, i) => `${m}-${String(i + 1).padStart(2, "0")}`)];
  }, [m]);

  const go = (by: number) => { haptic(); setMonth(shiftMonth(m, by)); setPicked(null); setHover(null); };
  const pick = (d: Day) => { haptic(); setMonth(d.date.slice(0, 7)); setPicked(d.date); setHover(null); };
  const onKey = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step || !focusDay) return;
    e.preventDefault();
    const i = inMonth.findIndex((d) => d.date === focusDay.date);
    const want = utc(focusDay.date).getTime() + step * DAY;
    // The nearest recorded day in that direction
    const next = step < 0 ? inMonth.slice(0, i).reverse().find((d) => utc(d.date).getTime() <= want) : inMonth.slice(i + 1).find((d) => utc(d.date).getTime() >= want);
    if (!next) return;
    setPicked(next.date); setHover(null);
    grid.current?.querySelector<HTMLElement>(`[data-day="${next.date}"]`)?.focus();
  };
  const arrow = "size-10 shrink-0 flex items-center justify-center rounded-lg text-dim hover:text-txt hover:bg-panel2 disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-cyan";

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><CalendarDays size={14} />Net worth calendar</span>
        <span className="text-note text-dim">What each day added or took away</span>
      </div>

      {failed && !snaps ? <Empty retry={load}>Couldn&apos;t load your saved days.</Empty>
        : !snaps ? <div className="p-4"><Skeleton className="h-72 w-full" /></div>
        : !focusDay ? <Empty>Your net worth is saved once a day. After two days, each one shows up here with what it gained or lost.</Empty>
        : (
        <div className="p-4 space-y-4 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_260px] lg:gap-6">
          <div className="min-w-0">
            <div className="flex items-center gap-1 -mt-1 mb-2">
              <button type="button" className={`${arrow} -ml-2`} onClick={() => go(-1)} disabled={m <= first} aria-label="Previous month"><ChevronLeft size={18} aria-hidden /></button>
              <h3 className="text-head font-bold text-txt" aria-live="polite">{show(`${m}-01`, { month: "long", year: "numeric" })}</h3>
              <button type="button" className={arrow} onClick={() => go(1)} disabled={m >= last.date.slice(0, 7)} aria-label="Next month"><ChevronRight size={18} aria-hidden /></button>
              <span className="ml-auto text-right leading-tight tabular-nums">
                <span className={`block text-head font-bold ${inMonth.length ? tone(sum) : "text-dim"}`}>{inMonth.length ? signed(sum) : "No days saved"}</span>
                {inMonth.length > 0 && <span className="block text-caption text-dim">{ups} up, {inMonth.length - ups} down</span>}
              </span>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-caption text-dim mb-1" aria-hidden>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <span key={d}>{d}</span>)}
            </div>
            <div ref={grid} role="group" aria-label="Days" className="grid grid-cols-7 gap-1" data-noswipe onKeyDown={onKey} onPointerLeave={() => setHover(null)}>
              {cells.map((date, i) => {
                if (!date) return <span key={i} />;
                const d = byDate.get(date);
                const n = Number(date.slice(8));
                if (!d) return <span key={i} onPointerEnter={() => setHover(null)} className="h-12 sm:h-14 lg:h-16 rounded-lg bg-panel2/40 px-1.5 pt-1 text-caption text-faint tabular-nums">{n}</span>;
                const on = d.date === focusDay.date;
                return (
                  <button key={i} type="button" data-day={date} tabIndex={on ? 0 : -1} aria-pressed={on}
                          aria-label={`${show(date, { weekday: "long", month: "long", day: "numeric" })}: ${signed(d.usd)}, ${fmtPct(d.pct)}`}
                          onClick={() => pick(d)} onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover(date); }}
                          style={{ background: tint(d.pct) }}
                          className={`h-12 sm:h-14 lg:h-16 min-w-0 rounded-lg px-1.5 py-1 flex flex-col justify-between text-left text-txt tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan ${on ? "ring-2 ring-txt" : ""}`}>
                    <span className="text-caption leading-none">{n}</span>
                    <span className="self-end max-w-full text-[11px] sm:text-note font-bold leading-none -mr-0.5 whitespace-nowrap">{tiny(d)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="min-w-0 space-y-4">
            <div className="rounded-xl border border-edge bg-panel2/40 p-3" aria-live="polite">
              <div className="text-note text-dim">{show(focusDay.date, { weekday: "long", month: "short", day: "numeric" })}</div>
              <div className={`mt-0.5 font-display text-[28px] leading-tight font-bold tabular-nums ${tone(focusDay.usd)}`}>{signed(focusDay.usd)}</div>
              <div className="text-body text-dim tabular-nums">{fmtPct(focusDay.pct)}, ending at <span className="text-txt font-semibold">{fmtUsd(focusDay.worth)}</span></div>
              {focusDay.since && <p className="mt-1 text-note text-dim">Covers everything since {short(focusDay.since)}, the last day saved before it.</p>}
            </div>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-1 lg:gap-4">
              <Extremes title="Best days" days={best} on={picked ?? undefined} onPick={pick} />
              <Extremes title="Worst days" days={worst} on={picked ?? undefined} onPick={pick} />
            </div>
          </div>
        </div>
      )}
      {focusDay && <p className="px-4 py-3 border-t border-edge text-note text-dim">Money you add, take out or borrow counts too, not only market moves.</p>}
    </section>
  );
}
