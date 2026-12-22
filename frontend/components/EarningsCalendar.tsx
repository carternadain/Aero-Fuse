"use client";

import { useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import type { EarningsRow } from "@/lib/types";
import { api, fmtPrice } from "@/lib/api";
import { openTicker } from "@/lib/bus";
import { SkeletonRows } from "./Skeleton";
import { Empty, MoreButton, RefreshButton } from "./ui";

const FIRST = 8; // rows shown before "Show more"

function fmtDate(d: string | null) {
  if (!d) return "No date yet";
  const dt = new Date(d + "T00:00:00");
  if (isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function daysUntil(d: string | null): string {
  if (!d) return "";
  const diff = Math.round((new Date(d + "T00:00:00").getTime() - Date.now()) / 86400000);
  if (diff < 0) return "reported";
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  return `in ${diff} days`;
}

/** A little calendar page: month on top, day below. */
export function DateTile({ date }: { date: string | null }) {
  const d = date ? new Date(date + "T00:00:00") : null;
  const ok = d && !isNaN(d.getTime());
  return (
    <span aria-hidden className="shrink-0 w-12 h-12 rounded-lg bg-panel2 flex flex-col items-center justify-center leading-none">
      <span className="text-caption font-semibold text-amber">{ok ? d.toLocaleDateString("en-US", { month: "short" }) : "Date"}</span>
      <span className="mt-1 text-head font-bold tabular-nums text-txt">{ok ? d.getDate() : "?"}</span>
    </span>
  );
}

export default function EarningsCalendar() {
  const [rows, setRows] = useState<EarningsRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [all, setAll] = useState(false);

  const load = () => {
    setLoading(true);
    api
      .get<{ earnings: EarningsRow[] }>("/api/markets/earnings")
      .then((r) => setRows(r.earnings))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">
          <CalendarClock size={14} /> Earnings
          <span className="panel-sub text-note text-dim font-normal ml-1">Next report, and what analysts expect</span>
        </span>
        <RefreshButton what="earnings" busy={loading} onClick={load} />
      </div>

      <div role="region" aria-label="Upcoming earnings">
        {rows.length === 0 && (
          loading ? <SkeletonRows /> : <Empty retry={load}>No earnings dates came back.</Empty>
        )}
        {(all ? rows : rows.slice(0, FIRST)).map((r) => {
          const gap = r.price && r.target_mean ? (r.target_mean / r.price - 1) * 100 : null;
          return (
            <button key={r.symbol} onClick={() => openTicker({ symbol: r.symbol, kind: "stock" })}
                    className="w-full min-h-[60px] flex items-center gap-3 px-4 py-2.5 text-left border-b border-edge last:border-b-0 hover:bg-panel2/60 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
              <DateTile date={r.next_earnings} />
              <span className="min-w-0 flex-1">
                <span className="block text-head font-semibold text-txt">{r.symbol}</span>
                <span className="block text-note text-dim tabular-nums">{[fmtDate(r.next_earnings), daysUntil(r.next_earnings)].filter(Boolean).join(" · ")}</span>
              </span>
              {gap != null && (
                <span className="shrink-0 text-right tabular-nums">
                  <span className={`block text-head font-semibold ${r.bias === "bullish" ? "text-up" : r.bias === "bearish" ? "text-down" : "text-txt"}`}>
                    {gap >= 0 ? "+" : "−"}{Math.abs(gap).toFixed(0)}%
                  </span>
                  <span className="block text-note text-dim">to ${fmtPrice(r.target_mean!)}</span>
                </span>
              )}
            </button>
          );
        })}
        {rows.length > FIRST && <MoreButton open={all} more={`Show all ${rows.length}`} onClick={() => setAll(!all)} />}
      </div>
      <p className="px-3 py-2 text-note text-dim border-t border-edge">
        Targets are the analyst average from Yahoo Finance, compared with today&apos;s price.
      </p>
    </section>
  );
}
