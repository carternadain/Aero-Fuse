"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

export interface RingItem { key: string; v: number; color: string }

const SIZE = 200, W = 13, R = (SIZE - W) / 2 - 4, C = 2 * Math.PI * R;
const GAP = 5;   // empty space between two rounded ends
const DOT = 1;   // the smallest slice still shows as a round dot

/**
 * A slim ring of rounded segments with room for a number in the middle. Segments are keyed by
 * position, so when the data changes each one slides and resizes to its new place.
 * Slices too small to see are drawn as dots; the exact shares belong in the list beside the ring.
 */
export default function Ring({ items, active, onHover, onPick, children }: {
  items: RingItem[]; active: string | null; onHover?: (key: string | null) => void; onPick?: (key: string) => void; children: ReactNode;
}) {
  const [drawn, setDrawn] = useState(false);
  useEffect(() => { const t = requestAnimationFrame(() => requestAnimationFrame(() => setDrawn(true))); return () => cancelAnimationFrame(t); }, []);

  const total = items.reduce((t, i) => t + i.v, 0) || 1;
  // Every segment gets its two round ends, a gap and a dot's length first; the rest is split by value.
  const fixed = W + GAP + DOT;
  const free = C - fixed * items.length;
  let at = 0;
  const arcs = items.map((it) => {
    const len = DOT + (it.v / total) * free, start = at + W / 2 + GAP / 2;
    at += len + W + GAP;
    return { ...it, len, deg: (start / C) * 360 - 90 };
  });

  return (
    <div className="orbit" style={{ "--glow": (items.find((i) => i.key === active) ?? items[0])?.color } as CSSProperties} data-focus={active != null || undefined}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden className="block w-full h-full overflow-visible">
        <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" stroke="var(--color-panel2)" strokeOpacity={0.55} strokeWidth={W} />
        {arcs.map((a, i) => (
          <circle key={i} className="orbit-seg" data-on={active === a.key || undefined} cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none"
                  strokeWidth={W} strokeLinecap="round" strokeDasharray={`${drawn ? a.len : 0.01} ${C}`}
                  style={{ stroke: a.color, transform: `rotate(${drawn ? a.deg : -90}deg)`, transitionDelay: drawn ? undefined : `${i * 30}ms` }}
                  onMouseEnter={() => onHover?.(a.key)} onMouseLeave={() => onHover?.(null)} onClick={() => onPick?.(a.key)} />
        ))}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-9">{children}</div>
    </div>
  );
}
