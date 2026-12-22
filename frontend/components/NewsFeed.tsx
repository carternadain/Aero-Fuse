"use client";

import { useEffect, useState } from "react";
import { Newspaper, TrendingDown, TrendingUp } from "lucide-react";
import type { NewsItem, NewsResponse } from "@/lib/types";
import { api, ago } from "@/lib/api";
import { openTicker } from "@/lib/bus";
import { SkeletonRows } from "./Skeleton";
import { Empty, MoreButton, RefreshButton, Seg } from "./ui";

type MineItem = NewsItem & { moves?: Record<string, number | null> };
let mineCache: { items: MineItem[]; symbols: string[] } | null = null;

/** Only a clear lean gets a tag; "neutral" (or no AI reading at all) says nothing worth a badge. */
const LEAN: Record<string, { label: string; cls: string; icon: typeof TrendingUp }> = {
  bullish: { label: "Good news", cls: "text-up", icon: TrendingUp },
  bearish: { label: "Bad news", cls: "text-down", icon: TrendingDown },
};
const FIRST = 8; // headlines shown before "Show more"

function NewsRow({ item }: { item: MineItem }) {
  const lean = LEAN[item.sentiment];
  // Google News repeats the publisher at the end of the headline
  const title = item.title.endsWith(` - ${item.source}`) ? item.title.slice(0, -item.source.length - 3) : item.title;
  return (
    <article className="relative px-4 py-3 border-b border-edge last:border-b-0 hover:bg-panel2/60 transition-colors">
      <h3 className="text-head font-medium leading-snug text-txt">
        {/* the whole row opens the story; the ticker chips below sit above this link */}
        <a href={item.url} target="_blank" rel="noreferrer"
           className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-cyan">
          {title}
        </a>
      </h3>
      {item.summary && <p className="mt-1 text-note leading-snug text-dim">{item.summary}</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-note text-faint">
        {item.symbols.map((s) => {
          const mv = item.moves?.[s];
          return (
            <button key={s} onClick={() => openTicker({ symbol: s })} aria-label={`Open ${s}`}
                    className="news-ticker !relative z-10 inline-flex items-center gap-1 rounded-md bg-panel2 px-2 font-semibold text-txt tabular-nums hover:bg-edge">
              {s}
              {mv != null && <span className={mv >= 0 ? "text-up" : "text-down"}>{mv >= 0 ? "+" : "−"}{Math.abs(mv).toFixed(1)}%</span>}
            </button>
          );
        })}
        {lean && <span className={`inline-flex items-center gap-1 font-semibold ${lean.cls}`}><lean.icon size={13} aria-hidden />{lean.label}</span>}
        <span>{item.source}</span>
        <span aria-hidden>·</span>
        <span>{ago(item.published)}</span>
      </div>
    </article>
  );
}

export default function NewsFeed({
  news,
  onRefresh,
  loading,
}: {
  news: NewsResponse | null;
  onRefresh: () => void;
  loading: boolean;
}) {
  const [tab, setTab] = useState<"mine" | "watchlist" | "macro">("mine");
  const [mine, setMine] = useState(mineCache);
  const [mineLoading, setMineLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (tab !== "mine" || (mineCache && !reload)) return;
    setMineLoading(true);
    api.get<{ items: MineItem[]; symbols: string[] }>("/api/news/holdings")
      .then((r) => { mineCache = r; setMine(r); }).catch(() => {}).finally(() => setMineLoading(false));
  }, [tab, reload]);
  const items: MineItem[] = tab === "mine" ? mine?.items ?? [] : tab === "watchlist" ? news?.watchlist ?? [] : news?.macro ?? [];
  const busy = tab === "mine" ? mineLoading : loading;

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><Newspaper size={14} />News for you</span>
        <div className="flex items-center gap-2">
          <RefreshButton what="headlines" busy={busy} onClick={() => (tab === "mine" ? setReload((n) => n + 1) : onRefresh())} />
        </div>
      </div>
      <div className="px-4 py-3 border-b border-edge">
        <Seg label="Which news" value={tab} onChange={(t) => { setTab(t); setAll(false); }}
             options={[["mine", "My holdings"], ["watchlist", "Watchlist"], ["macro", "Markets"]]} />
      </div>
      <div>
        {items.length === 0 && (
          busy ? <SkeletonRows rows={5} /> : <Empty>No headlines right now.</Empty>
        )}
        {items.slice(0, all ? undefined : FIRST).map((item) => (
          <NewsRow key={item.id} item={item} />
        ))}
        {items.length > FIRST && <MoreButton open={all} more={`Show all ${items.length}`} onClick={() => setAll(!all)} />}
      </div>
    </section>
  );
}
