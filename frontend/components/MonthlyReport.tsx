"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { api, fmtPct } from "@/lib/api";
import { on, openReport } from "@/lib/bus";
import { fmtCents, isHidden } from "@/lib/privacy";
import { money, parseDay } from "./cashShared";
import Skeleton from "./Skeleton";
import StatTile, { StatRow } from "./StatTile";
import { Empty, Sheet, SHEET_BTN } from "./ui";

interface Mover { symbol: string; pct: number; usd: number }
interface Report {
  month: string; label: string; complete: boolean;
  nw_start: number | null; nw_end: number | null; change: number | null; change_pct: number | null; estimated: boolean; since: string | null;
  best_day: { t: number; usd: number } | null; worst_day: { t: number; usd: number } | null;
  top: Mover[]; bottom: Mover[]; planned_in: number; match_in: number;
  spent: number | null; earned: number | null; series: { t: number; p: number }[];
}

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const signed = (n: number) => (isHidden() ? "•••" : `${n >= 0 ? "+" : "−"}${fmtCents(Math.abs(n))}`);
const day = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: "short", day: "numeric" });

function lastMonths(n: number): string[] {
  const out = [], d = new Date();
  d.setDate(1);
  for (let i = 0; i < n; i++) { out.push(ym(d)); d.setMonth(d.getMonth() - 1); }
  return out; // newest first
}

const whole = (n: number) => (isHidden() ? "•••" : money(Math.round(n)));

