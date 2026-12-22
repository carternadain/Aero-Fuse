"use client";

import { useEffect, useState } from "react";
import { Bell, CalendarClock, ChevronRight, Clock, Flag, Flame, ListChecks, Gauge, Snowflake, Star, Target, type LucideIcon } from "lucide-react";
import { api } from "@/lib/api";
import { haptic, navigate, onAccountsChanged, openBalances, openTicker, type NavTarget, type TickerTarget } from "@/lib/bus";
import { isHidden } from "@/lib/privacy";
import { recall, remember } from "@/lib/remember";
import Skeleton from "./Skeleton";

interface Item {
  icon: string; tone: "up" | "down" | "amber" | "cyan" | "flat"; text: string; sub?: string; money?: boolean;
  go?: NavTarget; open?: "balances"; ticker?: TickerTarget;
}

const ICON: Record<string, LucideIcon> = {
  target: Target, flame: Flame, snow: Snowflake, clock: Clock, bell: Bell, calendar: CalendarClock,
  gauge: Gauge, flag: Flag, star: Star, check: ListChecks,
};
// Only the ones that need you are colored; the rest are there to read.
const TONE: Record<Item["tone"], string> = { up: "text-dim", down: "text-down", amber: "text-amber", cyan: "text-dim", flat: "text-dim" };

let cache: { items: Item[]; more: number } | null = null;

/** The few things worth knowing today, each one tap away from where to act on it. */
export default function TodayBrief() {
  const [d, setD] = useState(cache);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const load = () => api.get<{ items: Item[]; more: number }>("/api/brief").then((r) => { cache = r; setD(r); remember("brief", r); }).catch(() => setFailed(true));
    if (!cache) setD(recall<NonNullable<typeof cache>>("brief"));
    load();
    const t = setInterval(load, 300_000);
    const off = onAccountsChanged(load);
    return () => { clearInterval(t); off(); };
  }, []);

  const items = d?.items.filter((i) => i.icon !== "move") ?? []; // the line at the top of Home already says it
  const mask = (t: string) => (isHidden() ? t.replace(/[−+-]?\$[\d,]+(\.\d+)?/g, "•••") : t);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">Worth knowing</h2>
      </div>
      {!d && failed ? (
        <p className="px-4 py-4 text-body text-dim">Couldn&apos;t load this right now.</p>
      ) : !d ? (
        <div className="p-3 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9" />)}</div>
      ) : !items.length ? (
        <p className="px-4 py-4 text-note text-dim">Nothing needs you today.</p>
      ) : (
        <div>
          {items.map((it, i) => {
            const Icon = ICON[it.icon] ?? Bell;
            const act = () => { haptic(); if (it.open) openBalances(); else if (it.ticker) openTicker(it.ticker); else if (it.go) navigate(it.go); };
            return (
              <button key={i} onClick={act}
                      className="w-full flex items-center gap-3 px-4 min-h-[56px] py-2.5 border-t border-edge/50 first:border-t-0 text-left hover:bg-panel2/50 active:bg-panel2">
                <Icon size={18} strokeWidth={1.9} className={`shrink-0 ${TONE[it.tone]}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-body text-txt leading-snug">{it.money ? mask(it.text) : it.text}</span>
                  {it.sub && <span className="block text-note text-dim">{it.sub}</span>}
                </span>
                <ChevronRight size={14} className="text-faint shrink-0" />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
