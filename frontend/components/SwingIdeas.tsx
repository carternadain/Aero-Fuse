"use client";

import { useEffect, useMemo, useState } from "react";
import { Lightbulb } from "lucide-react";
import type { SwingIdea } from "@/lib/types";
import { api, fmtPct } from "@/lib/api";
import { openTicker } from "@/lib/bus";
import { useStars } from "@/lib/stars";
import StarButton from "./StarButton";
import Skeleton from "./Skeleton";
import { Empty, MoreButton, RefreshButton, Seg } from "./ui";

type SortKey = "score" | "chg_1m" | "off_high";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "score", label: "Score" },
  { key: "chg_1m", label: "1M" },
  { key: "off_high", label: "Off high" },
];

const TOP = 5;

function bandColor(score: number): string {
  if (score >= 75) return "var(--color-up)";
  if (score >= 60) return "var(--color-cyan)";
  if (score >= 40) return "var(--color-amber)";
  if (score >= 25) return "var(--color-warn)";
  return "var(--color-down)";
}

function Pct({ v }: { v: number | null }) {
  if (v == null) return <span className="text-faint">—</span>;
  return <span className={v >= 0 ? "text-up" : "text-down"}>{fmtPct(v)}</span>;
}

/** One idea per line: ticker and name, 1-month move, score. Tap for the chart and why it's listed. */
function Row({ s, col }: { s: SwingIdea; col: SortKey }) {
  const score = s.score ?? 0;
  const color = bandColor(score);
  const open = () => openTicker({ symbol: s.symbol, kind: "stock" });
  return (
    <div className="relative flex items-center gap-3 pl-4 pr-3 min-h-[56px] py-2 hover:bg-panel2/60 active:bg-panel2">
      <div className="flex-1 min-w-0">
        {/* The button's ::after covers the row, so the star can sit beside it instead of inside it */}
        <button onClick={open}
                className="block text-left text-head font-bold text-txt leading-tight after:absolute after:inset-0
                           focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-cyan">
          {s.symbol}
        </button>
        <div className="text-note text-dim truncate leading-tight mt-0.5">{s.name === s.symbol ? s.sector : s.name}</div>
      </div>
      <span className="text-body tabular-nums w-16 text-right">
        {col === "off_high" ? <Pct v={s.off_high} /> : <Pct v={s.chg_1m} />}
      </span>
      <div className="w-[72px] text-right">
        <div className="text-head font-bold tabular-nums leading-tight" style={{ color }}>{s.score ?? "—"}</div>
        <div className="text-caption font-semibold truncate leading-tight" style={{ color }}>{s.label}</div>
      </div>
      <StarButton symbol={s.symbol} kind="stock" size={17} className="z-10" />
    </div>
  );
}

/**
 * Buy ideas from ~115 optionable names. Shows the top few you haven't starred yet;
 * "Show all" opens the full list with sector filters and sorting.
 */
export default function SwingIdeas() {
  const [stocks, setStocks] = useState<SwingIdea[] | null>(null);
  const [sectors, setSectors] = useState<string[]>([]);
  const [sector, setSector] = useState("All");
  const [sort, setSort] = useState<SortKey>("score");
  const [all, setAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const { items: stars, loaded: starsLoaded } = useStars();
  // Starred names already sit in the Starred list below. Snapshot them once so starring a top
  // idea doesn't make it jump out from under your finger.
  const [skip, setSkip] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (starsLoaded && !skip) setSkip(new Set(stars.filter((x) => x.kind === "stock").map((x) => x.symbol)));
  }, [starsLoaded, stars, skip]);

  const load = () => {
    setLoading(true);
    api.get<{ sectors: string[]; stocks: SwingIdea[] }>("/api/markets/discover")
      .then((r) => { setStocks(r.stocks); setSectors(r.sectors); })
      .catch(() => setStocks((s) => s ?? []))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const top = useMemo(() => (stocks ?? [])
    .filter((s) => s.score != null && !skip?.has(s.symbol))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, TOP), [stocks, skip]);

  const shown = useMemo(() => {
    const rows = (stocks ?? []).filter((s) => sector === "All" || s.sector === sector);
    // Off high: most beaten-down first; everything else: highest first.
    const val = (s: SwingIdea) => s[sort] ?? (sort === "off_high" ? 0 : -Infinity);
    return [...rows].sort((a, b) => (sort === "off_high" ? val(a) - val(b) : val(b) - val(a)));
  }, [stocks, sector, sort]);

  const list = all ? shown : top;
  const n = stocks?.length ?? 0;

  return (
    <section className="panel overflow-hidden">
      <div className="panel-head">
        <span className="panel-title"><Lightbulb size={14} />{all ? "All ideas" : "Top ideas"}</span>
        {!all && <span className="text-note text-dim">1-month move and score</span>}
        {all && (
          <div className="flex items-center gap-2">
            <Seg compact label="Sort by" value={sort} onChange={setSort} options={SORTS.map((x) => [x.key, x.label] as const)} />
            <RefreshButton what="ideas" busy={loading} onClick={load} />
          </div>
        )}
      </div>

      {all && (
        <div data-noswipe className="flex gap-1.5 px-3 py-2 border-b border-edge overflow-x-auto">
          {["All", ...sectors].map((s) => (
            <button key={s} onClick={() => setSector(s)} aria-pressed={sector === s} className="chip">
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="divide-y divide-edge/60">
        {!stocks ? (
          <div className="p-3 space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-11" />)}</div>
        ) : list.length === 0 ? (
          <Empty>{loading ? "Scoring ideas…" : n ? "Nothing new right now. You've starred the best ones." : "No ideas yet. Pull down to refresh."}</Empty>
        ) : (
          list.map((s) => <Row key={s.symbol} s={s} col={all ? sort : "chg_1m"} />)
        )}
      </div>

      {n > TOP && <MoreButton open={all} more={`Show all ${n}`} less="Show top ideas" onClick={() => setAll(!all)} />}
    </section>
  );
}
