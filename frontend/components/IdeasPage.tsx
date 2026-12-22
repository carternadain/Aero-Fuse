"use client";

// Invest › Ideas, top to bottom: the three best ideas as cards, the next ones beside what you starred
// and how sectors are moving, then the research tools.

import { LayoutGrid } from "lucide-react";
import { fmtPct } from "@/lib/api";
import { openTicker } from "@/lib/bus";
import { sectorMoves, useDiscover, useTopIdeas } from "@/lib/discover";
import { reveal } from "@/lib/prefs";
import type { SwingIdea } from "@/lib/types";
import { bandColor } from "./ScoreMeter";
import IdeaTools from "./IdeaTools";
import Skeleton from "./Skeleton";
import StarButton from "./StarButton";
import StarredList from "./StarredList";
import SwingIdeas from "./SwingIdeas";
import { Empty, MoreButton } from "./ui";

const MOVES = [["1 day", "chg_1d"], ["1 month", "chg_1m"], ["3 months", "chg_3m"]] as const;

function IdeaCard({ s }: { s: SwingIdea }) {
  const color = bandColor(s.score ?? 0);
  return (
    <article className="panel relative p-4 hover:border-edge2 transition-colors">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <button onClick={() => openTicker({ symbol: s.symbol, kind: "stock" })}
                  className="block text-left font-display text-[28px] leading-none text-txt after:absolute after:inset-0 after:rounded-[inherit]
                             focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-cyan">
            {s.symbol}
          </button>
          <p className="mt-1.5 text-note text-dim truncate">{[s.name !== s.symbol && s.name, s.sector].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="text-right">
          <div className="font-display text-[28px] leading-none tabular-nums" style={{ color }}>{Math.round(s.score ?? 0)}</div>
          <div className="mt-1.5 text-note font-semibold whitespace-nowrap" style={{ color }}>{s.label}</div>
        </div>
      </div>
      <div className="mt-4 flex items-end justify-between gap-2">
        <dl className="flex gap-5">
          {MOVES.map(([label, k]) => {
            const v = s[k];
            return (
              <div key={k}>
                <dt className="text-caption text-dim">{label}</dt>
                <dd className={`text-body font-semibold tabular-nums ${v == null ? "text-faint" : v >= 0 ? "text-up" : "text-down"}`}>{v != null ? fmtPct(v) : "—"}</dd>
              </div>
            );
          })}
        </dl>
        <StarButton symbol={s.symbol} kind="stock" size={18} className="z-10 -mr-2 -mb-2" />
      </div>
    </article>
  );
}

/** Bars from a shared zero line: strongest sectors on top, weakest at the bottom. */
function SectorBars() {
  const { stocks } = useDiscover();
  const rows = sectorMoves(stocks ?? [], "chg_1d").filter((r) => r.avg != null);
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.avg!)));
  const shown = rows.length > 6 ? [...rows.slice(0, 3), ...rows.slice(-3)] : rows;
  const openAll = () => {
    reveal("sec-sectors");
    setTimeout(() => document.getElementById("sec-sectors")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  };
  return (
    <section className="panel overflow-hidden">
      <div className="panel-head">
        <span className="panel-title"><LayoutGrid size={14} />Sectors today</span>
        {rows.length > 6 && <span className="text-note text-dim">Strongest and weakest</span>}
      </div>
      {!stocks ? <div className="p-3 space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-6" />)}</div>
        : !rows.length ? <Empty>No sector moves yet today.</Empty> : (
          <ul className="px-4 py-3 space-y-2.5">
            {shown.map((r) => {
              const v = r.avg!, w = (Math.abs(v) / max) * 50;
              return (
                <li key={r.name} className="flex items-center gap-3 text-note">
                  <span className="w-[38%] truncate text-txt">{r.name}</span>
                  <span className="relative flex-1 h-2" aria-hidden>
                    <span className="absolute left-1/2 -inset-y-1 w-px bg-edge2" />
                    <span className={`absolute inset-y-0 ${v >= 0 ? "bg-up rounded-r-[4px]" : "bg-down rounded-l-[4px]"}`}
                          style={v >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }} />
                  </span>
                  <span className={`w-14 text-right font-semibold tabular-nums ${v >= 0 ? "text-up" : "text-down"}`}>{fmtPct(v)}</span>
                </li>
              );
            })}
          </ul>
        )}
      {rows.length > 0 && <MoreButton open={false} more={`See all ${rows.length} sectors`} onClick={openAll} />}
    </section>
  );
}

export default function IdeasPage() {
  const { stocks } = useDiscover();
  const best = useTopIdeas(3);
  return (
    <div className="space-y-4">
      <div id="sec-ideas" className="scroll-mt-28">
        <h2 className="px-1 mb-2 text-body font-semibold text-dim">Best scores right now</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {!stocks ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-[138px] rounded-2xl" />)
            : best.length ? best.map((s) => <IdeaCard key={s.symbol} s={s} />)
              : <div className="panel md:col-span-3"><Empty>No scores came back. Pull down to refresh.</Empty></div>}
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
        <div id="sec-swing" className="scroll-mt-28 min-w-0"><SwingIdeas skipTop={3} /></div>
        <div className="space-y-3 min-w-0">
          <div id="sec-starred" className="scroll-mt-28"><StarredList /></div>
          <SectorBars />
        </div>
      </div>
      <IdeaTools />
    </div>
  );
}
