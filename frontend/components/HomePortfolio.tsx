"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Pencil, Bitcoin, Briefcase, Landmark, PiggyBank, Wallet, type LucideIcon } from "lucide-react";
import { api, fmtPrice, fmtPct } from "@/lib/api";
import { fmtCents, fmtQty, isHidden } from "@/lib/privacy";
import Sparkline from "./Sparkline";
import Skeleton from "./Skeleton";
import { openHoldings } from "@/lib/bus";
import AssetDetail, { type LiveHolding } from "./AssetDetail";

import { accountAnchor, sectionForAccount, sectionForLabel, useLive, type Account, type Section } from "@/lib/live";
import { recall, remember } from "@/lib/remember";
import { Disclosure, MoreButton } from "./ui";

const FIRST = 5; // a long list shows its biggest holdings; the rest is one tap away

const SECTION_META: Record<Section, { title: string; icon: LucideIcon; order: number }> = {
  investing: { title: "Investing", icon: Briefcase, order: 0 },
  retirement: { title: "Retirement", icon: PiggyBank, order: 1 },
  crypto: { title: "Crypto", icon: Bitcoin, order: 2 },
  cash: { title: "Cash", icon: Wallet, order: 3 },
  debt: { title: "Owed", icon: Landmark, order: 4 },
};


interface Card {
  key: string;
  name: string;
  section: Section;
  live: LiveHolding[];
  manual: Account | null;
  total: number;
  unpriced: number; // live holdings with no price right now (feed down or rate-limited)
  todayUsd: number | null;
}

