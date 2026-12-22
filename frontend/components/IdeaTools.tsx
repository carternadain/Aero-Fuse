"use client";

// Invest › Ideas: the less-used research tools behind one list. Each row opens its tool in
// place (one at a time) and only then loads it. Search and links can open a tool directly.

import { useEffect, useRef, useState } from "react";
import { GitCompareArrows, LayoutGrid, LineChart, Radio, type LucideIcon } from "lucide-react";
import { haptic } from "@/lib/bus";
import { getLastRevealed, usePrefs } from "@/lib/prefs";
import SectorMap from "./SectorMap";
import OptionsWatch from "./OptionsWatch";
import StockScreener from "./StockScreener";
import { Disclosure } from "./ui";
import { later } from "@/lib/later";

const CompareChart = later(() => import("./CompareChart"));

const TOOLS: { id: string; title: string; sub: string; icon: LucideIcon; node: () => React.ReactNode }[] = [
  { id: "sec-sectors", title: "Sectors", sub: "Which groups are moving", icon: LayoutGrid, node: () => <SectorMap /> },
  { id: "sec-compare", title: "Compare", sub: "Up to 4 tickers on one chart", icon: GitCompareArrows, node: () => <CompareChart /> },
  { id: "sec-options", title: "Options watch", sub: "Signals on your options list", icon: Radio, node: () => <OptionsWatch /> },
  { id: "sec-screener", title: "Tech screener", sub: "Big tech scored for a buy", icon: LineChart, node: () => <StockScreener /> },
];

export default function IdeaTools() {
  usePrefs(); // re-render on reveal() so a search jump opens its tool
  const [open, setOpen] = useState<string | null>(() => {
    const l = getLastRevealed();
    return TOOLS.some((t) => t.id === l) ? l : null;
  });
  const handled = useRef<string | null>(getLastRevealed());

  useEffect(() => {
    const l = getLastRevealed();
    if (l && l !== handled.current && TOOLS.some((t) => t.id === l)) { handled.current = l; setOpen(l); }
  });

  return (
    <section id="sec-research" aria-label="More tools" className="scroll-mt-28 space-y-2">
      <h2 className="px-1 text-body font-semibold text-dim">More tools</h2>
      {/* tiles on a wide screen: an open one takes the full width under the row */}
      <div className="max-lg:rounded-2xl max-lg:border max-lg:border-edge max-lg:bg-panel max-lg:overflow-hidden max-lg:divide-y max-lg:divide-edge lg:grid lg:grid-cols-4 lg:gap-3">
        {TOOLS.map(({ id, title, sub, icon: Icon, node }) => {
          const on = open === id;
          return (
            <div key={id} className="lg:contents">
              <button id={id} onClick={() => { haptic(); setOpen(on ? null : id); }} aria-expanded={on}
                      className="scroll-mt-28 w-full min-h-[56px] flex items-center gap-3 pl-3.5 pr-3 py-2 text-left transition-colors lg:row-start-1 lg:rounded-2xl lg:border lg:border-edge lg:bg-panel lg:min-h-[68px] lg:aria-expanded:border-edge2
                                 hover:bg-panel2/60 active:bg-panel2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan">
                <span className="shrink-0 w-8 h-8 rounded-[9px] flex items-center justify-center bg-cyan/15 text-cyan">
                  <Icon size={17} strokeWidth={2.2} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-head font-semibold text-txt leading-tight truncate">{title}</span>
                  <span className="block text-note text-dim leading-tight mt-1 truncate">{sub}</span>
                </span>
                <Disclosure open={on} />
              </button>
              {on && <div className="tool-body bg-bg/40 border-t border-edge lg:col-span-4 lg:border-t-0 lg:bg-transparent">{node()}</div>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
