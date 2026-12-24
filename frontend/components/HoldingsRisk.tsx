"use client";

import Skeleton from "./Skeleton";
import { useCallback, useEffect, useState } from "react";
import { Layers } from "lucide-react";
import type { Zone, ZoneHolding, ZoneHorizon, ZonesResponse } from "@/lib/types";
import { api, fmtPct } from "@/lib/api";
import { haptic, navigate } from "@/lib/bus";
import { isHidden } from "@/lib/privacy";
import { fmtUsd } from "./NetWorth";
import { HORIZONS, HORIZON_KEY, RISK_BUY, RISK_SELL, SEL_KEY, ZONE_COLOR, ZONE_NAME, fmtRisk, isHorizon, zoneOf, type ZoneHoldingX } from "./CheckTicker";
import { Empty, Seg } from "./ui";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The gauge column, shared by the rows and the zone names above them. Phones read the number and zone instead.
const GAUGE_COL = "hidden md:block w-[36%] shrink-0 mr-6";
const ZONES: { z: Zone; width: number; label: string }[] = [
  { z: "buy", width: RISK_BUY, label: "Buy" },
  { z: "hold", width: RISK_SELL - RISK_BUY, label: "Hold" },
  { z: "sell", width: 100 - RISK_SELL, label: "Sell" },
];

/** Where a risk score falls: its zone is filled in and a needle marks the spot. No round knob, so it doesn't look draggable. */
function Gauge({ risk }: { risk: number }) {
  const on = zoneOf(risk);
  return (
    <span className="relative flex h-2">
      {ZONES.map(({ z, width }) => (
        <span key={z} className="px-px" style={{ width: `${width}%` }}>
          <span className="block h-full rounded-[2px]" style={{ background: z === on ? ZONE_COLOR[z] : "var(--color-edge)" }} />
        </span>
      ))}
      <span className="absolute -inset-y-1 w-[3px] -ml-[1.5px] bg-txt ring-2 ring-panel" style={{ left: `${Math.min(99, Math.max(1, risk))}%` }} />
    </span>
  );
}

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
          <span className="block text-note text-dim tabular-nums leading-snug">
            {h.weight_pct.toFixed(1)}% of holdings{!isHidden() && <> · <span className="whitespace-nowrap">{fmtUsd(h.value)}</span></>}
          </span>
        )}
      </span>
      <span className={GAUGE_COL} aria-hidden>{risk != null && <Gauge risk={risk} />}</span>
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
          <div className="hidden md:flex items-center gap-3 px-4 pt-2 text-caption text-dim" aria-hidden>
            <span className="flex-1" />
            <span className={GAUGE_COL}>
              <span className="flex text-center">{ZONES.map(({ z, width, label }) => <span key={z} style={{ width: `${width}%` }}>{label}</span>)}</span>
            </span>
            <span className="min-w-[72px]" />
          </div>
          <div className="divide-y divide-edge">
            {rows.map(({ h, r }) => <Row key={`${h.kind}-${h.symbol}`} h={h} risk={r} horizon={horizon} onPick={pick} />)}
          </div>
          <p className="px-4 py-3 text-note text-dim border-t border-edge">Risk runs from 0, cheap, to 100, stretched. Pick a holding for the full check.</p>
        </>
      ))}
    </section>
  );
}
