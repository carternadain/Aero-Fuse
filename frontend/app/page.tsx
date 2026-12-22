"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type {
  EdgeReport,
  NewsResponse,
  Signal,
  Stats,
  Trade,
  Level,
  Position,
} from "@/lib/types";
import Header from "@/components/Header";
import TabNav, { SubTabs, WEALTH_ANCHOR, parseHash, type MarketsSub, type TabKey, type WealthPage } from "@/components/TabNav";
import { haptic, on, scrollToId, type NavTarget } from "@/lib/bus";
import { registerSW } from "@/lib/push";
import { registerKeyboardAssist } from "@/lib/keyboard";
import { registerCoverAway } from "@/lib/privacy";
import { registerSheets } from "@/lib/sheets";
import CommandPalette from "@/components/CommandPalette";
import TickerHost from "@/components/TickerSheet";
import { ToastHost } from "@/components/AlertsCenter";
import MonthlyReportHost from "@/components/MonthlyReport";
import Panes from "@/components/Panes";
import Section, { Gated, ProHint } from "@/components/Section";
import Settings from "@/components/Settings";
import { getBotTools, reveal, usePrefs } from "@/lib/prefs";
import Skeleton from "@/components/Skeleton";
import Overview from "@/components/Overview";
import DialogHost from "@/components/DialogHost";
import HoldingsEditor from "@/components/HoldingsEditor";
import BalancesHost from "@/components/Balances";
import YearStoryHost from "@/components/YearStory";
import QuickAdd from "@/components/QuickAdd";
import Celebrate from "@/components/Celebrate";
import HolidayFx from "@/components/HolidayFx";
import PullToRefresh from "@/components/PullToRefresh";
import { later, loadTheRest } from "@/lib/later";

// Everything but Home arrives after Home does, in the order you'd likely open it.
const WealthPages = later(() => import("@/components/WealthPages"), "h-[60vh]");
const CheckTicker = later(() => import("@/components/CheckTicker"));
const HoldingsRisk = later(() => import("@/components/HoldingsRisk"));
const ExitPlanner = later(() => import("@/components/ExitPlanner"));
const OptionsPlan = later(() => import("@/components/OptionsPlan"));
const IdeasPage = later(() => import("@/components/IdeasPage"));
const CryptoContext = later(() => import("@/components/CryptoContext"));
const CryptoScreener = later(() => import("@/components/CryptoScreener"));
const LiqHeatmap = later(() => import("@/components/LiqHeatmap"));
const Narratives = later(() => import("@/components/Narratives"));
const NewsFeed = later(() => import("@/components/NewsFeed"));
const EarningsCalendar = later(() => import("@/components/EarningsCalendar"));
const EconCalendar = later(() => import("@/components/EconCalendar"));
const StatsBar = later(() => import("@/components/StatsBar"));
const TradeTracker = later(() => import("@/components/TradeTracker"));
const TradeCalendar = later(() => import("@/components/TradeCalendar"));
const SignalLog = later(() => import("@/components/SignalLog"));
const KeyLevels = later(() => import("@/components/KeyLevels"));
const Portfolio = later(() => import("@/components/Portfolio"));
const RiskDesk = later(() => import("@/components/RiskDesk"));
const Analytics = later(() => import("@/components/Analytics"));
const SimBot = later(() => import("@/components/SimBot"));

// Anchors that live inside another foldable section
const PARENT: Record<string, string> = {
  "sec-goals": "sec-ontrack", "sec-plan": "sec-ontrack", "sec-health": "sec-ontrack",
  "sec-spending": "sec-cashflow", "sec-budget": "sec-cashflow",
  "sec-moneylab": "sec-whatif", "sec-stress": "sec-whatif", "sec-fire": "sec-whatif",
  "sec-tradelist": "sec-trades", "sec-tradecal": "sec-trades",
  "sec-signallog": "sec-signals", "sec-levels": "sec-signals", "sec-positions": "sec-signals",
  "sec-riskdesk": "sec-edge", "sec-analytics": "sec-edge", "sec-simbot": "sec-edge",
  "sec-holdrisk": "sec-exits", "sec-exitplan": "sec-exits", "sec-optplan": "sec-exits", "sec-swing": "sec-ideas",
  "sec-sectors": "sec-research", "sec-compare": "sec-research", "sec-options": "sec-research", "sec-screener": "sec-research",
  "sec-coins": "sec-crypto", "sec-narratives": "sec-crypto",
  "sec-earnings": "sec-calendar", "sec-econ": "sec-calendar",
};

