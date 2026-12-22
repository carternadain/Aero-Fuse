"use client";

// Your year, one fact at a time: a short story to tap through, each page one big number on one flat color.
// Only pages with something real to say are shown. Home offers it from mid December through January.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, X } from "lucide-react";
import { api, fmtPct } from "@/lib/api";
import { haptic, on, openYear } from "@/lib/bus";
import { catLabel } from "@/lib/categories";
import { usePrivacy } from "@/lib/privacy";
import { money, parseDay } from "./cashShared";

interface Year {
  year: number; complete: boolean; facts: number;
  worth: { since: string; start: number; end: number; change: number; pct: number | null; high: { date: string; value: number }; line: number[] } | null;
  days: { best: { date: string; usd: number }; worst: { date: string; usd: number } } | null;
  prices: { symbol: string; pct: number }[];
  spending: { total: number; months: number; since: string; top: { category: string; amount: number }[]; place: { name: string; times: number; amount: number } | null } | null;
  auto: { buys: number; days: number; amount: number } | null;
}
const ENOUGH = 2; // facts needed before the story is worth telling

type Look = "ink" | "up" | "amber" | "cyan" | "down";
const LOOK: Record<Look, string> = {
  ink: "bg-bg text-txt", up: "bg-up text-bg", amber: "bg-amber text-bg", cyan: "bg-cyan text-bg", down: "bg-down text-bg",
};
interface Page { key: string; look: Look; body: React.ReactNode; art?: React.ReactNode }

const usd = (n: number) => money(Math.round(n));
const onDay = (iso: string) => parseDay(iso).toLocaleDateString("en-US", { month: "long", day: "numeric" });
const Big = ({ children }: { children: React.ReactNode }) => <p className="font-display text-[clamp(44px,14vw,72px)] leading-[0.98] tabular-nums break-words">{children}</p>;
const Say = ({ children }: { children: React.ReactNode }) => <p className="text-[19px] leading-snug font-medium text-pretty">{children}</p>;

/** The year's line as a solid hill along the bottom of the page, with a flag on its top when `peak`. */
function Hill({ line, peak }: { line: number[]; peak?: boolean }) {
  const lo = Math.min(...line), hi = Math.max(...line), k = hi - lo || 1;
  const d = line.map((v, i) => `${i ? "L" : "M"}${((i / (line.length - 1)) * 100).toFixed(2)} ${(92 - ((v - lo) / k) * 84).toFixed(2)}`).join("");
  const top = line.indexOf(hi);
  return (
    <div aria-hidden className="absolute inset-x-0 bottom-0 h-[42%]">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full"><path d={`${d}L100 100L0 100Z`} fill="currentColor" fillOpacity="0.22" /></svg>
      {peak && <span className="absolute size-5 -ml-2.5 -mt-2.5 rounded-full bg-amber" style={{ left: `clamp(16px, ${(top / (line.length - 1)) * 100}%, calc(100% - 16px))`, top: "8%" }} />}
    </div>
  );
}

/** One dot for each time it happened. */
const Dots = ({ n }: { n: number }) => (
  <div aria-hidden className="flex flex-wrap gap-2 pt-4">{Array.from({ length: Math.min(n, 120) }, (_, i) => <span key={i} className={`rounded-full bg-current ${n > 60 ? "size-3" : "size-5"}`} />)}</div>
);

/** Everything you own, best to worst, from a shared zero line. */
function Ranking({ rows }: { rows: Year["prices"] }) {
  const shown = rows.length > 7 ? [...rows.slice(0, 4), ...rows.slice(-3)] : rows;
  const lo = Math.min(0, ...shown.map((r) => r.pct)), hi = Math.max(0, ...shown.map((r) => r.pct)), k = 100 / (hi - lo || 1);
  return (
    <ul className="space-y-3 pt-4 text-head font-semibold tabular-nums">
      {shown.map((r) => (
        <li key={r.symbol} className="grid grid-cols-[4.5rem_1fr_4rem] items-center gap-3">
          <span className="truncate">{r.symbol}</span>
          <span aria-hidden className="relative h-5"><span className="absolute inset-y-0 rounded-[3px] bg-current" style={{ left: `${(Math.min(0, r.pct) - lo) * k}%`, width: `max(3px, ${Math.abs(r.pct) * k}%)` }} /></span>
          <span className="text-right">{r.pct > 0 ? "+" : r.pct < 0 ? "−" : ""}{Math.abs(r.pct).toFixed(0)}%</span>
        </li>
      ))}
    </ul>
  );
}

/** Best and worst day, to scale: one up from the line, one down. */
function TwoDays({ best, worst }: { best: number; worst: number }) {
  const k = 100 / (Math.max(0, best) + Math.abs(worst) || 1);
  return (
    <div aria-hidden className="pt-4"><div className="relative h-[30vh] max-h-64">
      <span className="absolute left-0 w-[46%] top-0 rounded-t-xl bg-up" style={{ height: `${Math.max(0, best) * k}%` }} />
      <span className="absolute right-0 w-[46%] bottom-0 rounded-b-xl bg-down" style={{ height: `${Math.abs(worst) * k}%` }} />
    </div></div>
  );
}

