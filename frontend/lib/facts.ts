"use client";

// Two things several pages need and none should ask for twice: what a month usually costs you, and what you put away.
// The server works them out from what you've already recorded.

import { useEffect, useState } from "react";
import { api } from "./api";
import { onAccountsChanged, onBudgetChanged } from "./bus";

export interface Facts {
  monthly_expenses: number | null;
  spending: { amount: number | null; from: "you" | "recorded" | null; months: number };
  putting_away: number;
}

/** null while loading; `failed` when it couldn't be had. `reload` after saving a setting. */
export function useFacts(): { facts: Facts | null; failed: boolean; reload: () => void } {
  const [facts, setFacts] = useState<Facts | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    api.get<Facts>("/api/settings").then((f) => { if (live) { setFacts(f); setFailed(false); } }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [n]);
  const reload = () => setN((c) => c + 1);
  useEffect(() => { const a = onAccountsChanged(reload), b = onBudgetChanged(reload); return () => { a(); b(); }; }, []);
  return { facts, failed, reload };
}

// ── What the "When could you stop working?" sliders are set to, shared with the Money lab ──

export interface FireInputs { currentNW: number; monthlyInvest: number; annualSpend: number; returnPct: number; inflationPct: number; swrPct: number }
/** `touched`: sliders you moved yourself. The others follow your real numbers. */
export type SavedFire = FireInputs & { touched: string[] };
export const FIRE_DEFAULTS: FireInputs = { currentNW: 0, monthlyInvest: 0, annualSpend: 50_000, returnPct: 8, inflationPct: 3, swrPct: 4 };
const KEY = "fire-inputs-v1";

export function readFire(): SavedFire {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!s) return { ...FIRE_DEFAULTS, touched: [] };
    // saved before sliders remembered who moved them: anything but the old default was you
    return { ...FIRE_DEFAULTS, touched: s.annualSpend !== FIRE_DEFAULTS.annualSpend ? ["annualSpend"] : [], ...s };
  } catch { return { ...FIRE_DEFAULTS, touched: [] }; }
}
export function saveFire(v: SavedFire) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private mode */ }
  window.dispatchEvent(new Event("fire-inputs"));
}
/** Yearly spending to plan with: your slider if you moved it, else what you really spend, else a round guess. */
export const yearlySpend = (f: SavedFire, facts: Facts | null) =>
  f.touched.includes("annualSpend") || !facts?.spending.amount ? f.annualSpend : Math.round((facts.spending.amount * 12) / 1000) * 1000;