/** The month's net worth as one line, starting from a dashed level so up and down read at a glance. */
function MonthLine({ series, up }: { series: Report["series"]; up: boolean }) {
  const v = series.map((s) => s.p), lo = Math.min(...v), k = Math.max(...v) - lo || 1;
  const y = (n: number) => 4 + (1 - (n - lo) / k) * 92;
  const color = up ? "var(--color-up)" : "var(--color-down)";
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="block w-full h-28 my-4" aria-hidden>
      <line x1="0" x2="100" y1={y(v[0])} y2={y(v[0])} stroke="var(--color-edge2)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
      <path d={v.map((n, i) => `${i ? "L" : "M"}${((i / (v.length - 1)) * 100).toFixed(2)} ${y(n).toFixed(2)}`).join("")}
            fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function ReportSheet({ initial, onClose }: { initial: string; onClose: () => void }) {
  const months = useMemo(() => lastMonths(12), []);
  const [month, setMonth] = useState(initial);
  const [got, setGot] = useState<{ month: string; r: Report | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const i = months.indexOf(month);
  const now = got?.month === month ? got : null; // an answer for the month we've left doesn't count
  const r = now?.r;

  useEffect(() => {
    let live = true;
    setGot(null);
    api.get<Report>(`/api/recap/month?month=${month}`).then((x) => live && setGot({ month, r: x })).catch(() => live && setGot({ month, r: null }));
    return () => { live = false; };
  }, [month, attempt]);

  const up = (r?.change ?? 0) >= 0;
  const movers = r ? [...r.top.filter((m) => m.usd > 0), ...r.bottom.filter((m) => m.usd < 0)] : [];
  const most = Math.max(1, ...movers.map((m) => Math.abs(m.usd)));
  return (
    <Sheet title={new Date(month + "-15T12:00:00").toLocaleDateString("en-US", { month: "long", year: "numeric" })} sub={r && !r.complete ? "So far" : "Monthly report"} onClose={onClose}
           actions={<>
             <button type="button" className={SHEET_BTN} aria-label="Previous month" disabled={i < 0 || i >= months.length - 1} onClick={() => setMonth(months[i + 1])}><ChevronLeft size={18} aria-hidden /></button>
             <button type="button" className={SHEET_BTN} aria-label="Next month" disabled={i <= 0} onClick={() => setMonth(months[i - 1])}><ChevronRight size={18} aria-hidden /></button>
           </>}>
      {!now ? <div className="p-4 space-y-3" role="status" aria-label="Loading the report"><Skeleton className="h-16" /><Skeleton className="h-28" /><Skeleton className="h-24" /></div>
        : !r ? <Empty retry={() => setAttempt((n) => n + 1)}>Couldn&apos;t load this month.</Empty>
        : (
          <>
            <div className="px-4 pt-2">
              {r.change == null ? <p className="text-head text-dim">No net worth was recorded this month.</p> : <>
                <p className="text-body text-dim">{r.since ? `Since ${day(parseDay(r.since).getTime() / 1000)}, your` : "Your"} net worth went {up ? "up" : "down"}</p>
                <p className={`font-display text-[46px] leading-none tabular-nums ${up ? "text-up" : "text-down"}`}>{whole(Math.abs(r.change))}</p>
                <p className="mt-1.5 text-body text-dim tabular-nums">
                  {r.change_pct != null && <>{fmtPct(r.change_pct)}. </>}{r.nw_start != null && r.nw_end != null && <>From {whole(r.nw_start)} to {whole(r.nw_end)}.</>}
                </p>
              </>}
              {r.series.length > 1 && <MonthLine series={r.series} up={up} />}
            </div>

            <StatRow className="border-t">
              {r.best_day && <StatTile label="Best day" value={signed(r.best_day.usd)} tone="up" note={day(r.best_day.t)} />}
              {r.worst_day && <StatTile label="Worst day" value={signed(r.worst_day.usd)} tone="down" note={day(r.worst_day.t)} />}
              {r.spent != null && <StatTile label="Spent" value={whole(r.spent)} />}
              <StatTile label="Put away by your plan" value={whole(r.planned_in)} note={r.match_in > 0 ? `${whole(r.match_in)} of it free match` : undefined} />
            </StatRow>

            {movers.length > 0 && (
              <div className="px-4 pt-4">
                <h3 className="text-head font-semibold text-txt">What moved you</h3>
                <ul className="mt-2 space-y-2.5">
                  {movers.map((m) => (
                    <li key={m.symbol} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 text-body tabular-nums">
                      <span className="font-semibold text-txt truncate">{m.symbol}</span>
                      <span aria-hidden className={`h-2.5 rounded-full ${m.usd >= 0 ? "bg-up" : "bg-down"}`} style={{ width: `${Math.max(3, (Math.abs(m.usd) / most) * 100)}%` }} />
                      <span className="text-right"><b className={`font-semibold ${m.usd >= 0 ? "text-up" : "text-down"}`}>{signed(m.usd)}</b> <span className="text-note text-dim">{fmtPct(m.pct)}</span></span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {r.estimated && <p className="px-4 pt-4 text-note text-dim leading-relaxed">Nothing was recorded this month, so this is worked out from what you hold now.</p>}
          </>
        )}
    </Sheet>
  );
}

/** Mount once: the report sheet opens on openReport(). */
export default function MonthlyReportHost() {
  const [month, setMonth] = useState<string | null>(null);
  useEffect(() => on<string | null>("app:report", (m) => {
    if (m) return setMonth(m);
    const d = new Date();
    if (d.getDate() <= 7) d.setMonth(d.getMonth() - 1); // early in the month, last month's report is the interesting one
    setMonth(ym(d));
  }), []);
  return month ? <ReportSheet initial={month} onClose={() => setMonth(null)} /> : null;
}

/** Home banner during the first week of a month: last month's report is ready. */
export function ReportBanner() {
  const [show, setShow] = useState(false);
  const d = new Date();
  const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const key = `report-seen-${ym(prev)}`;
  useEffect(() => {
    try { setShow(new Date().getDate() <= 7 && !localStorage.getItem(key)); } catch { /* */ }
  }, [key]);
  if (!show) return null;
  const dismiss = () => { try { localStorage.setItem(key, "1"); } catch { /* */ } setShow(false); };
  return (
    <div className="panel flex items-center gap-1 pr-1">
      <button className="flex-1 min-h-12 px-4 text-left text-head text-txt font-semibold rounded-[14px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan" onClick={() => { dismiss(); openReport(ym(prev)); }}>
        Your {prev.toLocaleDateString([], { month: "long" })} report is ready
      </button>
      <button className="icon-btn" onClick={dismiss} aria-label="Dismiss"><X size={14} /></button>
    </div>
  );
}
