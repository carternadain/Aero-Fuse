"use client";

import { useEffect, useState } from "react";
import { ArrowRight, SlidersHorizontal } from "lucide-react";
import { api } from "@/lib/api";
import { fmtUsd } from "./NetWorth";
import { riskColor, type RiskReport } from "./RiskRating";
import { TABS, type TabKey } from "./TabNav";
import NetWorthHistory from "./NetWorthHistory";
import HomePortfolio from "./HomePortfolio";
import PortfolioHeatmap from "./PortfolioHeatmap";
import WeekRecap from "./WeekRecap";
import AllocationDonut from "./AllocationDonut";
import AccountCards from "./AccountCards";
import SinceLastVisit from "./SinceLastVisit";
import StarredList from "./StarredList";
import DaySentence from "./DaySentence";
import FirstRun from "./FirstRun";
import TwoWeeks, { useAhead } from "./TwoWeeks";
import Goals from "./Goals";
import { YearBanner } from "./YearStory";
import { ReportBanner } from "./MonthlyReport";
import { useLive, type Section } from "@/lib/live";
import TodayBrief from "./TodayBrief";
import { CashInvestPrompts } from "./CashInvestPrompt";
import Panes, { type Pane } from "./Panes";
import { usePrefs, type Mode } from "@/lib/prefs";
import { openSettings } from "@/lib/bus";
import { greeting } from "@/lib/greeting";

// Home cards, in order. `simple` = shown by default in Simple mode (Pro shows all).
export const HOME_CARDS: { id: string; label: string; simple: boolean; group: string }[] = [
  { id: "brief", label: "Worth knowing", simple: true, group: "Top" },
  { id: "ahead", label: "Next two weeks", simple: true, group: "Top" },
  { id: "chart", label: "Net worth chart", simple: true, group: "Your money" },
  { id: "heatmap", label: "Today's map (heatmap)", simple: false, group: "Your money" },
  { id: "allocation", label: "Allocation donut", simple: true, group: "Your money" },
  { id: "cards", label: "Account cards", simple: false, group: "Accounts" },
  { id: "accounts", label: "Accounts & holdings", simple: true, group: "Accounts" },
  { id: "goals", label: "Goals", simple: true, group: "Progress" },
  { id: "week", label: "Your week", simple: false, group: "Progress" },
  { id: "starred", label: "Starred", simple: false, group: "Progress" },
  { id: "snapshot", label: "Risk + saving snapshot", simple: false, group: "Shortcuts" },
  { id: "guide", label: "Where to go", simple: false, group: "Shortcuts" },
];

export function cardOn(id: string, mode: Mode, custom: Record<string, boolean>) {
  if (id in custom) return custom[id];
  return mode === "pro" || !!HOME_CARDS.find((c) => c.id === id)?.simple;
}

// Plain-language "what's in here" for every tab, so it's obvious where to go.
const GUIDE: Record<Exclude<TabKey, "home">, { what: string; when: string }> = {
  markets: { what: "Check any stock or crypto for a buy/wait verdict, see your holdings' risk and sell plans, find ideas, crypto.", when: "Before you buy or sell something" },
  news: { what: "Headlines for what you own, upcoming earnings and the macro calendar.", when: "Before earnings or a big move" },
  wealth: { what: "Goals, net worth by account, risk, savings plan, dividends, stress test, FIRE and budget.", when: "Weekly check-in on the big picture" },
  trading: { what: "Trade log, signals and paper bot.", when: "When you're running trades" },
};

/** Holiday key from <html data-holiday> (set by HolidayFx). Read after mount, so SSR markup never differs. */
function useHoliday(): string | null {
  const [h, setH] = useState<string | null>(null);
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setH(el.dataset.holiday || null);
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { attributes: true, attributeFilter: ["data-holiday"] });
    return () => mo.disconnect();
  }, []);
  return h;
}