// Swipe order on phones: Invest's sub-tabs sit together; the Bot tab is last and only when switched on.
const SEQ: { tab: TabKey; sub?: MarketsSub }[] = [
  { tab: "home" }, { tab: "markets", sub: "check" }, { tab: "markets", sub: "mine" }, { tab: "markets", sub: "ideas" },
  { tab: "markets", sub: "crypto" }, { tab: "news" }, { tab: "wealth" },
];

/** Inside something that scrolls sideways (a chip row, a card strip) or a chart? Then the swipe belongs to it. */
function inHScroll(el: HTMLElement | null): boolean {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.dataset.noswipe !== undefined || /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName)) return true;
    const ox = getComputedStyle(n).overflowX;
    if ((ox === "auto" || ox === "scroll") && n.scrollWidth > n.clientWidth + 2) return true;
  }
  return false;
}

export default function Dashboard() {
  const [tab, setTabState] = useState<TabKey>("home");
  const [landed, setLanded] = useState(false); // until the address is read, don't build Home only to throw it away
  const [sub, setSubState] = useState<MarketsSub>("check");
  const [wealthPage, setWealthPage] = useState<WealthPage | null>(null);
  const { botTools } = usePrefs();
  const botRef = useRef(botTools);
  botRef.current = botTools;
  const [, setPrivacyTick] = useState(0); // re-render everything when "hide balances" flips
  useEffect(() => {
    const on = () => setPrivacyTick((n) => n + 1);
    window.addEventListener("privacy", on);
    return () => window.removeEventListener("privacy", on);
  }, []);

  // Tab lives in the URL hash so refreshes / home-screen relaunches land where you left off.
  useLayoutEffect(() => {
    const fromHash = () => {
      const p = parseHash(window.location.hash);
      if (!p) return;
      setTabState(p.tab);
      if (p.sub) setSubState(p.sub);
      setWealthPage(p.tab === "wealth" ? p.page ?? null : null);
    };
    fromHash();
    setLanded(true);
    window.addEventListener("hashchange", fromHash);
    const rest = setTimeout(loadTheRest, 1500); // Home first, then the other screens
    registerSW(); // push notifications for price alerts
    const offKbd = registerKeyboardAssist(); // phones: keep the focused field above the keyboard
    const offAway = registerCoverAway();     // blur the screen while the app is in the background
    const offSheets = registerSheets();      // pop-ups animate closed and can be dragged away
    return () => { clearTimeout(rest); window.removeEventListener("hashchange", fromHash); offKbd(); offAway(); offSheets(); };
  }, []);

  const subRef = useRef(sub);
  subRef.current = sub;
  const wpRef = useRef<WealthPage | null>(null);
  wpRef.current = wealthPage;
  const listScroll = useRef(0);
  const go = useCallback((t: TabKey, s?: MarketsSub, anchor?: string) => {
    if (t === "trading" && !getBotTools()) { t = "markets"; s = "mine"; anchor = undefined; } // bot tools are switched off
    setTabState(t);
    if (s) setSubState(s);
    const page = t === "wealth" && anchor ? WEALTH_ANCHOR[anchor] ?? null : null;
    setWealthPage(page);
    const hash = `#${t}${t === "markets" ? `/${s ?? subRef.current}` : ""}${page ? `/${page}` : ""}`;
    if (page && location.hash === "#wealth") history.pushState({ wp: 1 }, "", hash); // browser back returns to the list
    else history.replaceState(null, "", hash);
    if (anchor) {
      if (PARENT[anchor]) reveal(PARENT[anchor]); // parent first so lastRevealed ends as the pane id
      reveal(anchor);
      // wait for the tab to render, then scroll to the section
      let tries = 0;
      const tryScroll = () => { if (!scrollToId(anchor) && tries++ < 80) setTimeout(tryScroll, 60); };
      setTimeout(tryScroll, 40);
    } else {
      window.scrollTo({ top: 0 });
    }
  }, []);
  const openWealthPage = useCallback((p: WealthPage) => {
    if (!wpRef.current) listScroll.current = window.scrollY;
    history.pushState({ wp: 1 }, "", `#wealth/${p}`);
    setWealthPage(p);
    if (!window.matchMedia("(min-width: 1024px)").matches) window.scrollTo({ top: 0 });
  }, []);
  const closeWealthPage = useCallback(() => {
    if (history.state?.wp) history.back(); // hashchange pops the page
    else { history.replaceState(null, "", "#wealth"); setWealthPage(null); }
  }, []);
  // popping back to the list restores where you were on it
  const hadPage = useRef(false);
  useEffect(() => {
    if (hadPage.current && !wealthPage && tab === "wealth") {
      const y = listScroll.current;
      requestAnimationFrame(() => window.scrollTo({ top: y }));
    }
    hadPage.current = !!wealthPage;
  }, [wealthPage, tab]);
  // Landing on #trading (old link, refresh) with bot tools off, or switching them off while there
  useEffect(() => {
    if (tab === "trading" && !getBotTools()) go("markets", "mine");
  }, [tab, botTools, go]);
  const setTab = (t: TabKey) => go(t);
  const setSub = (s: MarketsSub) => go("markets", s);

  // Anything can ask to navigate (search, cards, links)
  useEffect(() => on<NavTarget>("app:nav", (n) => go(n.tab as TabKey, n.sub as MarketsSub | undefined, n.anchor)), [go]);

  // Phone: swipe left/right on the page to move between tabs
  const pos = useRef({ tab, sub });
  pos.current = { tab, sub };
  useEffect(() => {
    if (!window.matchMedia?.("(pointer: coarse)").matches) return;
    let sx = 0, sy = 0, t0 = 0, ok = false;
    const start = (e: TouchEvent) => {
      ok = e.touches.length === 1 && !document.body.style.overflow && !inHScroll(e.target as HTMLElement);
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; t0 = Date.now();
    };
    const end = (e: TouchEvent) => {
      if (!ok) return;
      const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.5 || Date.now() - t0 > 700) return;
      const cur = pos.current;
      if (cur.tab === "wealth" && wpRef.current && dx > 0) { haptic(); closeWealthPage(); return; } // swipe back, not a tab change
      const seq = botRef.current ? [...SEQ, { tab: "trading" as TabKey }] : SEQ;
      const i = seq.findIndex((x) => x.tab === cur.tab && (x.tab !== "markets" || x.sub === cur.sub));
      const next = seq[i + (dx < 0 ? 1 : -1)];
      if (!next) return;
      haptic();
      go(next.tab, next.sub);
    };
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchend", end, { passive: true });
    return () => { window.removeEventListener("touchstart", start); window.removeEventListener("touchend", end); };
  }, [go, closeWealthPage]);

  const [stats, setStats] = useState<Stats | null>(null);
  const [edge, setEdge] = useState<EdgeReport | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [levels, setLevels] = useState<Level[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [news, setNews] = useState<NewsResponse | null>(null);
  const [newsLoading, setNewsLoading] = useState(false);
  const [backendDown, setBackendDown] = useState(false);
  const loaded = stats !== null || backendDown; // until then, empty lists mean "loading", not "none"
  const [hasOptions, setHasOptions] = useState(false); // show the Options pane only if you hold any
  useEffect(() => {
    api.get<{ holdings: { kind: string; value?: number | null }[] }>("/api/holdings")
      .then((r) => setHasOptions(r.holdings.some((h) => h.kind === "option" && !!h.value)))
      .catch(() => {});
  }, []);

  const refreshCore = useCallback(async () => {
    try {
      const [s, t, sg, lv, ps, pr, eg] = await Promise.all([
        api.get<Stats>("/api/stats"),
        api.get<Trade[]>("/api/trades"),
        api.get<Signal[]>("/api/signals"),
        api.get<Level[]>("/api/levels"),
        api.get<Position[]>("/api/positions"),
        api.get<Record<string, number>>("/api/prices"),
        api.get<EdgeReport>("/api/signals/edge-report"),
      ]);
      setStats(s); setTrades(t); setSignals(sg); setLevels(lv);
      setPositions(ps); setPrices(pr); setEdge(eg);
      setBackendDown(false);
    } catch {
      setBackendDown(true);
    }
  }, []);

  const refreshNews = useCallback(async (force = false) => {
    setNewsLoading(true);
    try {
      setNews(await api.get<NewsResponse>(`/api/news${force ? "?refresh=true" : ""}`));
      setBackendDown(false);
    } catch {
      setBackendDown(true); // the core poll only runs with bot tools on, so news doubles as the health check
    } finally {
      setNewsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshNews();
    const newsT = setInterval(() => refreshNews(), 5 * 60000);
    return () => clearInterval(newsT);
  }, [refreshNews]);

  // Trades, signals, levels and positions only feed the Bot tab, so poll them only while it's switched on.
  useEffect(() => {
    if (!botTools) return;
    refreshCore();
    const core = setInterval(refreshCore, 15000);
    return () => clearInterval(core);
  }, [botTools, refreshCore]);

  // Which way the last move went, so the new screen can arrive from that side
  const here = tab === "markets" ? `markets/${sub}` : tab;
  const place = tab === "trading" ? SEQ.length : SEQ.findIndex((x) => x.tab === tab && (x.tab !== "markets" || x.sub === sub));
  const last = useRef({ here, place, dir: undefined as "next" | "prev" | undefined });
  if (last.current.here !== here) last.current = { here, place, dir: place > last.current.place ? "next" : "prev" };

  return (
    <div className="min-h-screen overflow-x-clip">
      <Header />
      <TabNav active={tab} onChange={setTab} />
      <DialogHost />
      <HoldingsEditor />
      <QuickAdd />
      <YearStoryHost />
      <BalancesHost />
      <Celebrate />
      <HolidayFx />
      <PullToRefresh />
      <CommandPalette />
      <Settings />
      <TickerHost />
      <MonthlyReportHost />
      <ToastHost />
      <main className="p-3 sm:p-4 pb-28 sm:pb-10 space-y-3 max-w-[1280px] mx-auto">
        {backendDown && (
          <div role="alert" className="panel border-down/50 pl-4 pr-2 py-2 flex items-center gap-3 text-body">
            <span className="flex-1 text-txt">Can&apos;t reach the server. What you see may be out of date.</span>
            <button className="btn" disabled={newsLoading} onClick={() => window.location.reload()}>Try again</button>
          </div>
        )}
        {tab === "markets" && <SubTabs value={sub} onChange={setSub} />}
        <div key={here} data-dir={last.current.dir} className="tab-enter space-y-3">

        {!landed && <div className="space-y-4 pt-2" role="status" aria-label="Loading"><Skeleton className="h-8 max-w-xl" /><Skeleton className="h-[420px] rounded-2xl" /></div>}
        {landed && tab === "home" && <Overview onNavigate={setTab} />}

        {/* ── Bot (trading tools, only when switched on) ── */}
        {tab === "trading" && botTools && (
          <>
            <StatsBar stats={stats} edge={edge} />
            <Section id="sec-trades" title="Trade log">
              <Panes label="Trade log" items={[
                { id: "sec-tradelist", label: "Trades", node: loaded ? <TradeTracker trades={trades} onChanged={refreshCore} /> : <Skeleton className="h-64" /> },
                { id: "sec-tradecal", label: "Calendar", node: <TradeCalendar trades={trades} /> },
              ]} />
            </Section>
            <Section id="sec-signals" title="Signals and levels" pro>
              <Panes grid label="Signals and levels" items={[
                { id: "sec-signallog", label: "Signals", span: "lg:col-span-6", node: loaded ? <SignalLog signals={signals} onChanged={refreshCore} /> : <Skeleton className="h-64" /> },
                { id: "sec-levels", label: "Levels", span: "lg:col-span-3", node: loaded ? <KeyLevels levels={levels} prices={prices} onChanged={refreshCore} /> : <Skeleton className="h-64" /> },
                { id: "sec-positions", label: "Positions", span: "lg:col-span-3", node: loaded ? <Portfolio positions={positions} prices={prices} onChanged={refreshCore} /> : <Skeleton className="h-64" /> },
              ]} />
            </Section>
            <Section id="sec-edge" title="Sizing and stats" pro>
              <Panes label="Sizing and stats" items={[
                { id: "sec-riskdesk", label: "Sizing", node: <RiskDesk trades={trades} /> },
                { id: "sec-analytics", label: "Stats", node: <Analytics /> },
                { id: "sec-simbot", label: "Paper bot", node: <SimBot /> },
              ]} />
            </Section>
            <ProHint what="signals, key levels, position sizing and trading stats" ids={["sec-signals", "sec-edge"]} />
          </>
        )}

        {/* ── Invest: Check / Mine / Ideas / Crypto ── */}
        {tab === "markets" && (
          <>
            {sub === "check" && <div id="sec-topbuys" className="scroll-mt-28"><CheckTicker /></div>}
            {sub === "mine" && (
              <div id="sec-exits" className="scroll-mt-28">
                <Panes label="Your holdings" items={[
                  { id: "sec-holdrisk", label: "Risk", node: <HoldingsRisk /> },
                  { id: "sec-exitplan", label: "Sell plan", node: <ExitPlanner /> },
                  ...(hasOptions ? [{ id: "sec-optplan", label: "Options", node: <OptionsPlan /> }] : []),
                ]} />
              </div>
            )}
            {sub === "ideas" && (
              <IdeasPage />
            )}
            {sub === "crypto" && (
              <>
                <div id="sec-crypto" className="scroll-mt-28">
                  <Panes grid label="Crypto" items={[
                    { id: "sec-coins", label: "Coins", span: "lg:col-span-8", node: <div className="space-y-3"><CryptoContext /><CryptoScreener /></div> },
                    { id: "sec-narratives", label: "Themes", pro: true, span: "lg:col-span-4", node: <Narratives /> },
                  ]} />
                </div>
                <Gated id="sec-liqmap"><LiqHeatmap /></Gated>
                <ProHint what="crypto themes" ids={["sec-narratives"]} />
              </>
            )}
          </>
        )}

        {/* ── News ── */}
        {tab === "news" && (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
              <div id="sec-news" className="scroll-mt-28 min-w-0 lg:col-span-6">
                <NewsFeed news={news} loading={newsLoading} onRefresh={() => refreshNews(true)} />
              </div>
              <div id="sec-calendar" className="scroll-mt-28 min-w-0 lg:col-span-6">
                <Panes label="Coming up" items={[
                  { id: "sec-earnings", label: "Earnings", node: <EarningsCalendar /> },
                  { id: "sec-econ", label: "Economic dates", pro: true, node: <EconCalendar /> },
                ]} />
              </div>
            </div>
            <ProHint what="the economy calendar" ids={["sec-econ"]} />
          </>
        )}

        {/* ── Wealth ── */}
        {tab === "wealth" && (
          <WealthPages page={wealthPage} onOpen={openWealthPage} onClose={closeWealthPage} />
        )}

        </div>
      </main>
    </div>
  );
}
