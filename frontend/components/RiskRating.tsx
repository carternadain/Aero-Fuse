"use client";

import InfoTip from "./InfoTip";
import { useEffect, useState } from "react";
import { haptic } from "@/lib/bus";
import { AlertTriangle, CheckCircle2, Gauge, Info } from "lucide-react";
import { api } from "@/lib/api";
import { fmtUsd } from "./NetWorth";
import { Disclosure } from "./ui";

export interface RiskReport {
  score: number | null;
  label: string;
  speculative_pct?: number;
  crypto_pct?: number;
  top_position?: { name: string; pct: number };
  debt_ratio?: number;
  months_cash?: number | null;
  buckets: { key: string; label: string; value: number; pct: number; speculative: boolean; tier: 1 | 2 | 3; items: { name: string; value: number }[] }[];
  findings: { level: "high" | "medium" | "good"; text: string }[];
}

// Categorical, deliberately not green/red — allocation isn't good/bad, just different.
export const BUCKET_COLORS: Record<string, string> = {
  cash: "var(--color-cat-10)",
  retirement: "var(--color-cat-11)",
  broad: "var(--color-cat-12)",
  stocks: "var(--color-cat-5)",
  crypto_major: "var(--color-amber)",
  crypto_alt: "var(--color-cat-14)",
  options: "var(--color-cat-4)",
  leveraged: "var(--color-cat-13)",
  other: "var(--color-cat-9)",
};

export function riskColor(score: number): string {
  if (score >= 75) return "var(--color-down)";
  if (score >= 55) return "var(--color-warn)";
  if (score >= 35) return "var(--color-amber)";
  return "var(--color-cyan)";
}

const LEVEL_ICON = {
  high: <AlertTriangle size={13} className="text-down shrink-0 mt-0.5" />,
  medium: <Info size={13} className="text-amber shrink-0 mt-0.5" />,
  good: <CheckCircle2 size={13} className="text-cyan shrink-0 mt-0.5" />,
};

// Where each rating starts on the dial. Keep in step with backend/risk.py.
const BANDS = [
  { from: 0, to: 18, name: "Conservative" }, { from: 18, to: 35, name: "Moderate" }, { from: 35, to: 55, name: "Aggressive" },
  { from: 55, to: 75, name: "High" }, { from: 75, to: 100, name: "Very high" },
];
const CX = 130, CY = 122, RAD = 104;
const at = (v: number, r = RAD) => { const a = Math.PI * (1 - v / 100); return [CX + r * Math.cos(a), CY - r * Math.sin(a)] as const; };
const arc = (a: number, b: number) => {
  const [x1, y1] = at(a), [x2, y2] = at(b);
  return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${RAD} ${RAD} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
};

/** The score on a half dial. Only the band you're in is lit, so the word and the picture say the same thing. */
function Dial({ score, label }: { score: number; label: string }) {
  const color = riskColor(score);
  const s = Math.min(100, Math.max(0, score));
  const [x1, y1] = at(s, RAD - 17), [x2, y2] = at(s, RAD + 13);
  return (
    <div className="w-full max-w-[280px] mx-auto self-center" role="img" aria-label={`Risk score ${score} out of 100: ${label}`}>
      <div className="relative">
        <svg viewBox="0 0 260 132" className="block w-full" aria-hidden>
          {BANDS.map((b) => {
            const on = s >= b.from && (s < b.to || b.to === 100);
            return <path key={b.name} d={arc(b.from + 0.7, b.to - 0.7)} fill="none" stroke={on ? color : "var(--color-edge)"} strokeWidth={on ? 16 : 12} />;
          })}
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-panel)" strokeWidth={8} />
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-txt)" strokeWidth={3.5} />
        </svg>
        <div className="absolute inset-x-0 bottom-0 text-center" aria-hidden>
          <div className="font-display text-[52px] leading-none text-txt tabular-nums">{score}</div>
        </div>
      </div>
      <div className="flex justify-between text-caption text-dim mt-1" aria-hidden><span>Steady</span><span>Very risky</span></div>
      <div className="text-center text-title font-bold mt-1" style={{ color }} aria-hidden>{label}</div>
    </div>
  );
}

