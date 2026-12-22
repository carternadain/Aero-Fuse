"use client";

import { useMemo } from "react";
import { smoothPath } from "@/lib/curve";

const PAD = 2;

export default function Sparkline({ data, width = 120, height = 34 }: {
  data: number[];
  width?: number;
  height?: number;
}) {
  const d = useMemo(() => {
    if (!data || data.length < 2) return "";
    const lo = Math.min(...data), hi = Math.max(...data);
    const y = (v: number) => (hi === lo ? height / 2 : PAD + ((hi - v) / (hi - lo)) * (height - PAD * 2));
    return smoothPath(data.map(y), width / (data.length - 1));
  }, [data, width, height]);
  if (!d) return <div style={{ width, height }} />;
  const up = data[data.length - 1] >= data[0];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full" aria-hidden>
      <path d={d} fill="none" stroke={up ? "var(--color-up)" : "var(--color-down)"} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}
