"use client";

import InfoTip from "./InfoTip";
import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Gauge, Info } from "lucide-react";
import { api } from "@/lib/api";
import { fmtUsd } from "./NetWorth";

export interface RiskReport {
  score: number | null;
  label: string;
  speculative_pct?: number;
  crypto_pct?: number;
  top_position?: { name: string; pct: number };
  debt_ratio?: number;
  months_cash?: number | null;
  buckets: { key: string; label: string; value: number; pct: number; speculative: boolean }[];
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
        <div className="p-4 space-y-4">
          {/* Score */}
          <div className="flex items-end gap-4">
            <div>
              <div className="font-display text-[44px] leading-none" style={{ color: riskColor(r.score) }}>
                {r.label}
              </div>
              <div className="text-caption text-faint mt-1">
                Risk score <span className="tabular-nums text-dim font-bold">{r.score}</span>/100
              </div>
            </div>
          </div>
          <div className="relative h-2 rounded-[2px]"
               style={{ background: "linear-gradient(90deg, var(--color-cyan), var(--color-amber), var(--color-warn), var(--color-down))" }}>
            {/* a needle, not a knob: this is a reading, nothing to drag */}
            <div className="absolute -inset-y-1 w-[3px] -ml-[1.5px] bg-txt ring-2 ring-panel" style={{ left: `${Math.min(99, Math.max(1, r.score))}%` }} />
          </div>
          <div className="flex justify-between text-note text-dim -mt-2">
            <span>Steady</span><span>Very risky</span>
          </div>

          {/* Allocation */}
          <div>
            <div className="text-body font-semibold text-txt mb-2">Where your money is</div>
            <div className="flex h-3 rounded-md overflow-hidden">
              {r.buckets.map((b) => (
                <div key={b.key} title={`${b.label}: ${b.pct}%`}
                     style={{
                       width: `${b.pct}%`,
                       background: b.speculative
                         ? `repeating-linear-gradient(135deg, ${BUCKET_COLORS[b.key]} 0 4px, color-mix(in srgb, ${BUCKET_COLORS[b.key]} 55%, transparent) 4px 7px)`
                         : BUCKET_COLORS[b.key],
                     }} />
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2 mt-3">
              {r.buckets.map((b) => (
                <div key={b.key} className="flex items-center gap-2 text-note">
                  <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: BUCKET_COLORS[b.key] }} />
                  <span className="text-dim truncate">{b.label}{b.speculative && <span className="text-faint"> *</span>}</span>
                  <span className="ml-auto tabular-nums text-txt">{b.pct.toFixed(0)}%</span>
                  <span className="tabular-nums text-dim w-16 text-right">{fmtUsd(b.value)}</span>
                </div>
              ))}
            </div>
            <p className="text-note text-dim mt-1.5">* Striped means speculative: {r.speculative_pct?.toFixed(0)}% of your assets.</p>
          </div>

          {/* Findings */}
          <ul className="space-y-1.5">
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
