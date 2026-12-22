"use client";

import { useEffect, useState } from "react";
import {
  Area,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import Skeleton from "./Skeleton";
import type { HistoryResponse } from "@/lib/types";
import { api, fmtPrice } from "@/lib/api";
import { Empty, Sheet } from "./ui";

export default function ScoreHistoryChart({
  kind,
  id,
  symbol,
  onClose,
}: {
  kind: "crypto" | "stock";
  id: string;
  symbol: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    api
      .get<HistoryResponse>(`/api/markets/history/${kind}/${id}`)
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [kind, id]);

  const points = (data?.points ?? []).filter((p) => p.score != null);
  const latest = points[points.length - 1];

  return (
    <Sheet title={`${symbol}, past scores`} onClose={onClose} wide>
      <div className="sheet-body">
        <p className="text-body text-dim leading-snug">High scores are historically cheap, low scores are stretched. The plain line is the price.</p>

        {loading && <Skeleton className="h-[300px]" />}
        {!loading && points.length < 2 && (
          <Empty>Not enough price history for {symbol} yet.</Empty>
        )}

        {!loading && points.length >= 2 && (
          <>
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={points} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
                  {/* Score zones */}
                  <ReferenceArea yAxisId="score" y1={75} y2={100} fill="var(--color-up)" fillOpacity={0.07} />
                  <ReferenceArea yAxisId="score" y1={0} y2={25} fill="var(--color-down)" fillOpacity={0.07} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 12, fill: "var(--color-faint)" }}
                    minTickGap={48}
                    tickFormatter={(d: string) => d.slice(2, 7)}
                  />
                  <YAxis
                    yAxisId="score"
                    domain={[0, 100]}
                    tick={{ fontSize: 12, fill: "var(--color-faint)" }}
                    width={28}
                  />
                  <YAxis yAxisId="price" orientation="right" hide domain={["dataMin", "dataMax"]} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--color-panel2)",
                      border: "1px solid var(--color-edge2)",
                      borderRadius: 10,
                      fontSize: 12,
                    }}
                    labelStyle={{ color: "var(--color-dim)" }}
                    formatter={(val, name) => {
                      const n = Number(val);
                      return name === "price"
                        ? [`$${fmtPrice(n)}`, "price"]
                        : [String(Math.round(n)), "score"];
                    }}
                  />
                  <Area
                    yAxisId="score"
                    type="monotone"
                    dataKey="score"
                    stroke="var(--color-cyan)"
                    strokeWidth={1.5}
                    fill="var(--color-cyan)"
                    fillOpacity={0.12}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="price"
                    type="monotone"
                    dataKey="price"
                    stroke="var(--color-txt)"
                    strokeWidth={1.25}
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            {latest && (
              <div className="flex items-center justify-center gap-6 text-note text-dim tabular-nums">
                <span>Now: <span className="text-txt font-bold">${fmtPrice(latest.price)}</span></span>
                <span>Score: <span className="text-cyan font-bold">{latest.score}</span></span>
              </div>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
