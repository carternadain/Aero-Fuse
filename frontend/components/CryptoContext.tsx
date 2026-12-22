"use client";

import { useEffect, useState } from "react";
import type { CryptoContext as Ctx } from "@/lib/types";
import { api, fmtPct } from "@/lib/api";
import StatTile, { StatRow } from "./StatTile";

function fngColor(v: number): string {
  if (v >= 75) return "var(--color-up)";      // extreme greed
  if (v >= 55) return "var(--color-cyan)";
  if (v >= 45) return "var(--color-amber)";
  if (v >= 25) return "var(--color-warn)";
  return "var(--color-down)";                  // extreme fear
}

function mcap(n: number | null): string {
  if (n == null) return "—";
  if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(0)}B`;
  return `$${n}`;
}

export default function CryptoContext() {
  const [c, setC] = useState<Ctx | null>(null);

  useEffect(() => {
    api.get<Ctx>("/api/context/crypto").then(setC).catch(() => {});
  }, []);

  if (!c) return null;

  return (
    <div className="panel overflow-hidden">
      <StatRow className="sm:grid-cols-5 !border-b-0">
        <StatTile label="Fear and greed"
                  value={c.fng_value != null ? <span style={{ color: fngColor(c.fng_value) }}>{c.fng_value} <span className="text-body font-medium">{c.fng_label}</span></span> : "—"} />
        <StatTile label="Bitcoin share" value={c.btc_dominance != null ? `${c.btc_dominance}%` : "—"} />
        <StatTile label="Who leads" value={c.alt_read ?? "—"} />
        <StatTile label="All crypto" value={mcap(c.total_mcap)} />
        <StatTile label="Today" value={c.mcap_change_24h != null ? fmtPct(c.mcap_change_24h) : "—"} tone={(c.mcap_change_24h ?? 0) >= 0 ? "up" : "down"} />
      </StatRow>
    </div>
  );
}
