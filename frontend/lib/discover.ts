"use client";

// The scored stock universe behind Invest › Ideas. Its cards, list and sector views share one copy.

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { api } from "./api";
import { useStars } from "./stars";
import type { SwingIdea } from "./types";

interface Discover { stocks: SwingIdea[] | null; sectors: string[]; loading: boolean }

const server: Discover = { stocks: null, sectors: [], loading: false };
let state = server;
let at = 0;
const subs = new Set<() => void>();
const set = (s: Discover) => { state = s; subs.forEach((f) => f()); };

export function refreshDiscover() {
  if (state.loading) return;
  set({ ...state, loading: true });
  api.get<{ sectors: string[]; stocks: SwingIdea[] }>("/api/markets/discover")
    .then((r) => { at = Date.now(); set({ ...r, loading: false }); })
    .catch(() => set({ ...state, stocks: state.stocks ?? [], loading: false }));
}

function subscribe(f: () => void) {
  subs.add(f);
  return () => { subs.delete(f); };
}

export function useDiscover(): Discover {
  const d = useSyncExternalStore(subscribe, () => state, () => server);
  useEffect(() => { if (Date.now() - at > 5 * 60_000) refreshDiscover(); }, []);
  return d;
}

/** Best scores you haven't starred. Stars are read once, so starring one doesn't move it from under your finger. */
export function useTopIdeas(n: number): SwingIdea[] {
  const { stocks } = useDiscover();
  const { items: stars, loaded } = useStars();
  const [skip, setSkip] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (loaded && !skip) setSkip(new Set(stars.filter((x) => x.kind === "stock").map((x) => x.symbol)));
  }, [loaded, stars, skip]);
  return useMemo(() => (stocks ?? [])
    .filter((s) => s.score != null && !skip?.has(s.symbol))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, n), [stocks, skip, n]);
}

export type Period = "chg_1d" | "chg_1w" | "chg_1m" | "chg_3m";
export interface SectorMove { name: string; avg: number | null; list: SwingIdea[]; up: number; n: number }

/** Average move per sector, strongest first. */
export function sectorMoves(rows: SwingIdea[], p: Period): SectorMove[] {
  const by = new Map<string, SwingIdea[]>();
  for (const r of rows) by.set(r.sector, [...(by.get(r.sector) ?? []), r]);
  return [...by].map(([name, list]) => {
    const vals = list.map((x) => x[p]).filter((v): v is number => v != null);
    const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    const sorted = [...list].sort((a, b) => (b[p] ?? -999) - (a[p] ?? -999));
    return { name, avg, list: sorted, up: vals.filter((v) => v > 0).length, n: vals.length };
  }).sort((a, b) => (b.avg ?? -999) - (a.avg ?? -999));
}
