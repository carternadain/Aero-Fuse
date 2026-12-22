"use client";

import { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import type { EconEvent } from "@/lib/types";
import { api } from "@/lib/api";
import { DateTile } from "./EarningsCalendar";
import { SkeletonRows } from "./Skeleton";

function countdown(d: string): string {
  const diff = Math.round((new Date(d + "T00:00:00").getTime() - Date.now()) / 86400000);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return `In ${diff} days`;
}

export default function EconCalendar() {
  const [events, setEvents] = useState<EconEvent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<{ events: EconEvent[] }>("/api/context/calendar")
      .then((r) => setEvents(r.events))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">
          <CalendarDays size={14} /> Economic dates
          <span className="panel-sub text-note text-dim font-normal ml-1">Reports that move the market</span>
        </span>
      </div>
      <div className="divide-y divide-edge">
        {events.length === 0 && (
          loading ? <SkeletonRows /> : <p className="p-4 text-body text-dim">No high-impact events in the next 45 days.</p>
        )}
        {events.map((e, i) => (
          <div key={`${e.date}-${i}`} className="flex items-center gap-3 px-4 py-3 min-h-[60px]">
            <DateTile date={e.date} />
            <div className="min-w-0 flex-1">
              <div className="text-head font-semibold text-txt">
                {e.event} {e.approx && <span className="text-caption text-faint font-normal">about this date</span>}
              </div>
              <div className="text-note text-dim">{e.note}</div>
            </div>
            <span className="shrink-0 text-note text-dim tabular-nums">{countdown(e.date)}</span>
          </div>
        ))}
      </div>
      <p className="px-3 py-2 text-note text-dim border-t border-edge">
        Prices can jump on these days, so be careful opening a new trade right before one. CPI dates are estimates.
      </p>
    </section>
  );
}