type Bucket = RiskReport["buckets"][number];
const TIERS = [
  { t: 3, name: "Can lose most of its value", color: "var(--color-warn)" },
  { t: 2, name: "Moves with the market", color: "var(--color-amber)" },
  { t: 1, name: "Steady", color: "var(--color-cyan)" },
] as const;

/**
 * Your money stacked by how hard it can swing: steady at the bottom, wild on top. Every slab is centred and as
 * wide as its share, so the outline is the reading: wide at the base is stable, wide at the top is top-heavy.
 * Tap a slab to see what is in it.
 */
function Tower({ buckets }: { buckets: Bucket[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const max = Math.max(...buckets.map((b) => b.pct), 1);
  return (
    <div className="min-w-0">
      <h3 className="text-body font-semibold text-txt">How your money is stacked</h3>
      <p className="text-note text-dim mt-0.5">Wide at the bottom is steady. Wide at the top can fall over. Tap a layer to see inside.</p>
      <div className="mt-3 space-y-3">
        {TIERS.map(({ t, name, color }) => {
          // the wildest side of each tier is narrow on top, the biggest slab sits lowest
          const rows = buckets.filter((b) => b.tier === t).sort((a, b) => a.pct - b.pct);
          if (!rows.length) return null;
          const share = rows.reduce((n, b) => n + b.pct, 0);
          return (
            <div key={t}>
              <div className="flex items-baseline justify-between gap-3 text-note">
                <span className="text-dim">{name}</span>
                <span className="font-bold tabular-nums text-txt">{share.toFixed(0)}%</span>
              </div>
              <ul className="mt-1 space-y-0.5">
                {rows.map((b) => {
                  const on = open === b.key;
                  return (
                    <li key={b.key}>
                      <button type="button" aria-expanded={on} onClick={() => { haptic(); setOpen(on ? null : b.key); }}
                              className="group w-full min-h-10 flex items-center gap-2 rounded-lg text-note hover:bg-panel2/60 focus-visible:outline-2 focus-visible:outline-cyan">
                        <span className="w-[38%] sm:w-[30%] text-left text-txt font-medium leading-tight pl-1">{b.label}</span>
                        <span className="flex-1 flex justify-center" aria-hidden>
                          <span className="h-7 rounded-[4px]" style={{ width: `max(4px, ${(b.pct / max) * 100}%)`, background: color }} />
                        </span>
                        <span className="w-10 text-right font-semibold tabular-nums text-txt">{b.pct > 0 && b.pct < 1 ? "<1" : b.pct.toFixed(0)}%</span>
                        <Disclosure open={on} />
                      </button>
                      {on && (
                        <ul className="mb-2 ml-1 mr-6 rounded-lg bg-panel2/50 px-3 py-2 space-y-1 text-note">
                          {b.items.map((i) => (
                            <li key={i.name} className="flex justify-between gap-3">
                              <span className="text-dim truncate">{i.name}</span><span className="tabular-nums text-txt">{fmtUsd(i.value)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function RiskRating() {
  const [r, setR] = useState<RiskReport | null>(null);

  useEffect(() => {
    const load = () => api.get<RiskReport>("/api/networth/risk").then(setR).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60000);
    return () => clearInterval(t);
  }, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title"><Gauge size={14} />Risk rating</span>
        <span className="flex items-center gap-1 text-caption text-faint">How much could swing hard
          <InfoTip topic="the risk rating"><p>Rules of thumb computed from your own numbers, not financial advice.</p></InfoTip>
        </span>
      </div>

      {!r || r.score == null ? (
        <p className="p-4 text-note text-dim">Add accounts or holdings to get a rating.</p>
      ) : (
        <div className="p-4 grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] gap-x-8 gap-y-6">
          <Dial score={r.score} label={r.label} />
          <Tower buckets={r.buckets} />
          {/* Findings */}
          <ul className="space-y-2 lg:col-span-2 border-t border-edge pt-4">
            {r.findings.map((f, i) => (
              <li key={i} className="flex gap-2 text-note text-dim leading-snug">
                {LEVEL_ICON[f.level]}
                <span>{f.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
