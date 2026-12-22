"use client";

import { sentence } from "@/lib/api";
import type { ScoreBlock } from "@/lib/types";

// Score band → color. High score = good long-term buy (green), low = overbought (red).
export function bandColor(score: number): string {
  if (score >= 75) return "var(--color-up)";
  if (score >= 60) return "var(--color-cyan)";
  if (score >= 40) return "var(--color-amber)";
  if (score >= 25) return "var(--color-warn)";
  return "var(--color-down)";
}

export default function ScoreMeter({
  score,
  compact = false,
}: {
  score: ScoreBlock | null;
  compact?: boolean;
}) {
  if (!score) {
    return <span className="text-caption text-faint">no data</span>;
  }
  const color = bandColor(score.score);
  return (
    <div className={compact ? "w-full" : "w-full space-y-1"}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-body font-semibold tabular-nums" style={{ color }}>
          {Math.round(score.score)}
        </span>
        <span className="text-note font-medium whitespace-nowrap" style={{ color }}>
          {score.label}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-edge overflow-hidden">
        <div
          className="h-full rounded-full transition-all"
          style={{ width: `${Math.max(2, score.score)}%`, background: color }}
        />
      </div>
      {!compact && (
        <div className="flex flex-wrap items-center gap-x-2.5 text-caption text-faint tabular-nums pt-0.5">
          {score.rsi != null && <span className="whitespace-nowrap">RSI {Math.round(score.rsi)}</span>}
          <span className="whitespace-nowrap">{sentence(score.trend)}</span>
        </div>
      )}
    </div>
  );
}