export default function Overview({ onNavigate }: { onNavigate: (t: TabKey) => void }) {
  const holiday = useHoliday();
  // The page is built ahead of time, so the clock is read after it loads in your own time zone.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => setNow(new Date()), []);
  const hi = now ? greeting(now.getHours()) : "Welcome back.", date = now?.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const ahead = useAhead();
  const { loaded, cached, failed, holdings, accounts } = useLive();
  const [risk, setRisk] = useState<RiskReport | null>(null);
  const [plan, setPlan] = useState<{ monthly_you: number; monthly_match: number } | null>(null);
  const [only, setOnly] = useState<Section | null>(null);
  const prefs = usePrefs();
  // a card hidden by default still appears when search or the brief jumps to it
  const ANCHOR: Record<string, string> = { heatmap: "sec-heatmap", allocation: "sec-allocation", week: "sec-week", accounts: "sec-accounts", chart: "sec-networth", ahead: "sec-ahead" };
  const on = (id: string) => cardOn(id, prefs.mode, prefs.home) || (!!ANCHOR[id] && prefs.revealed.has(ANCHOR[id]));

  useEffect(() => {
    api.get<RiskReport>("/api/networth/risk").then(setRisk).catch(() => {});
    api.get<{ monthly_you: number; monthly_match: number }>("/api/contributions").then(setPlan).catch(() => {});
  }, []);

  const monthly = (plan?.monthly_you ?? 0) + (plan?.monthly_match ?? 0);

  const SPAN: Record<number, string> = { 1: "lg:col-span-12", 2: "lg:col-span-6", 3: "lg:col-span-4" };

  const showHeat = on("heatmap");
  const showAlloc = on("allocation");
  const moneyItems: Pane[] = [];
  if (showHeat) moneyItems.push({
    id: "sec-heatmap", label: "Today's map", span: showAlloc ? "lg:col-span-7" : "lg:col-span-12",
    node: <PortfolioHeatmap />,
  });
  if (showAlloc) moneyItems.push({
    id: "sec-allocation", label: "Allocation", span: showHeat ? "lg:col-span-5" : "lg:col-span-12",
    node: (
      <AllocationDonut filter={only} onFilter={(s) => {
        setOnly(s);
        if (s) setTimeout(() => document.getElementById("sec-accounts")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
      }} />
    ),
  });

  const progress: Omit<Pane, "span">[] = [];
  if (on("goals")) progress.push({ id: "home-goals", label: "Goals", node: <Goals compact /> });
  if (on("week")) progress.push({ id: "sec-week", label: "Your week", node: <WeekRecap /> });
  if (on("starred")) progress.push({ id: "home-starred", label: "Starred", node: <StarredList compact /> });
  const progressItems: Pane[] = progress.map((i) => ({ ...i, span: SPAN[progress.length] }));

  const shortcutItems: Pane[] = [];
  if (on("snapshot")) shortcutItems.push({
    id: "home-snapshot", label: "Snapshot", span: "lg:col-span-12",
    node: (
      <div className="grid grid-cols-2 gap-3">
        <button onClick={() => onNavigate("wealth")} className="panel p-4 text-left hover:border-edge2 transition-colors">
          <div className="text-note font-semibold text-dim">Risk level</div>
          <div className="font-display text-[28px] sm:text-[34px] leading-tight" style={{ color: risk?.score != null ? riskColor(risk.score) : undefined }}>
            {risk?.score != null ? risk.label : "—"}
          </div>
          <div className="text-caption text-dim">
            {risk?.speculative_pct != null ? `${risk.speculative_pct.toFixed(0)}% in speculative positions` : "Add accounts to rate"}
          </div>
        </button>

        <button onClick={() => onNavigate("wealth")} className="panel p-4 text-left hover:border-edge2 transition-colors">
          <div className="text-note font-semibold text-dim">Saving each month</div>
          <div className="font-display text-[28px] sm:text-[34px] leading-tight text-txt">{plan ? fmtUsd(monthly) : "—"}</div>
          <div className="text-caption text-dim">
            {plan?.monthly_match ? <>incl. <span className="text-cyan">{fmtUsd(plan.monthly_match)}</span> employer match</> : "Set up your plan in Wealth"}
          </div>
        </button>
      </div>
    ),
  });
  if (on("guide")) shortcutItems.push({
    id: "home-guide", label: "Where to go", span: "lg:col-span-12",
    node: (
      <div>
        <div className="hidden lg:block text-note font-semibold text-dim mb-2">Where to go</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {TABS.filter((t) => t.key !== "home" && (t.key !== "trading" || prefs.botTools)).map(({ key, label, icon: Icon }) => {
            const g = GUIDE[key as Exclude<TabKey, "home">];
            return (
              <button key={key} onClick={() => onNavigate(key)}
                      className="panel p-3.5 text-left flex gap-3 items-start hover:border-edge2 hover:bg-panel2/40 transition-colors group">
                <Icon size={18} className="shrink-0 mt-0.5 text-dim" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 text-head font-bold text-txt">
                    {label}
                    <ArrowRight size={13} className="text-faint group-hover:translate-x-0.5 transition-transform" />
                  </span>
                  <span className="block text-note text-dim leading-snug mt-0.5">{g.what}</span>
                  <span className="block text-note text-dim mt-1">{g.when}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    ),
  });

  const hello = (
    <p className="text-body text-dim">
      <span className={holiday ? "holiday-greeting font-semibold" : ""}>{hi}</span>{date && <> {date}</>}
    </p>
  );
  // Nothing in the account yet (and that's a real answer, not a failed load): start with the first numbers.
  if (loaded && !cached && !failed && !holdings.length && !accounts.length)
    return <div className="space-y-4">{hello}<FirstRun /></div>;

  const side = on("brief") || on("ahead");
  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="pt-1 space-y-2 sm:space-y-3">
        {hello}
        <DaySentence ahead={ahead} />
        <SinceLastVisit />
      </div>

      {/* The number and its line on the page itself, and beside it what needs you and what's coming */}
      <div className={on("chart") && side ? "space-y-5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] lg:gap-8" : "space-y-5"}>
        <div className="min-w-0 space-y-5">
          {on("chart") && <div id="sec-networth" className="scroll-mt-28"><NetWorthHistory /></div>}
          <YearBanner />
          <CashInvestPrompts />
        </div>
        {side && (
          <div className="space-y-3 min-w-0">
            {on("ahead") && <div id="sec-ahead" className="scroll-mt-28"><TwoWeeks data={ahead} /></div>}
            {on("brief") && <TodayBrief />}
          </div>
        )}
      </div>

      <Panes grid even items={moneyItems} />

      <ReportBanner />

      {on("cards") && <AccountCards />}

      {on("accounts") && (
        <div id="sec-accounts" className="scroll-mt-28">
          <HomePortfolio only={only} onClearFilter={() => setOnly(null)} />
        </div>
      )}

      <Panes grid items={progressItems} />

      <Panes grid items={shortcutItems} />

      {/* Home's layout lives in Settings; this is the shortcut to it */}
      <div className="flex justify-center pt-1">
        <button onClick={() => openSettings("home")}
                className="flex items-center gap-2 min-h-10 px-4 rounded-full text-body font-semibold text-dim hover:text-txt hover:bg-panel2 focus-visible:outline-2 focus-visible:outline-cyan">
          <SlidersHorizontal size={14} aria-hidden /> Edit Home
        </button>
      </div>
    </div>
  );
}
