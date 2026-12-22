"use client";

import { useEffect, useState } from "react";
import { Bitcoin, RefreshCw } from "lucide-react";
import type { CryptoCoin } from "@/lib/types";
import { api, fmtPct, fmtPrice } from "@/lib/api";
import ScoreMeter, { bandColor } from "./ScoreMeter";
import Sparkline from "./Sparkline";
import { openTicker } from "@/lib/bus";
import StarButton from "./StarButton";
import { SkeletonRows } from "./Skeleton";

function pct(n: number | null | undefined) {
  if (n == null) return <span className="text-faint">—</span>;
  return (
    <span className={n >= 0 ? "text-up" : "text-down"}>
      {fmtPct(n)}
    </span>
  );
}

function mcap(n: number | null) {
  if (n == null) return "—";
  if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
  return `$${n}`;
}

export default function CryptoScreener() {
  const [coins, setCoins] = useState<CryptoCoin[]>([]);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    api
      .get<{ coins: CryptoCoin[] }>("/api/markets/crypto")
      .then((r) => setCoins(r.coins))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">
          <Bitcoin size={14} /> Coins
          <span className="panel-sub hidden sm:inline text-caption text-faint font-medium ml-1">higher score = cheaper than its own past year</span>
        </span>
        <button className="btn !min-h-10 !min-w-10 !px-2" onClick={load} disabled={loading} title="Refresh" aria-label="Refresh coins">
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      {/* Phones: one roomy row per coin. A six-column table doesn't fit a phone. */}
      <ul className="sm:hidden divide-y divide-edge">
        {coins.length === 0 && (loading ? <SkeletonRows rows={5} className="h-14" />
          : <li className="p-4 text-body text-dim">Couldn&apos;t load coin prices. Try again in a minute.</li>)}
        {coins.map((c) => (
          <li key={c.id} className="flex items-center">
            <button onClick={() => openTicker({ symbol: c.symbol.toUpperCase(), kind: "crypto", cgId: c.id })}
                    className="flex-1 min-w-0 min-h-[64px] flex items-center gap-3 px-4 py-2 text-left active:bg-panel2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
              {c.score && (
                <span className="shrink-0 w-10 h-10 rounded-xl flex items-center justify-center text-head font-semibold tabular-nums"
                      style={{ color: bandColor(c.score.score), background: `color-mix(in srgb, ${bandColor(c.score.score)} 10%, transparent)` }}>
                  {Math.round(c.score.score)}
                </span>
              )}
              <span className="flex-1 min-w-0">
                <span className="block text-head font-semibold text-txt truncate">{c.name}</span>
                <span className="block text-note text-dim truncate">{c.score?.label?.replace("Extremely", "Very") ?? c.symbol}</span>
              </span>
              <Sparkline data={c.sparkline} width={56} height={28} />
              <span className="shrink-0 w-[76px] text-right tabular-nums">
                <span className="block text-head font-semibold text-txt">${fmtPrice(c.price)}</span>
                <span className="block text-note">{pct(c.change_24h)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="hidden sm:block overflow-x-auto">
        <table className="w-full text-note">
          <thead>
            <tr className="text-caption text-faint">
              <th className="text-left font-semibold px-3 py-2">Coin</th>
              <th className="text-right font-semibold px-2">Price</th>
              <th className="text-right font-semibold px-2 hidden sm:table-cell">24h</th>
              <th className="text-right font-semibold px-2 hidden md:table-cell">7d</th>
              <th className="text-right font-semibold px-2 hidden lg:table-cell">1y</th>
              <th className="text-center font-semibold px-2 hidden sm:table-cell">7d trend</th>
              <th className="text-left font-semibold px-3 w-[190px]">1-year score</th>
              <th><span className="sr-only">Star</span></th>
            </tr>
          </thead>
          <tbody>
            {coins.length === 0 && (
              <tr>
                <td colSpan={8}>
                  {loading ? <SkeletonRows rows={5} className="h-14" />
                    : <p className="px-3 py-6 text-center text-body text-dim">Couldn&apos;t load coin prices. Try again in a minute.</p>}
                </td>
              </tr>
            )}
            {coins.map((c) => (
              <tr
                key={c.id}
                onClick={() => openTicker({ symbol: c.symbol.toUpperCase(), kind: "crypto", cgId: c.id })}
                onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openTicker({ symbol: c.symbol.toUpperCase(), kind: "crypto", cgId: c.id }); } }}
                tabIndex={0}
                className="border-t border-edge hover:bg-panel2 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-cyan"
                title="View score history"
              >
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    {c.image && <img src={c.image} alt="" className="w-5 h-5 rounded-full" />}
                    <div className="leading-tight">
                      <div className="font-bold text-txt flex items-center gap-1">{c.symbol}
                      </div>
                      <div className="text-note text-dim">{mcap(c.market_cap)}</div>
                    </div>
                  </div>
                </td>
                <td className="px-2 text-right tabular-nums text-txt">${fmtPrice(c.price ?? undefined)}</td>
                <td className="px-2 text-right tabular-nums hidden sm:table-cell">{pct(c.change_24h)}</td>
                <td className="px-2 text-right tabular-nums hidden md:table-cell">{pct(c.change_7d)}</td>
                <td className="px-2 text-right tabular-nums hidden lg:table-cell">{pct(c.change_1y)}</td>
                <td className="px-2 hidden sm:table-cell">
                  <div className="flex justify-center">
                    <Sparkline data={c.sparkline} />
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <ScoreMeter score={c.score} compact />
                </td>
                <td className="pr-3 w-9"><StarButton symbol={c.symbol.toUpperCase()} kind="crypto" size={15} className="p-1.5" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-3 py-2 text-note text-dim border-t border-edge">
        The number is a 1-year score: higher means cheaper than usual, lower means stretched. For the 4-year cycle, look a coin up in Check.
        Not financial advice.
      </p>
    </section>
  );
}
