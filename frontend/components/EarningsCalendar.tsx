"use client";

import { useEffect, useState } from "react";
import { CalendarClock, RefreshCw } from "lucide-react";
import type { EarningsRow } from "@/lib/types";
import { api, fmtPrice } from "@/lib/api";
import { openTicker } from "@/lib/bus";
import { SkeletonRows } from "./Skeleton";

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
          <span className="panel-sub text-caption text-faint font-medium ml-1">date · average analyst target</span>
        </span>
        <button className="btn !py-1.5 !px-2" onClick={load} disabled={loading} title="Refresh">
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      <div role="region" aria-label="Upcoming earnings">
        {rows.length === 0 && (
          loading ? <SkeletonRows /> : <p className="p-4 text-body text-dim">No earnings dates came back. Try refreshing.</p>
        )}
        {(all ? rows : rows.slice(0, FIRST)).map((r) => {
          const gap = r.price && r.target_mean ? (r.target_mean / r.price - 1) * 100 : null;
          return (
            <button key={r.symbol} onClick={() => openTicker({ symbol: r.symbol, kind: "stock" })}
                    className="w-full min-h-[60px] flex items-center gap-3 px-4 py-2.5 text-left border-b border-edge last:border-b-0 hover:bg-panel2/60 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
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
        {!all && rows.length > FIRST && (
          <button onClick={() => setAll(true)} className="w-full min-h-11 text-body font-semibold text-up hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
            Show {rows.length - FIRST} more
          </button>
        )}
      </div>
      <p className="px-3 py-2 text-note text-dim border-t border-edge">
        Targets are the analyst average from Yahoo Finance, compared with today&apos;s price.
      </p>
    </section>
  );
}