export default function HomePortfolio({ only = null, onClearFilter }: { only?: Section | null; onClearFilter?: () => void }) {
  const { holdings, accounts, loaded } = useLive();
  // last price we showed per holding, so a changed price can flash up/down
  const lastPx = useRef<Record<number, number>>({});
  const [ticks, setTicks] = useState<Record<number, "up" | "down">>({});
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [full, setFull] = useState<Record<string, boolean>>({});
  const [detail, setDetail] = useState<LiveHolding | null>(null);

  useEffect(() => {
    const loadSparks = () => api.get<Record<string, number[]>>("/api/portfolio/sparks").then((s) => { setSparks(s); remember("sparks", s); }).catch(() => {});
    const old = recall<Record<string, number[]>>("sparks");
    if (old) setSparks(old);
    loadSparks();
    const b = setInterval(loadSparks, 300_000);
    // an account card was tapped: make sure that account is expanded when we scroll to it
    const openAcct = (e: Event) => setOpen((o) => ({ ...o, [`l:${(e as CustomEvent<string>).detail}`]: true }));
    window.addEventListener("app:open-account", openAcct);
    return () => { clearInterval(b); window.removeEventListener("app:open-account", openAcct); };
  }, []);

  // flash a row's value when its price changes between refreshes
  useEffect(() => {
    const t: Record<number, "up" | "down"> = {};
    for (const h of holdings) {
      const prev = lastPx.current[h.id];
      if (prev != null && h.price != null && h.price !== prev) t[h.id] = h.price > prev ? "up" : "down";
      if (h.price != null) lastPx.current[h.id] = h.price;
    }
    setTicks(t);
  }, [holdings]);

  const { cards, liveTotal } = useMemo(() => {
    const byLabel = new Map<string, LiveHolding[]>();
    for (const h of holdings) {
      const k = h.label || "Other holdings";
      byLabel.set(k, [...(byLabel.get(k) ?? []), h]);
    }
    const cards: Card[] = [];
    for (const [name, rows] of byLabel) {
      rows.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
      const total = rows.reduce((t, h) => t + (h.value ?? 0), 0);
      const today = rows.reduce((t, h) => (h.value != null && h.change_1d != null ? t + h.value - h.value / (1 + h.change_1d / 100) : t), 0);
      cards.push({ key: `l:${name}`, name, section: sectionForLabel(name), live: rows, manual: null, total, todayUsd: today,
                   unpriced: rows.filter((h) => h.value == null).length });
    }
    for (const a of accounts) {
      cards.push({ key: `a:${a.id}`, name: a.name, section: sectionForAccount(a), live: [], manual: a,
                   total: a.kind === "liability" ? -a.balance : a.balance, todayUsd: null, unpriced: 0 });
    }
    cards.sort((x, y) => SECTION_META[x.section].order - SECTION_META[y.section].order || Math.abs(y.total) - Math.abs(x.total));
    const liveTotal = holdings.reduce((t, h) => t + (h.value ?? 0), 0);
    return { cards, liveTotal };
  }, [holdings, accounts]);

  const grandTotal = cards.reduce((t, c) => t + Math.max(0, c.total), 0);
  const sections = (Object.keys(SECTION_META) as Section[]).filter((s) => cards.some((c) => c.section === s) && (!only || s === only));

  if (!loaded) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-28" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="panel p-4 space-y-3">
            <div className="flex justify-between"><Skeleton className="h-4 w-36" /><Skeleton className="h-4 w-20" /></div>
            {[0, 1].map((j) => (
              <div key={j} className="flex items-center gap-3">
                <Skeleton className="h-8 w-24" /><Skeleton className="h-6 flex-1" /><Skeleton className="h-8 w-20" />
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  }

  if (!holdings.length && !accounts.length) {
    return <p className="text-note text-dim">Add holdings and accounts on the Wealth tab and they&apos;ll show up here.</p>;
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <span className="text-note font-semibold text-dim">
          Your accounts
          {only && <button className="ml-1 min-h-10 px-1 text-up rounded focus-visible:outline-2 focus-visible:outline-up" onClick={onClearFilter}>· {SECTION_META[only].title} only · show all</button>}
        </span>
        <span className="flex items-center gap-2">
          {holdings.length > 0 && (
            <button onClick={() => openHoldings()} className="btn">
              <Pencil size={12} aria-hidden />Update
            </button>
          )}
        </span>
      </div>

      {sections.map((s) => {
        const Icon = SECTION_META[s].icon;
        const sc = cards.filter((c) => c.section === s);
        const sTotal = sc.reduce((t, c) => t + c.total, 0);
        const sBlind = sc.some((c) => c.unpriced > 0); // a total that leaves holdings out isn't the total
        return (
          <div key={s}>
            <div className="flex items-baseline gap-2 mb-2 px-1">
              <Icon size={15} className="text-amber self-center" />
              <h3 className="text-head font-extrabold text-txt">{SECTION_META[s].title}</h3>
              <span className="ml-auto text-body font-bold tabular-nums text-dim">{sBlind && sTotal === 0 ? "—" : fmtCents(sTotal)}{sBlind && sTotal !== 0 ? "+" : ""}</span>
            </div>
            <div className="panel divide-y divide-edge">
              {sc.map((c) => {
                const isOpen = open[c.key] ?? c.live.length > 0;
                return (
                  <div key={c.key} id={accountAnchor(c.name)} className="scroll-mt-28">
                    <button className="w-full flex items-center gap-3 px-4 py-3 text-left"
                            onClick={() => c.live.length && setOpen({ ...open, [c.key]: !isOpen })}>
                      <div className="min-w-0 flex-1">
                        <div className="text-head font-bold text-txt truncate">{c.name === "Other holdings" ? "Holdings" : c.name}</div>
                        <div className="text-note text-dim">
                          {c.unpriced > 0 ? (c.unpriced === c.live.length ? "Prices unavailable right now" : `${c.unpriced} of ${c.live.length} holdings have no price right now`)
                            : c.live.length ? `${c.live.length} holding${c.live.length === 1 ? "" : "s"} · live`
                            : `Entered by hand · updated ${new Date(c.manual!.updated_at).toLocaleDateString([], { month: "short", day: "numeric" })}`}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className={`text-head font-bold tabular-nums ${c.total < 0 ? "text-down" : "text-txt"}`}>
                          {c.unpriced > 0 && c.unpriced === c.live.length ? <span className="text-faint" aria-label="No value available">—</span> : fmtCents(c.total)}
                        </div>
                        {c.todayUsd != null && c.todayUsd !== 0 && (
                          <div className={`text-caption tabular-nums ${c.todayUsd >= 0 ? "text-up" : "text-down"}`}>
                            {c.todayUsd >= 0 ? "+" : "−"}{isHidden() ? "" : fmtCents(Math.abs(c.todayUsd))}
                            {c.total ? ` · ${Math.abs((c.todayUsd / (c.total - c.todayUsd)) * 100).toFixed(2)}%` : ""}
                          </div>
                        )}
                      </div>
                      {c.live.length > 0 && (
                        <Disclosure open={isOpen} />
                      )}
                    </button>

                    {isOpen && c.live.length > 0 && (
                      <div className="border-t border-edge">
                        {(full[c.key] ? c.live : c.live.slice(0, FIRST)).map((h) => {
                          const sp = sparks[String(h.id)];
                          const spark = sp && sp.length > 1; // options have no intraday history
                          const up = (h.change_1d ?? 0) >= 0;
                          // today's dollar move on this position, from its value and today's percent
                          const dayUsd = h.value != null && h.change_1d != null ? h.value - h.value / (1 + h.change_1d / 100) : null;
                          // all-time gain against what you paid; null when there's no cost basis
                          const gainPct = h.pnl != null && h.value != null && h.value - h.pnl > 0 ? (h.pnl / (h.value - h.pnl)) * 100 : null;
                          const unit = h.kind === "option" ? (h.qty === 1 ? "contract" : "contracts")
                            : h.kind === "stock" ? (h.qty === 1 ? "share" : "shares") : h.symbol;
                          return (
                            <button key={h.id} onClick={() => setDetail(h)}
                                    className="w-full flex items-center gap-3 px-4 min-h-[60px] py-2.5 border-t border-edge/50 first:border-t-0 hover:bg-panel2/60 text-left active:bg-panel2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                              <div className="min-w-0 flex-1">
                                <div className="text-head font-bold text-txt truncate">{h.display}</div>
                                <div className="text-note text-dim truncate tabular-nums">
                                  <span className={gainPct != null ? "hidden sm:inline" : undefined}>
                                    {h.note ? h.note : <>{fmtQty(h.qty, 4)} {unit}<span className="hidden sm:inline">{h.price != null && ` · $${fmtPrice(h.price)}`}</span></>}
                                  </span>
                                  {gainPct != null && (
                                    <span className={gainPct >= 0 ? "text-up" : "text-down"}>
                                      <span className="hidden sm:inline text-dim"> · </span>
                                      {!isHidden() && <span className="hidden sm:inline">{h.pnl! >= 0 ? "+" : "−"}{fmtCents(Math.abs(h.pnl!))} · </span>}
                                      {fmtPct(gainPct, 1)} total
                                    </span>
                                  )}
                                </div>
                              </div>
                              {spark && <div className="shrink-0 hidden min-[360px]:block" aria-hidden><Sparkline data={sp} width={72} height={28} /></div>}
                              <div key={`${h.id}:${h.price}`}
                                   className={`shrink-0 w-[112px] sm:w-[180px] -mr-1.5 px-1.5 py-0.5 rounded-md text-right ${ticks[h.id] === "up" ? "flash-up" : ticks[h.id] === "down" ? "flash-down" : ""}`}>
                                <div className="text-head font-bold tabular-nums text-txt">{h.value != null ? fmtCents(h.value) : <span className="text-faint" aria-label="No price right now">—</span>}</div>
                                <div className={`text-caption tabular-nums ${h.change_1d == null ? "text-faint" : up ? "text-up" : "text-down"}`}>
                                  {h.change_1d == null ? "—" : <><span className="hidden sm:inline">{!isHidden() && dayUsd != null && `${dayUsd >= 0 ? "+" : "−"}${fmtCents(Math.abs(dayUsd))} · `}</span>{fmtPct(h.change_1d, 2)} today</>}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                        {c.live.length > FIRST + 1 && (
                          <MoreButton open={!!full[c.key]} more={`Show all ${c.live.length} holdings`}
                                      onClick={() => setFull({ ...full, [c.key]: !full[c.key] })} />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {detail && (
        <AssetDetail holding={detail} all={holdings} portfolioTotal={grandTotal || liveTotal} onClose={() => setDetail(null)} />
      )}
    </div>
  );
}
