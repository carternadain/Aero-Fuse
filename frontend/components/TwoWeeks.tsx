"use client";

// The next two weeks in one place: paydays, bills, buys, earnings, expirations and the big reports.
// Fourteen days to glance at, the list under them to read. Tap a day to see only that day.

import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { addDays, whenWords, type Ahead, type AheadEvent } from "@/lib/ahead";
import { haptic, navigate, onAccountsChanged, onBudgetChanged, openTicker } from "@/lib/bus";
import { localToday } from "@/lib/categories";
import { usePrivacy } from "@/lib/privacy";
import { recall, remember } from "@/lib/remember";
import { money, parseDay, signedMoney } from "./cashShared";
import Skeleton from "./Skeleton";
import { Empty, MoreButton } from "./ui";

const FIRST = 4;
const isMoney = (e: AheadEvent) => e.signed != null || e.kind === "in" || e.kind === "out";
const flow = (e: AheadEvent) => e.signed ?? (e.kind === "in" ? e.amount ?? 0 : e.kind === "out" ? -(e.amount ?? 0) : 0);

/** −$1,650 as "−1.7k": small enough for a day */
function tiny(n: number): string {
  const a = Math.abs(n), s = a >= 9950 ? `${Math.round(a / 1000)}k` : a >= 1000 ? `${(a / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(Math.round(a));
  return `${n < 0 ? "−" : "+"}${s}`;
}

/** Shared by the calendar and the line at the top of Home. */
export function useAhead(): Ahead | null {
  const [d, setD] = useState<Ahead | null>(null);
  useEffect(() => {
    let alive = true;
    const today = localToday();
    const old = recall<Ahead>("ahead");
    if (old?.start === today) setD(old);
    const load = () => api.get<Ahead>(`/api/ahead?today=${localToday()}`).then((r) => { if (alive) { setD(r); remember("ahead", r); } }).catch(() => {});
    load();
    const offs = [onBudgetChanged(load), onAccountsChanged(load)];
    return () => { alive = false; offs.forEach((f) => f()); };
  }, []);
  return d;
}

export default function TwoWeeks({ data: d }: { data: Ahead | null }) {
  const hidden = usePrivacy();
  const [day, setDay] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const days = useMemo(() => {
    if (!d) return [];
    return Array.from({ length: d.days }, (_, i) => {
      const date = addDays(d.start, i), events = d.events.filter((e) => e.date === date);
      return { date, events, net: events.reduce((t, e) => t + flow(e), 0), market: events.some((e) => !isMoney(e)) };
    });
  }, [d]);

  if (!d) return <section className="panel p-4 space-y-3" aria-busy="true"><Skeleton className="h-5 w-40" /><Skeleton className="h-28" /><Skeleton className="h-28" /></section>;

  const picked = day ? days.find((x) => x.date === day) : null;
  const rows = picked ? picked.events : all ? d.events : d.events.slice(0, FIRST);
  const walk = d.cash?.walk;

  return (
    <section className="panel" aria-labelledby="ahead-h">
      <div className="panel-head">
        <h2 id="ahead-h" className="panel-title">Next two weeks</h2>
        {picked && <button type="button" className="min-h-10 -my-2 px-2 -mr-2 text-note font-semibold text-up rounded-lg focus-visible:outline-2 focus-visible:outline-up" onClick={() => setDay(null)}>Show both weeks</button>}
      </div>

      <div className="grid grid-cols-7 gap-1 p-2.5">
        {days.map((x, i) => {
          const dt = parseDay(x.date), on = day === x.date, first = dt.getDate() === 1;
          const said = x.events.length ? x.events.map((e) => e.title).join(", ") : "nothing planned";
          return (
            <button key={x.date} type="button" aria-pressed={on} onClick={() => { haptic(); setDay(on ? null : x.date); }}
                    aria-label={`${dt.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}: ${said}`}
                    className={`min-w-0 h-[62px] rounded-lg flex flex-col items-center pt-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-cyan ${
                      on ? "bg-txt text-bg" : x.events.length ? "bg-panel2/70 hover:bg-panel2" : "hover:bg-panel2/50"}`}>
              <span className={`text-caption leading-none ${on ? "" : i ? "text-dim" : "text-txt font-bold"}`}>{i ? dt.toLocaleDateString("en-US", { weekday: "short" }) : "Today"}</span>
              <span className={`mt-1 text-head leading-none tabular-nums ${on ? "font-bold" : x.events.length ? "text-txt font-bold" : "text-dim"}`}>
                {first ? dt.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : dt.getDate()}
              </span>
              <span className="mt-1 h-3.5 flex items-center gap-1 text-caption leading-none tabular-nums">
                {x.net !== 0 && (hidden ? <span className={`h-1 w-3 rounded-full ${on ? "bg-bg" : x.net > 0 ? "bg-up" : "bg-dim"}`} />
                  : <span className={on ? "" : x.net > 0 ? "text-up font-semibold" : "text-dim"}>{tiny(x.net)}</span>)}
                {x.market && <span className={`size-1.5 rounded-full ${on ? "bg-bg" : "bg-amber"}`} />}
              </span>
            </button>
          );
        })}
      </div>

      <div className="border-t border-edge">
        {!rows.length && (
          picked ? <p className="px-4 py-4 text-body text-dim">Nothing planned that day.</p>
            : <Empty action={{ label: "Add paychecks and bills", onClick: () => navigate({ tab: "wealth", anchor: "sec-cash" }) }}>Your paydays, bills, buys and earnings line up here.</Empty>
        )}
        {rows.map((e, i) => {
          const open = () => { haptic(); if (e.ticker) openTicker(e.ticker); else if (e.go) navigate(e.go); };
          const when = whenWords(e.date, d.start).replace(/^on /, "");
          return (
            <button key={`${e.date}-${e.title}-${i}`} type="button" onClick={open}
                    className="w-full min-h-12 flex items-center gap-3 px-4 py-2 text-left border-t border-edge/60 first:border-t-0 hover:bg-panel2/50 active:bg-panel2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
              <span className="w-[74px] shrink-0 text-note text-dim first-letter:uppercase">{when}</span>
              <span className="min-w-0 flex-1 text-body text-txt truncate">{e.title}</span>
              {e.amount != null && (
                <span className={`shrink-0 text-body tabular-nums ${flow(e) > 0 || e.kind === "dividend" ? "text-up font-semibold" : isMoney(e) ? "text-txt font-semibold" : "text-dim"}`}>
                  {e.approx ? "~" : ""}{isMoney(e) ? signedMoney(flow(e)) : money(e.amount)}
                </span>
              )}
            </button>
          );
        })}
        {!picked && d.events.length > FIRST && <MoreButton open={all} more={`Show all ${d.events.length}`} onClick={() => setAll(!all)} />}
      </div>

      {walk && d.cash && (
        <p className="px-4 py-3 border-t border-edge text-note text-dim leading-relaxed tabular-nums">
          {walk.low_date
            ? <>{d.cash.name} gets as low as <b className={walk.low < 0 ? "text-down" : "text-txt"}>{money(walk.low)}</b> {whenWords(walk.low_date, d.start)}, before everyday spending.</>
            : <>{d.cash.name} never drops below today&apos;s <b className="text-txt">{money(d.cash.balance)}</b>, before everyday spending.</>}
        </p>
      )}
    </section>
  );
}
