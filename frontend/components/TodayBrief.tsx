"use client";

import { useEffect, useState } from "react";
import { Bell, CalendarClock, ChevronRight, Clock, Flag, Flame, Gauge, Snowflake, Sparkles, Star, Target, TrendingDown, TrendingUp, type LucideIcon } from "lucide-react";
import { api } from "@/lib/api";
import { haptic, navigate, openTicker, type NavTarget, type TickerTarget } from "@/lib/bus";
import { isHidden } from "@/lib/privacy";
import { recall, remember } from "@/lib/remember";
import Skeleton from "./Skeleton";
import { MoreButton } from "./ui";

const FIRST = 3; // Home stays short: the rest is one tap away

interface Item {
  icon: string; tone: "up" | "down" | "amber" | "cyan" | "flat"; text: string; sub?: string; money?: boolean;
  go?: NavTarget; ticker?: TickerTarget;
}

const ICON: Record<string, LucideIcon> = {
  target: Target, flame: Flame, snow: Snowflake, clock: Clock, bell: Bell, calendar: CalendarClock,
  gauge: Gauge, flag: Flag, star: Star,
};
const TONE: Record<Item["tone"], string> = {
  up: "text-up bg-up/10", down: "text-down bg-down/10", amber: "text-amber bg-amber/10", cyan: "text-cyan bg-cyan/10", flat: "text-dim bg-panel2",
};

let cache: { items: Item[]; more: number } | null = null;

/** The few things worth knowing today, each one tap away from where to act on it. */
export default function TodayBrief() {
  const [d, setD] = useState(cache);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const load = () => api.get<{ items: Item[]; more: number }>("/api/brief").then((r) => { cache = r; setD(r); remember("brief", r); }).catch(() => setFailed(true));
    if (!cache) setD(recall<NonNullable<typeof cache>>("brief"));
    load();
    const t = setInterval(load, 300_000);
    return () => clearInterval(t);
  }, []);

  const mask = (t: string) => (isHidden() ? t.replace(/[−+-]?\$[\d,]+(\.\d+)?/g, "•••") : t);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><Sparkles size={14} />Today&apos;s brief</span>
      </div>
      {!d && failed ? (
        <p className="px-4 py-4 text-body text-dim">Couldn&apos;t load this right now.</p>
      ) : !d ? (
        <div className="p-3 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9" />)}</div>
      ) : !d.items.length ? (
        <p className="px-4 py-4 text-note text-dim">Quiet day. Nothing stretched, expiring or alerting.</p>
      ) : (
        <div>
          {(all ? d.items : d.items.slice(0, FIRST)).map((it, i) => {
            const Icon = it.icon === "move" ? (it.tone === "up" ? TrendingUp : TrendingDown) : ICON[it.icon] ?? Sparkles;
            const act = () => { haptic(); if (it.ticker) openTicker(it.ticker); else if (it.go) navigate(it.go); };
            return (
              <button key={i} onClick={act}
                      className="w-full flex items-center gap-3 px-4 min-h-[56px] py-2.5 border-t border-edge/50 first:border-t-0 text-left hover:bg-panel2/50 active:bg-panel2">
                <span className={`rounded-lg p-2 shrink-0 ${TONE[it.tone]}`}><Icon size={16} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-body text-txt leading-snug">{it.money ? mask(it.text) : it.text}</span>
                  {it.sub && <span className="block text-note text-dim">{it.sub}</span>}
                </span>
                <ChevronRight size={14} className="text-faint shrink-0" />
              </button>
            );
          })}
          {d.items.length > FIRST && (
            <MoreButton open={all} more={`Show ${d.items.length - FIRST} more`} onClick={() => setAll(!all)} />
          )}
        </div>
      )}
    </section>
  );
}
