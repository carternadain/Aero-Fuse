"use client";

// News as a small front page. "Front page" is one lead and a few short stories picked by what moved in your
// money today, "Your tickers" is one card per holding or watchlist name, "Economy" is rates, inflation and jobs.

import { useEffect, useMemo, useState } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import type { NewsItem, NewsResponse } from "@/lib/types";
import { api, ago, fmtPct } from "@/lib/api";
import { haptic, openTicker } from "@/lib/bus";
import { useLive } from "@/lib/live";
import { recall, remember } from "@/lib/remember";
import Glide from "./Glide";
import { tileColor } from "./PortfolioHeatmap";
import Skeleton from "./Skeleton";
import Sparkline from "./Sparkline";
import { Empty, MoreButton, RefreshButton } from "./ui";

type Story = NewsItem & { full_title?: string; moves?: Record<string, number | null> };
interface Mine { items: Story[]; symbols: string[] }
type Tab = "front" | "tickers" | "economy";
const TABS: [Tab, string][] = [["front", "Front page"], ["tickers", "Your tickers"], ["economy", "Economy"]];

/** Only a clear lean gets a tag; "neutral" (or no AI reading at all) says nothing worth a badge. */
const LEAN: Record<string, { label: string; cls: string; icon: typeof TrendingUp }> = {
  bullish: { label: "Good news", cls: "text-up", icon: TrendingUp },
  bearish: { label: "Bad news", cls: "text-down", icon: TrendingDown },
};
const FIRST = 8; // ticker cards shown before "Show all"
const SIDE = 4;  // stories under the lead

const time = (s: Story) => new Date(s.published).getTime() || 0;
const newest = (a: Story, b: Story) => time(b) - time(a);

interface Group { symbol: string; move: number | null; mine: boolean; items: Story[] }

/** Every story under its ticker, biggest move today first, holdings before names you only watch. */
function byTicker(mine: Story[], watch: Story[]): Group[] {
  const out = new Map<string, Group>();
  const put = (s: Story, isMine: boolean) => {
    for (const sym of s.symbols) {
      const g = out.get(sym) ?? { symbol: sym, move: null, mine: isMine, items: [] };
      if (g.items.some((x) => x.title === s.title)) continue;
      g.items.push(s);
      g.move ??= s.moves?.[sym] ?? null;
      out.set(sym, g);
    }
  };
  mine.forEach((s) => put(s, true));
  watch.forEach((s) => put(s, false));
  const list = [...out.values()];
  list.forEach((g) => g.items.sort(newest));
  return list.sort((a, b) => Number(b.mine) - Number(a.mine) || Math.abs(b.move ?? 0) - Math.abs(a.move ?? 0));
}

function Meta({ s }: { s: Story }) {
  const lean = LEAN[s.sentiment];
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-note text-dim">
      {lean && <span className={`inline-flex items-center gap-1 font-semibold ${lean.cls}`}><lean.icon size={13} aria-hidden />{lean.label}</span>}
      <span>{s.source}</span><span aria-hidden>·</span><span>{ago(s.published)}</span>
    </span>
  );
}

/** The story's link covers its whole block; ticker buttons sit above it. */
function Title({ s, className }: { s: Story; className: string }) {
  return (
    <h3 className={className}>
      <a href={s.url} target="_blank" rel="noreferrer" title={s.full_title ?? s.title}
         className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-cyan">
        {s.title}
      </a>
    </h3>
  );
}

/** A ticker's move today as a colored block: the front page's picture. */
function MoveTile({ g, spark, big = false }: { g: Group; spark?: number[]; big?: boolean }) {
  return (
    <button type="button" onClick={() => { haptic(); openTicker({ symbol: g.symbol }); }} aria-label={`Open ${g.symbol}${g.move != null ? `, ${fmtPct(g.move)} today` : ""}`}
            style={{ background: tileColor(g.move) }}
            className={`relative z-10 shrink-0 text-left text-txt transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-cyan ${
              big ? "w-full flex items-end justify-between gap-4 rounded-xl p-4 min-h-[112px]" : "w-[76px] h-[60px] rounded-lg px-2.5 flex flex-col justify-center"}`}>
      <span className="min-w-0">
        <span className={`block font-bold leading-tight truncate ${big ? "font-display text-[34px]" : "text-body"}`}>{g.symbol}</span>
        <span className={`block tabular-nums font-semibold ${big ? "text-head" : "text-note"}`}>
          {g.move != null ? <>{fmtPct(g.move)}{big && " today"}</> : g.mine ? "Holding" : "Watching"}
        </span>
      </span>
      {big && spark && spark.length > 1 && <span aria-hidden inert><Sparkline data={spark} width={150} height={56} /></span>}
    </button>
  );
}

