"use client";

import Skeleton from "./Skeleton";
import { useCallback, useEffect, useState } from "react";
import { Layers } from "lucide-react";
import type { Zone, ZoneHolding, ZoneHorizon, ZonesResponse } from "@/lib/types";
import { api, fmtPct } from "@/lib/api";
import { haptic, navigate } from "@/lib/bus";
import { isHidden } from "@/lib/privacy";
import { fmtUsd } from "./NetWorth";
import { HORIZONS, HORIZON_KEY, SEL_KEY, ZONE_COLOR, ZONE_NAME, fmtRisk, isHorizon, zoneOf, type ZoneHoldingX } from "./CheckTicker";
import { Empty, Seg } from "./ui";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Row({ h, risk, horizon, onPick }: { h: ZoneHoldingX; risk: number | null; horizon: ZoneHorizon; onPick: (h: ZoneHolding) => void }) {
  const z = zoneOf(risk);
  const c = z ? ZONE_COLOR[z] : "var(--color-dim)";
  // Crypto long term gets its cycle read ("Room to run (62% below its high)"); elsewhere the zone says it.
  const read = h.kind === "crypto" && horizon === "long"
    ? h.read?.long ?? (risk == null && h.risk ? "needs about a year of history" : null) : null;
  return (
    <button
      onClick={() => onPick(h)}
      className="w-full min-h-[56px] flex items-center gap-3 px-4 py-2 text-left hover:bg-panel2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-cyan"
    >
      <span className="font-bold text-txt text-head w-14 shrink-0 truncate">{h.symbol}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-note font-semibold truncate" style={{ color: c }}>
          <span className="tabular-nums">Risk {risk != null ? fmtRisk(risk) : "—"}</span>{z && <> · {ZONE_NAME[z]}</>}
        </span>
        {read ? (
          <span className="block text-note text-dim leading-snug">{cap(read)}</span>
        ) : (
          <span className="block text-note text-dim tabular-nums truncate">
            {h.weight_pct.toFixed(1)}% of holdings{isHidden() ? "" : ` · ${fmtUsd(h.value)}`}
          </span>
        )}
      </span>
      <span className="hidden md:block w-[36%] shrink-0 mr-6" aria-hidden>
        {risk != null && (
          <span className="relative flex h-1.5 gap-0.5">
            <span className="w-[30%] rounded-l-full bg-up/35" /><span className="flex-1 bg-edge2" /><span className="w-[30%] rounded-r-full bg-down/35" />
            <span className="absolute top-1/2 size-3 -ml-1.5 -mt-1.5 rounded-full ring-2 ring-panel" style={{ left: `${risk}%`, background: c }} />
          </span>
        )}
      </span>
      <span className="shrink-0 min-w-[72px] text-right">
        {h.gain_pct != null && (
          <span className={`block tabular-nums text-body font-semibold ${h.gain_pct >= 0 ? "text-up" : "text-down"}`}>{fmtPct(h.gain_pct)}</span>
        )}
        {read && <span className="block text-note text-dim tabular-nums">{h.weight_pct.toFixed(1)}%<span className="sr-only"> of holdings</span></span>}
      </span>
    </button>
  );
}

export default function HoldingsRisk() {
  const [data, setData] = useState<ZonesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [horizon, setHorizon] = useState<ZoneHorizon>(() => {
    try { const h = localStorage.getItem(HORIZON_KEY); if (isHorizon(h)) return h; } catch { /* unavailable */ }
    return "long";
  });

  const load = useCallback(() => {
    setLoading(true);
    setFailed(false);
    api
      .get<ZonesResponse>("/api/zones")
      .then(setData)
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const chooseHorizon = (h: ZoneHorizon) => {
    haptic();
    setHorizon(h);
    try { localStorage.setItem(HORIZON_KEY, h); } catch { /* unavailable */ }
  };

  const pick = (h: ZoneHolding) => {
    haptic();
    try { localStorage.setItem(SEL_KEY, JSON.stringify({ kind: h.kind, symbol: h.symbol })); } catch { /* unavailable */ }
    navigate({ tab: "markets", sub: "check" });
  };

  const rows = (data?.holdings ?? [])
    .map((h) => ({ h, r: h.risk?.[horizon] ?? null }))
    .sort((a, b) => (a.r == null ? 1 : 0) - (b.r == null ? 1 : 0) || (b.r ?? 0) - (a.r ?? 0));
  const count = (z: Zone) => rows.filter((x) => zoneOf(x.r) === z).length;
  const summary: { z: Zone; n: number; text: string }[] = [
    { z: "sell", n: count("sell"), text: "to take profits" },
    { z: "hold", n: count("hold"), text: "hold" },
    { z: "buy", n: count("buy"), text: "to add more" },
  ];

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><Layers size={14} /> Your holdings</span>
        <Seg compact label="Time horizon" value={horizon} onChange={chooseHorizon} options={HORIZONS.map((h) => [h.key, h.label] as const)} />
      </div>

      {loading && !data && <div className="p-3 space-y-2"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>}
      {failed && !data && (
        <Empty retry={load}>Couldn&apos;t load your holdings.</Empty>
      )}

      {data && (data.holdings.length === 0 ? (
        <Empty action={{ label: "Add holdings", onClick: () => navigate({ tab: "wealth", anchor: "sec-wealth" }) }}>Add what you hold to see its risk here.</Empty>
      ) : (
        <>
          <p className="px-4 pt-3 pb-2 border-b border-edge text-body text-dim tabular-nums">
            {summary.filter((s) => s.n > 0).map((s, i) => (
              <span key={s.z}>{i > 0 && " · "}<span className="font-bold" style={{ color: ZONE_COLOR[s.z] }}>{s.n}</span> {s.text}</span>
            ))}
          </p>
          <div className="divide-y divide-edge">
            {rows.map(({ h, r }) => <Row key={`${h.kind}-${h.symbol}`} h={h} risk={r} horizon={horizon} onPick={pick} />)}
          </div>
          <p className="px-4 py-3 text-note text-dim border-t border-edge">Risk runs from 0, cheap, to 100, stretched. Pick a holding for the full check.</p>
        </>
      ))}
    </section>
  );
}
