"use client";

import { useState } from "react";
import { Pencil, Search, Star, X } from "lucide-react";
import { fmtPrice, fmtPct } from "@/lib/api";
import { openSearch, openTicker } from "@/lib/bus";
import { toggleStar, useStars } from "@/lib/stars";
import Sparkline from "./Sparkline";
import Skeleton from "./Skeleton";

/** Starred tickers with live price, today's move and how they've done since you starred them. */
export default function StarredList({ compact = false }: { compact?: boolean }) {
  const { items, loaded } = useStars();
  const [edit, setEdit] = useState(false);
  const rows = compact ? items.slice(0, 6) : items;

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><Star size={14} />Starred</span>
        <div className="flex items-center gap-1">
          {items.length > 0 && !compact && (
            <button className={`icon-btn ${edit ? "!text-up" : ""}`} onClick={() => setEdit(!edit)} title={edit ? "Done" : "Edit"} aria-label={edit ? "Done editing" : "Edit starred"} aria-pressed={edit}><Pencil size={13} /></button>
          )}
          <button className="icon-btn" onClick={openSearch} title="Find a ticker to star" aria-label="Find a ticker to star"><Search size={13} /></button>
        </div>
      </div>
      {!loaded ? (
        <div className="p-3 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>
      ) : !items.length ? (
        <p className="px-4 py-5 text-body text-dim">
          Tap <Star size={12} className="inline align-[-1px] text-amber" aria-label="star" /> on any ticker to keep it here.
        </p>
      ) : (
        <div>
          {rows.map((s) => {
            const up = (s.change_1d ?? 0) >= 0;
            return (
              <div key={`${s.kind}:${s.symbol}`}
                   className="relative flex items-center gap-3 px-4 min-h-[56px] py-2 border-t border-edge/50 first:border-t-0 hover:bg-panel2/60">
                <div className="min-w-0 w-[30%]">
                  <button disabled={edit} onClick={() => openTicker({ symbol: s.symbol, kind: s.kind })}
                          className="block max-w-full text-left text-head font-bold text-txt truncate after:absolute after:inset-0
                                     focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-cyan">
                    {s.symbol}
                  </button>
                  <div className="text-note text-dim truncate">
                    {s.since_pct != null ? <>since ★ <span className={s.since_pct >= 0 ? "text-up" : "text-down"}>{fmtPct(s.since_pct)}</span></>
                      : s.name ?? (s.kind === "crypto" ? "crypto" : "")}
                  </div>
                </div>
                <div className="flex-1 flex justify-center min-w-0">
                  {s.spark.length > 1 ? <Sparkline data={s.spark} width={88} height={28} /> : <span className="w-[88px]" />}
                </div>
                <div className="text-right shrink-0 min-w-[72px]">
                  <div className="text-body font-bold tabular-nums text-txt">{s.price != null ? `$${fmtPrice(s.price)}` : "—"}</div>
                  <div className={`text-caption tabular-nums ${up ? "text-up" : "text-down"}`}>
                    {s.change_1d != null ? fmtPct(s.change_1d, 2) : ""}
                  </div>
                </div>
                {edit && (
                  <button className="icon-btn z-10" onClick={() => toggleStar(s.symbol, s.kind)} title="Unstar" aria-label={`Unstar ${s.symbol}`}>
                    <X size={14} />
                  </button>
                )}
              </div>
            );
          })}
          {compact && items.length > rows.length && (
            <div className="px-4 py-2 text-caption text-faint border-t border-edge/50">+{items.length - rows.length} more in Invest › Ideas</div>
          )}
        </div>
      )}
    </section>
  );
}