function pages(y: Year): Page[] {
  const out: Page[] = [];
  const w = y.worth, s = y.spending, up = (w?.change ?? 0) >= 0;
  out.push({ key: "intro", look: "ink", art: w && w.line.length > 2 ? <Hill line={w.line} /> : undefined, body: <>
    <Big>{y.year},<br />in your numbers.</Big><Say>Everything here comes from what you recorded in Aero{y.complete ? "" : ", up to today"}.</Say></> });
  if (w) {
    const early = w.since.slice(5) <= "01-07";
    out.push({ key: "worth", look: up ? "up" : "down", art: w.line.length > 2 ? <Hill line={w.line} /> : undefined, body: <>
      <Say>{early ? "This year" : `Since ${onDay(w.since)}`}, your net worth went {up ? "up" : "down"}</Say><Big>{usd(Math.abs(w.change))}</Big>
      <Say>{w.pct != null && <>{fmtPct(w.pct)}. </>}From {usd(w.start)} to {usd(w.end)}, counting money you added.</Say></> });
    out.push({ key: "high", look: "ink", art: w.line.length > 2 ? <Hill line={w.line} peak /> : undefined, body: <><Say>Your highest day was</Say><Big>{onDay(w.high.date)}</Big><Say>You were worth {usd(w.high.value)}.</Say></> });
  }
  const best = y.prices[0], worst = y.prices[y.prices.length - 1];
  if (best) out.push({ key: "best", look: best.pct >= 0 ? "cyan" : "down", body: <>
    <Say>{best.pct >= 0 ? "Your star of the year" : "The one that held up best"}</Say><Big>{best.symbol}</Big>
    <Say>Its price {best.pct >= 0 ? "rose" : "fell"} {Math.abs(best.pct).toFixed(0)}% this year.{worst !== best && <> {worst.symbol} was at the other end, {worst.pct >= 0 ? "up" : "down"} {Math.abs(worst.pct).toFixed(0)}%.</>}</Say>{worst !== best && <Ranking rows={y.prices} />}</> });
  if (y.days) out.push({ key: "days", look: "ink", body: <>
    <Say>The best day for what you hold</Say><Big>+{usd(Math.max(0, y.days.best.usd))}</Big><Say>on {onDay(y.days.best.date)}. The hardest was {onDay(y.days.worst.date)}, down {usd(Math.abs(y.days.worst.usd))}. You&apos;re still here.</Say><TwoDays best={y.days.best.usd} worst={y.days.worst.usd} /></> });
  if (s && s.top.length) out.push({ key: "spend", look: "amber", body: <>
    <Say>{s.since.slice(5) <= "01-15" ? "You spent" : `Since ${onDay(s.since)}, you spent`}</Say><Big>{usd(s.total)}</Big>
    <ul className="space-y-2.5 pt-1">
      {s.top.map((c) => (
        <li key={c.category}>
          <span className="flex justify-between text-head font-semibold tabular-nums"><span>{catLabel(c.category)}</span><span>{usd(c.amount)}</span></span>
          <span aria-hidden className="mt-1 block h-1.5 rounded-full bg-current" style={{ width: `${Math.max(3, (c.amount / s.top[0].amount) * 100)}%` }} />
        </li>
      ))}
    </ul></> });
  if (s?.place) out.push({ key: "place", look: "ink", body: <>
    <Say>The place that saw you most</Say><Big>{s.place.name}</Big><Say>{s.place.times} times, {usd(s.place.amount)} in all. That&apos;s about {money(s.place.amount / s.place.times)} a visit.</Say><Dots n={s.place.times} /></> });
  if (y.auto) out.push({ key: "auto", look: "up", body: <>
    <Say>Without lifting a finger, you bought on</Say><Big>{y.auto.days} days</Big><Say>Auto-invest put {usd(y.auto.amount)} to work.</Say><Dots n={y.auto.days} /></> });
  out.push({ key: "end", look: "ink", body: <>
    <Big>{y.complete ? "Onward." : `See you in ${y.year + 1}.`}</Big>
    <dl className="divide-y divide-edge text-head">
      {([w && ["Net worth", `${up ? "+" : "−"}${usd(Math.abs(w.change))}`], best && ["Best holding", `${best.symbol} ${fmtPct(best.pct)}`], s && ["Spent", usd(s.total)],
        s?.place && ["Most visited", s.place.name], y.auto && ["Invested automatically", usd(y.auto.amount)]] as ([string, string] | null | undefined)[])
        .filter((r): r is [string, string] => !!r).map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-dim">{k}</dt><dd className="font-semibold tabular-nums text-right">{v}</dd></div>)}
    </dl></> });
  return out;
}

function Story({ y, onClose }: { y: Year; onClose: () => void }) {
  const hidden = usePrivacy();
  const list = useMemo(() => pages(y), [y, hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  const [i, setI] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const page = list[i], last = i === list.length - 1;
  const step = useCallback((n: number) => { haptic(); setI((c) => Math.max(0, Math.min(list.length - 1, c + n))); }, [list.length]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null, prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    box.current?.focus({ preventScroll: true });
    return () => { document.body.style.overflow = prev; opener?.focus?.({ preventScroll: true }); };
  }, []);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "Tab") { // stay inside
      const els = [...box.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")], a = document.activeElement;
      if (e.shiftKey && (a === els[0] || a === box.current)) { e.preventDefault(); els[els.length - 1].focus(); }
      else if (!e.shiftKey && a === els[els.length - 1]) { e.preventDefault(); els[0].focus(); }
    }
  };
  const ring = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current";
  return (
    <div className="sheet-back fixed inset-0 z-[90] bg-black/70 flex items-center justify-center" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={`Your ${y.year}`} tabIndex={-1} onKeyDown={key}
           className={`relative outline-none w-full h-[100dvh] sm:w-[430px] sm:h-[min(760px,92dvh)] sm:rounded-3xl overflow-hidden flex flex-col transition-colors duration-300 ${LOOK[page.look]}`}>
        {page.art}
        <div className="relative z-10 px-4 pt-[max(14px,env(safe-area-inset-top))]">
          <div aria-hidden className="flex gap-1">{list.map((p, n) => <span key={p.key} className={`h-1 flex-1 rounded-full bg-current transition-opacity ${n <= i ? "" : "opacity-25"}`} />)}</div>
          <div className="flex items-center justify-between mt-2">
            <span className="text-note font-semibold">{i + 1} of {list.length}</span>
            <button type="button" onClick={onClose} aria-label="Close" className={`size-11 -mr-2 grid place-items-center rounded-full ${ring}`}><X size={22} aria-hidden /></button>
          </div>
        </div>
        <div key={page.key} aria-live="polite" className="tab-enter relative z-10 flex-1 min-h-0 overflow-y-auto px-6 pt-[6vh] pb-6 space-y-4">{page.body}</div>
        <div className="relative z-10 px-4 pb-[max(18px,env(safe-area-inset-bottom))] flex justify-between items-center">
          <button type="button" disabled={!i} onClick={() => step(-1)} aria-label="Back" className={`size-12 grid place-items-center rounded-full disabled:invisible ${ring}`}><ChevronLeft size={26} aria-hidden /></button>
          <button type="button" onClick={() => (last ? onClose() : step(1))} className={`min-h-12 pl-5 pr-4 rounded-full flex items-center gap-1.5 text-head font-semibold border-2 border-current ${ring}`}>
            {last ? "Done" : "Next"}{!last && <ChevronRight size={18} aria-hidden />}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Mount once: opens on openYear(). */
export default function YearStoryHost() {
  const [y, setY] = useState<Year | null>(null);
  useEffect(() => on<Year | null>("app:year", (d) => {
    if (d) setY(d); else api.get<Year>("/api/recap/year").then(setY).catch(() => {});
  }), []);
  return y ? <Story y={y} onClose={() => setY(null)} /> : null;
}

/** The way in on Home, December 15 to January 31, until you've seen it. */
export function YearBanner() {
  const [y, setY] = useState<Year | null>(null);
  useEffect(() => {
    const d = new Date(), m = d.getMonth();
    if (!(m === 0 || (m === 11 && d.getDate() >= 15))) return;
    try { if (localStorage.getItem(`year-seen-${m ? d.getFullYear() : d.getFullYear() - 1}`)) return; } catch { /* private mode */ }
    api.get<Year>("/api/recap/year").then((r) => { if (r.facts >= ENOUGH) setY(r); }).catch(() => {});
  }, []);
  if (!y) return null;
  const seen = () => { try { localStorage.setItem(`year-seen-${y.year}`, "1"); } catch { /* private mode */ } setY(null); };
  return (
    <div className="flex items-stretch rounded-[14px] bg-amber text-bg">
      <button type="button" onClick={() => { haptic(); openYear(y); seen(); }}
              className="flex-1 min-w-0 min-h-[64px] flex items-center gap-3 pl-5 text-left rounded-[14px] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-bg">
        <span className="font-display text-[22px] leading-tight">Your {y.year}, in your numbers</span>
        <ArrowRight size={22} aria-hidden className="shrink-0" />
      </button>
      <button type="button" onClick={seen} aria-label="Not now" className="w-14 grid place-items-center rounded-[14px] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-bg"><X size={18} aria-hidden /></button>
    </div>
  );
}
