"use client";

// One shared, polled copy of holdings + accounts. Home renders several views of
// the same data (chart, heatmap, donut, cards, list); they all read from here
// instead of each fetching /api/holdings on their own timer.

import { useSyncExternalStore } from "react";
import { api } from "./api";
import { recall, remember } from "./remember";

export interface LiveHolding {
  id: number;
  symbol: string;
  display: string;
  kind: "crypto" | "stock" | "option";
  qty: number;
  multiplier: number;
  cost_basis: number | null;
  label: string;
  note?: string;
  price: number | null;
  change_1d: number | null;
  value: number | null;
  pnl: number | null;
}
export interface Account { id: number; name: string; category: string; kind: "asset" | "liability"; balance: number; updated_at: string }
export interface Totals {
  assets: number; liabilities: number; net_worth: number;
  investments: number; cash: number; property: number;
}
export interface LiveState {
  holdings: LiveHolding[];
  accounts: Account[];
  totals: Totals | null;
  loaded: boolean;
  /** true while this is what the device last showed and the current numbers are on their way */
  cached: boolean;
  /** the last refresh didn't get both answers, so empty lists don't mean an empty account */
  failed: boolean;
  updatedAt: number;
}

const empty: LiveState = { holdings: [], accounts: [], totals: null, loaded: false, cached: false, failed: false, updatedAt: 0 };
const last = recall<Pick<LiveState, "holdings" | "accounts" | "totals">>("live");
let state: LiveState = last ? { ...empty, ...last, loaded: true, cached: true } : empty;
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let turn = 0; // the newest refresh; an older one that lands late is dropped

const POLL = 60_000;

// Same numbers keep the same object, so a quiet poll doesn't redraw the net worth chart under your finger.
const sameTotals = (a: Totals, b: Totals | null) => !!b && (Object.keys(a) as (keyof Totals)[]).every((k) => a[k] === b[k]);

export function refreshLive(): Promise<void> {
  const mine = ++turn;
  return Promise.all([
    api.get<{ holdings: LiveHolding[] }>("/api/holdings").catch(() => null),
    api.get<{ accounts: Account[]; totals: Totals }>("/api/accounts").catch(() => null),
  ]).then(([h, a]) => {
    if (mine !== turn) return;
    state = {
      holdings: h?.holdings ?? state.holdings,
      accounts: a?.accounts ?? state.accounts,
      totals: a?.totals && !sameTotals(a.totals, state.totals) ? a.totals : state.totals,
      loaded: true,
      cached: state.cached && !(h && a),
      failed: !(h && a),
      updatedAt: Date.now(),
    };
    if (h && a) remember("live", { holdings: state.holdings, accounts: state.accounts, totals: state.totals });
    subs.forEach((f) => f());
  });
}

function subscribe(f: () => void) {
  subs.add(f);
  if (!timer) {
    if (Date.now() - state.updatedAt > 5_000) refreshLive();
    timer = setInterval(refreshLive, POLL);
  }
  return () => {
    subs.delete(f);
    if (!subs.size && timer) { clearInterval(timer); timer = null; }
  };
}

export function useLive(): LiveState {
  return useSyncExternalStore(subscribe, () => state, () => empty);
}

// Account sections, shared by the list, the donut and the cards.
export type Section = "retirement" | "investing" | "crypto" | "cash" | "debt";

export function sectionForLabel(label: string): Section {
  if (/roth|ira|401|403|retire/i.test(label)) return "retirement";
  if (/crypto|coinbase|toobit|kraken|binance/i.test(label)) return "crypto";
  return "investing";
}

export function sectionForAccount(a: Account): Section {
  if (a.kind === "liability") return "debt";
  return a.category === "retirement" ? "retirement" : a.category === "crypto" ? "crypto"
    : a.category === "cash" ? "cash" : "investing";
}

export const accountAnchor = (name: string) => `acct-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
