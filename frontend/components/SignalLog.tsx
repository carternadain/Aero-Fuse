"use client";

import { useState } from "react";
import { ArrowDownRight, ArrowUpRight, Flame, Radio } from "lucide-react";
import type { Signal } from "@/lib/types";
import { api, fmtPrice, sentence, timeAgo } from "@/lib/api";

const FIRST_ROWS = 6; // on a phone; the rest is one tap away

export default function SignalLog({ signals, onChanged }: { signals: Signal[]; onChanged: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const [skipping, setSkipping] = useState<Signal | null>(null);
  const [reason, setReason] = useState("");

  const markSkipped = async () => {
    if (!skipping) return;
    await api.patch(`/api/signals/${skipping.id}`, { taken: false, skip_reason: reason || "no confluence" });
    setSkipping(null);
    setReason("");
    onChanged();
  };

  const confluencePairs = new Set<number>();
  // Flag signals that have an opposite-indicator sibling on same asset+direction within ~90 min
  for (const a of signals) {
    for (const b of signals) {
      if (
        a.id !== b.id && a.asset === b.asset && a.direction === b.direction &&
        a.indicator !== b.indicator &&
        Math.abs(new Date(a.ts).getTime() - new Date(b.ts).getTime()) < 90 * 60000
      ) {
        confluencePairs.add(a.id);
      }
    }
  }

  return (
    <section className="panel flex flex-col sm:max-h-[480px]">
      <div className="panel-head">
        <span className="panel-title"><Radio size={14} />Signal log</span>
        <span className={`${confluencePairs.size ? "inline-flex" : "hidden"} items-center gap-1 text-note text-dim`}>
          <Flame size={13} className="text-amber" /> Both indicators agree
        </span>
      </div>
      {signals.length === 0 ? (
        <p className="px-4 py-8 text-center text-body text-dim">No signals yet. They show up here when a TradingView alert fires.</p>
      ) : (
      <>
      {/* Phones: two-line rows */}
      <ul className="sm:hidden divide-y divide-edge">
        {(showAll ? signals : signals.slice(0, FIRST_ROWS)).map((s) => (
          <li key={s.id} className="min-h-[64px] flex items-center gap-3 px-4 py-2.5">
            <span className={`shrink-0 w-9 h-9 rounded-full flex items-center justify-center ${s.direction === "buy" ? "bg-up/15 text-up" : "bg-down/15 text-down"}`}>
              {s.direction === "buy" ? <ArrowUpRight size={18} aria-hidden /> : <ArrowDownRight size={18} aria-hidden />}
            </span>
            <span className="flex-1 min-w-0">
              <span className="flex items-center gap-1.5 text-head font-semibold text-txt">
                {s.asset} <span className="font-normal text-dim">{s.direction}</span>
                {confluencePairs.has(s.id) && <Flame size={14} className="text-amber" aria-label="Both indicators agree" />}
              </span>
              <span className="block text-note text-dim tabular-nums truncate">{sentence(s.indicator)} · {fmtPrice(s.price)} · {timeAgo(s.ts)}</span>
            </span>
            {s.taken ? (
              <span className={`shrink-0 text-note font-semibold ${s.outcome === "win" ? "text-up" : s.outcome === "loss" ? "text-down" : "text-txt"}`}>
                Taken{s.outcome ? `, ${s.outcome}` : ""}
              </span>
            ) : s.skip_reason ? <span className="shrink-0 text-note text-dim">Skipped</span>
              : <button className="btn shrink-0" onClick={() => setSkipping(s)}>Skip</button>}
          </li>
        ))}
      </ul>
      {!showAll && signals.length > FIRST_ROWS && (
        <button className="sm:hidden min-h-11 border-t border-edge text-body font-semibold text-up focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-up"
                onClick={() => setShowAll(true)}>Show all {signals.length}</button>
      )}
      <div className="hidden sm:block overflow-auto">
        <table className="w-full text-note">
          <thead className="sticky top-0 bg-panel2 text-caption text-dim">
            <tr>
              <th className="px-3 py-2.5 text-left">Time</th>
              <th className="px-3 py-2.5 text-left">Asset</th>
              <th className="px-3 py-2.5 text-left hidden sm:table-cell">Indicator</th>
              <th className="px-3 py-2.5 text-left">Side</th>
              <th className="px-3 py-2.5 text-right hidden sm:table-cell">Price</th>
              <th className="px-3 py-2.5 text-left">AI</th>
              <th className="px-3 py-2.5 text-left">Status</th>
              <th className="px-3 py-2.5 hidden sm:table-cell"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {signals.map((s) => (
              <tr key={s.id} className="border-t border-edge hover:bg-panel2">
                <td className="px-3 py-2.5 text-faint whitespace-nowrap">{timeAgo(s.ts)}</td>
                <td className="px-3 py-2.5 font-semibold text-txt">
                  <span className="inline-flex items-center gap-1">
                    {s.asset}
                    {confluencePairs.has(s.id) && <Flame size={11} className="text-amber" />}
                  </span>
                </td>
                <td className="px-3 py-2.5 hidden sm:table-cell">
                  <span className={"text-dim"}>
                    {sentence(s.indicator)}
                  </span>
                </td>
                <td className={`px-3 py-2.5 font-bold ${s.direction === "buy" ? "text-up" : "text-down"}`}>
                  {s.direction === "buy"
                    ? <ArrowUpRight size={13} strokeWidth={2.5} />
                    : <ArrowDownRight size={13} strokeWidth={2.5} />}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums hidden sm:table-cell">{fmtPrice(s.price)}</td>
                <td className="px-3 py-2.5 whitespace-nowrap">
                  {s.ai_take == null || !s.ai_score ? (
                    <span className="text-faint" title="AI review is off">—</span>
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1 font-bold ${s.ai_take ? "text-up" : "text-dim"}`}
                      title={[...(s.ai_reasons ?? []), ...(s.ai_warnings ?? [])].join(" · ")}
                    >
                      {s.ai_take ? "Take" : "Skip"}
                      <span className="text-faint tabular-nums">{s.ai_score}/10</span>
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  {s.taken ? (
                    <span className={
                      s.outcome === "win" ? "text-up" : s.outcome === "loss" ? "text-down" : "text-cyan"
                    }>
                      Taken{s.outcome ? ` · ${s.outcome}` : ""}
                    </span>
                  ) : s.skip_reason ? (
                    <span className="text-dim" title={s.skip_reason}>Skipped · {s.skip_reason.slice(0, 18)}</span>
                  ) : (
                    <span className="inline-flex items-center gap-2">
                      <span className="text-amber">New</span>
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right whitespace-nowrap hidden sm:table-cell">
                  {!s.taken && !s.skip_reason && (
                    <button className="btn !py-0.5 !px-2" onClick={() => setSkipping(s)}>Skip</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>
      )}

      {skipping && (
        <div className="sheet-back fixed inset-0 z-50 flex items-center-safe justify-center bg-black/70 p-4 overflow-y-auto" onClick={() => setSkipping(null)}>
          <div className="panel w-full max-w-sm p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h3 className="panel-title">Why skip this signal?</h3>
            <div className="flex flex-wrap gap-1.5">
              {["no confluence", "no liquidity sweep", "RR too low", "against HTF trend", "bad sentiment", "choppy market"].map((r) => (
                <button key={r} className={`btn !py-1 !px-2 ${reason === r ? "btn-primary" : ""}`} onClick={() => setReason(r)}>
                  {r}
                </button>
              ))}
            </div>
            <input className="field" autoComplete="off" enterKeyHint="done" placeholder="Or type a reason" value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => e.key === "Enter" && markSkipped()} />
            <div className="flex justify-end gap-2">
              <button className="btn" onClick={() => setSkipping(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={markSkipped}>Log skip</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