const EconTile = () => (
  <span aria-hidden className="shrink-0 w-[76px] h-[60px] rounded-lg px-2.5 flex flex-col justify-center bg-amber/15 text-txt">
    <span className="text-note font-bold leading-tight">Economy</span>
  </span>
);

function FrontPage({ groups, macro, sparks }: { groups: Group[]; macro: Story[]; sparks: Record<string, number[]> }) {
  const lead = groups[0];
  const seen = new Set([lead?.items[0]?.title]);
  const side: { g: Group | null; s: Story }[] = [];
  const add = (g: Group | null, s?: Story) => { if (s && !seen.has(s.title)) { seen.add(s.title); side.push({ g, s }); } };
  // your next biggest movers, one big-picture story, then one from your watchlist
  groups.slice(1).filter((g) => g.mine).slice(0, 2).forEach((g) => add(g, g.items[0]));
  add(null, [...macro].sort(newest)[0]);
  groups.filter((g) => !g.mine).slice(0, 1).forEach((g) => add(g, g.items[0]));
  for (const g of groups.slice(3)) { if (side.length >= SIDE) break; add(g, g.items[0]); }

  if (!lead) return macro.length ? <Economy items={macro} /> : null;
  const s = lead.items[0];
  return (
    <>
      <article className="relative p-4 border-b border-edge hover:bg-panel2/40 transition-colors">
        <MoveTile big g={lead} spark={sparks[lead.symbol]} />
        <Title s={s} className="mt-4 font-display text-[24px] sm:text-[28px] leading-[1.15] text-txt text-balance" />
        {s.summary && <p className="mt-2 text-body leading-snug text-dim">{s.summary}</p>}
        <div className="mt-2"><Meta s={s} /></div>
      </article>
      <div className="divide-y divide-edge">
        {side.map(({ g, s: x }) => (
          <article key={x.id} className="relative flex items-center gap-3 px-4 py-3 min-h-[84px] hover:bg-panel2/40 transition-colors">
            {g ? <MoveTile g={g} /> : <EconTile />}
            <div className="min-w-0 flex-1">
              <Title s={x} className="text-head font-semibold leading-snug text-txt line-clamp-2" />
              <div className="mt-1"><Meta s={x} /></div>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}

/** One line per ticker with its newest story; the rest open under it. */
function Tickers({ groups }: { groups: Group[] }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <div className="divide-y divide-edge">
        {(all ? groups : groups.slice(0, FIRST)).map((g) => {
          const more = g.items.slice(1, 4), on = open === g.symbol;
          return (
            <div key={g.symbol}>
              <article className="relative flex items-center gap-3 px-4 py-3 min-h-[84px] hover:bg-panel2/40 transition-colors">
                <MoveTile g={g} />
                <div className="min-w-0 flex-1">
                  <Title s={g.items[0]} className="text-head font-semibold leading-snug text-txt line-clamp-2" />
                  <div className="mt-1"><Meta s={g.items[0]} /></div>
                </div>
                {more.length > 0 && (
                  <button type="button" aria-expanded={on} onClick={() => { haptic(); setOpen(on ? null : g.symbol); }}
                          aria-label={`${on ? "Hide" : "Show"} ${more.length} more about ${g.symbol}`}
                          className="relative z-10 shrink-0 min-w-10 min-h-10 rounded-full text-note font-semibold text-up hover:bg-panel2 focus-visible:outline-2 focus-visible:outline-cyan">
                    {on ? "Less" : `+${more.length}`}
                  </button>
                )}
              </article>
              {on && (
                <ul className="pb-2 pl-[104px] pr-4">
                  {more.map((s) => (
                    <li key={s.id} className="relative py-2 border-t border-edge/60 hover:bg-panel2/40">
                      <Title s={s} className="text-body leading-snug text-txt" />
                      <Meta s={s} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      {groups.length > FIRST && <MoreButton open={all} more={`Show all ${groups.length}`} onClick={() => setAll(!all)} />}
    </>
  );
}

function Economy({ items }: { items: Story[] }) {
  const [lead, ...rest] = [...items].sort(newest);
  return (
    <>
      <article className="relative p-4 border-b border-edge hover:bg-panel2/40 transition-colors">
        <Title s={lead} className="font-display text-[24px] sm:text-[28px] leading-[1.15] text-txt text-balance" />
        {lead.summary && <p className="mt-2 text-body leading-snug text-dim">{lead.summary}</p>}
        <div className="mt-2"><Meta s={lead} /></div>
      </article>
      <div className="divide-y divide-edge">
        {rest.slice(0, 5).map((s) => (
          <article key={s.id} className="relative px-4 py-3 hover:bg-panel2/40 transition-colors">
            <Title s={s} className="text-head font-semibold leading-snug text-txt line-clamp-2" />
            <div className="mt-1"><Meta s={s} /></div>
          </article>
        ))}
      </div>
    </>
  );
}

let mineCache: Mine | null = null;

export default function NewsFeed({ news, onRefresh, loading }: { news: NewsResponse | null; onRefresh: () => void; loading: boolean }) {
  const [tab, setTab] = useState<Tab>("front");
  const [mine, setMine] = useState(mineCache);
  const [mineLoading, setMineLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [byId, setById] = useState<Record<string, number[]>>({});
  const { holdings } = useLive();

  useEffect(() => {
    if (!mineCache) setMine(recall<Mine>("news")); // the last edition while today's loads
    setMineLoading(true);
    api.get<Mine>("/api/news/holdings")
      .then((r) => { mineCache = r; setMine(r); remember("news", r); }).catch(() => {}).finally(() => setMineLoading(false));
  }, [reload]);
  useEffect(() => {
    setById(recall<Record<string, number[]>>("sparks") ?? {});
    api.get<Record<string, number[]>>("/api/portfolio/sparks").then(setById).catch(() => {});
  }, []);

  const sparks = useMemo(() => Object.fromEntries(holdings.map((h) => [h.symbol.toUpperCase(), byId[String(h.id)]]).filter(([, v]) => v)), [holdings, byId]);
  const groups = useMemo(() => byTicker(mine?.items ?? [], news?.watchlist ?? []), [mine, news]);
  const macro = news?.macro ?? [];
  const busy = mineLoading || loading;
  const empty = tab === "economy" ? !macro.length : tab === "tickers" ? !groups.length : !groups.length && !macro.length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div role="tablist" aria-label="News" data-noswipe className="flex gap-1 min-w-0 overflow-x-auto [scrollbar-width:none]">
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => { if (tab !== k) haptic(); setTab(k); }}
                    className={`shrink-0 whitespace-nowrap min-h-10 px-3 sm:px-3.5 rounded-full text-body font-semibold transition-colors focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-cyan ${
                      tab === k ? "text-txt" : "text-dim hover:text-txt"}`}>
              {label}
            </button>
          ))}
          <Glide className="rounded-full bg-panel2 border border-edge2" />
        </div>
        <RefreshButton what="headlines" busy={busy} onClick={() => { setReload((n) => n + 1); onRefresh(); }} />
      </div>
      <section className="panel overflow-hidden" aria-label={TABS.find(([k]) => k === tab)![1]}>
        {empty ? (busy ? (
          <div className="p-4 space-y-3"><Skeleton className="h-28" /><Skeleton className="h-16" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
        ) : <Empty>No headlines right now.</Empty>)
          : tab === "front" ? <FrontPage groups={groups} macro={macro} sparks={sparks} />
          : tab === "tickers" ? <Tickers groups={groups} />
          : <Economy items={macro} />}
      </section>
    </div>
  );
}
