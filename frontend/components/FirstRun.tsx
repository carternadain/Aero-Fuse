"use client";

// A brand new account: skip the empty charts and get to a real net worth in under a minute.
// Four round numbers, added up as you type, saved as ordinary accounts you can edit later.

import { useState } from "react";
import { api } from "@/lib/api";
import { accountsChanged, haptic, openHoldings, toast } from "@/lib/bus";
import { refreshLive } from "@/lib/live";
import { apiError } from "./cashShared";
import { FieldError } from "./ui";

const ROWS = [
  { key: "cash", label: "In the bank", sub: "Checking and savings", name: "Bank", category: "cash", kind: "asset" },
  { key: "retire", label: "For retirement", sub: "401(k), IRA", name: "Retirement", category: "retirement", kind: "asset" },
  { key: "cards", label: "On credit cards", sub: "What you owe", name: "Credit cards", category: "credit_card", kind: "liability" },
  { key: "loans", label: "In loans", sub: "Car, student, other", name: "Loans", category: "loan", kind: "liability" },
] as const;

const read = (s: string) => { const n = Number(s.replace(/[$,\s]/g, "")); return s.trim() === "" ? 0 : Number.isFinite(n) && n >= 0 ? n : NaN; };

export default function FirstRun() {
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const nums = ROWS.map((r) => ({ ...r, n: read(v[r.key] ?? "") }));
  const bad = nums.some((r) => Number.isNaN(r.n));
  const any = nums.some((r) => r.n > 0);
  const total = nums.reduce((t, r) => t + (Number.isNaN(r.n) ? 0 : r.kind === "asset" ? r.n : -r.n), 0);

  const save = async () => {
    if (busy || bad || !any) return;
    setBusy(true); setErr(null);
    try {
      for (const r of nums) if (r.n > 0) {
        await api.post("/api/accounts", { name: r.name, kind: r.kind, category: r.category, balance: r.n });
        setV((cur) => ({ ...cur, [r.key]: "" })); // saved: a retry after an error won't add it twice
      }
      haptic(); toast("That's your starting point."); accountsChanged();
      await refreshLive();
    } catch (e) { setErr(apiError(e)); await refreshLive(); }
    setBusy(false);
  };

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-16 lg:items-center lg:pt-6">
      <div>
        <h2 className="font-display text-[34px] sm:text-[52px] leading-[1.05] text-txt text-balance">What are you worth right now?</h2>
        <p className="mt-3 text-head text-dim leading-relaxed max-w-md">Four round numbers get you a real answer. Guesses are fine, and you can change any of them later.</p>
        <div className="mt-8" aria-live="polite">
          <div className="text-note text-dim">Net worth</div>
          <div className={`font-display text-[56px] sm:text-[80px] leading-none tabular-nums ${any ? "text-txt" : "text-faint"}`}>
            {total < 0 ? "−" : ""}${Math.round(Math.abs(total)).toLocaleString("en-US")}
          </div>
        </div>
      </div>
      <form className="mt-8 lg:mt-0" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="panel divide-y divide-edge">
          {ROWS.map((r) => (
            <label key={r.key} className="flex items-center gap-4 pl-4 pr-3 min-h-[68px]">
              <span className="flex-1 min-w-0">
                <span className="block text-head font-semibold text-txt">{r.label}</span>
                <span className="block text-note text-dim">{r.sub}</span>
              </span>
              <input className="field !w-32 shrink-0 text-right tabular-nums !text-[17px]" inputMode="decimal" autoComplete="off" placeholder="$0"
                     value={v[r.key] ?? ""} aria-invalid={Number.isNaN(read(v[r.key] ?? ""))} onChange={(e) => setV({ ...v, [r.key]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="mt-4 space-y-2">
          <FieldError msg={bad ? "Use numbers only, like 2400." : err} />
          <button type="submit" disabled={busy || bad || !any} className="btn btn-primary btn-lg w-full">{busy ? "Saving…" : "Start here"}</button>
          <button type="button" className="btn btn-lg w-full" onClick={() => { haptic(); openHoldings(); }}>I own stocks or crypto</button>
        </div>
      </form>
    </div>
  );
}
