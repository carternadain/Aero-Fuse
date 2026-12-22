"use client";

// The first thing on Home: today in one or two plain sentences, before any chart. What moved your
// money, and the next thing that will. Each part is a tap away from the detail behind it.

import { useMemo } from "react";
import { fmtPct } from "@/lib/api";
import { whenWords, type Ahead } from "@/lib/ahead";
import { haptic, navigate, openTicker, type Kind } from "@/lib/bus";
import { useLive } from "@/lib/live";
import { usePrivacy } from "@/lib/privacy";
import { money } from "./cashShared";
import Skeleton from "./Skeleton";

function Tap({ onClick, className = "", children }: { onClick: () => void; className?: string; children: React.ReactNode }) {
  return (
    <button type="button" onClick={() => { haptic(); onClick(); }}
            className={`inline font-semibold text-txt underline decoration-edge2 decoration-2 underline-offset-[6px] hover:decoration-txt rounded-sm focus-visible:outline-2 focus-visible:outline-cyan ${className}`}>
      {children}
    </button>
  );
}

export default function DaySentence({ ahead }: { ahead: Ahead | null }) {
  usePrivacy();
  const { holdings, loaded } = useLive();

  const move = useMemo(() => {
    const by = new Map<string, { sym: string; kind: Kind; d: number; pct: number }>();
    let total = 0, value = 0;
    for (const h of holdings) {
      if (h.kind === "option" || !h.value || h.change_1d == null) continue;
      const d = h.value - h.value / (1 + h.change_1d / 100);
      const cur = by.get(h.symbol) ?? { sym: h.symbol, kind: h.kind as Kind, d: 0, pct: h.change_1d };
      cur.d += d; by.set(h.symbol, cur);
      total += d; value += h.value;
    }
    if (!by.size) return null;
    // whoever pushed hardest in the direction the day went
    const top = [...by.values()].filter((x) => Math.sign(x.d) === Math.sign(total)).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0] ?? null;
    return { total, pct: (total / (value - total)) * 100, top, share: top && total ? top.d / total : 0 };
  }, [holdings]);

  const next = ahead?.events.find((e) => (e.kind === "in" || e.kind === "out") && (e.amount ?? 0) >= 1);

  if (!loaded) return <div className="space-y-2.5 max-w-xl" aria-hidden><Skeleton className="h-8" /><Skeleton className="h-8 w-2/3" /></div>;

  const top = move?.top && (
    <><Tap onClick={() => openTicker({ symbol: move.top!.sym, kind: move.top!.kind })}>{move.top.sym}</Tap>{" "}
      <span className={`tabular-nums ${move.top.pct >= 0 ? "text-up" : "text-down"}`}>{fmtPct(move.top.pct)}</span></>
  );
  const up = (move?.total ?? 0) > 0;
  return (
    <p className="font-display !font-medium text-[25px] sm:text-[34px] leading-[1.28] text-dim text-pretty max-w-[24em]">
      {!holdings.length ? (next ? null : <><span className="text-txt">That&apos;s your starting point.</span> Add your <Tap onClick={() => navigate({ tab: "wealth", anchor: "sec-cash" })}>paychecks and bills</Tap> and this line will tell you what&apos;s next.</>)
        : !move ? <>Your prices aren&apos;t in yet.</>
        : Math.abs(move.pct) < 0.1 || !top ? <><span className="text-txt">A quiet day.</span> Your investments barely moved.</>
        : <><span className="text-txt">{Math.abs(move.pct) >= 2 ? (up ? "A big day up." : "A rough day.") : up ? "A good day." : "Down a little today."}</span>{" "}
            {move.share > 0.5 ? <>Most of it was {top}.</> : <>{top} moved it most.</>}</>}
      {next && (
        <>{" "}<Tap onClick={() => navigate(next.go ?? { tab: "wealth", anchor: "sec-cash" })}>{next.title}</Tap>{" "}
          {next.kind === "in" ? "brings in" : "takes"} {next.approx && "about "}
          <span className="text-txt tabular-nums">{money(next.approx ? Math.round(next.amount!) : next.amount!)}</span> {whenWords(next.date, ahead!.start)}.</>
      )}
    </p>
  );
}
