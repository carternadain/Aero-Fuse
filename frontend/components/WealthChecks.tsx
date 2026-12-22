"use client";

import { useEffect, useState } from "react";
import { CalendarX2, Gift, Landmark, LifeBuoy } from "lucide-react";
import { api } from "@/lib/api";
import { useFacts } from "@/lib/facts";
import { useLive } from "@/lib/live";
import { useAge } from "@/lib/profile";
import { fmtUsd } from "./NetWorth";
import type { RiskReport } from "./RiskRating";
import Skeleton from "./Skeleton";
import { haptic, navigate } from "@/lib/bus";
import { Empty, Sheet, SheetActions } from "./ui";

// IRS limits by year. The next year's come out each November: add a line then.
// 2026: IR-2025-111. 2027: Notice 2026-66, https://www.irs.gov/newsroom/401k-limit-increases-to-25500-for-2027-ira-limit-remains-7500
interface Limits { k401: number; k401CatchUp50: number; k401CatchUp60to63: number; ira: number; iraCatchUp50: number; roth: string }
const LIMITS: Record<number, Limits> = {
  2026: { k401: 24_500, k401CatchUp50: 8_000, k401CatchUp60to63: 11_250, ira: 7_500, iraCatchUp50: 1_100, roth: "$153k to $168k" },
  2027: { k401: 25_500, k401CatchUp50: 8_500, k401CatchUp60to63: 11_750, ira: 7_500, iraCatchUp50: 1_100, roth: "$158k to $173k" },
};
const NEWEST = Math.max(...Object.keys(LIMITS).map(Number));
const k401For = (l: Limits, age: number) => l.k401 + (age >= 60 && age <= 63 ? l.k401CatchUp60to63 : age >= 50 ? l.k401CatchUp50 : 0);
const iraFor = (l: Limits, age: number) => l.ira + (age >= 50 ? l.iraCatchUp50 : 0);

interface Contribution {
  id: number; account: string; plan_type: "401k" | "ira" | "other";
  monthly: number; monthly_match: number; monthly_match_max: number | null;
}

function Card({ icon, title, action, children }: { icon: React.ReactNode; title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="panel">
      <div className="panel-head"><h3 className="panel-title">{icon}{title}</h3>{action}</div>
      <div className="p-4 flex flex-col gap-3">{children}</div>
    </section>
  );
}

function Bar({ pct, color = "var(--color-up)" }: { pct: number; color?: string }) {
  return (
    <div className="h-2 rounded-full bg-edge overflow-hidden">
      <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: color }} />
    </div>
  );
}

/** OCC symbol → expiry Date (AMZN271217C00260000 → 2027-12-17). */
function occExpiry(occ: string): Date | null {
  const m = occ.match(/(\d{2})(\d{2})(\d{2})[CP]\d{8}$/);
  return m ? new Date(2000 + +m[1], +m[2] - 1, +m[3]) : null;
}

export default function WealthChecks() {
  const [rows, setRows] = useState<Contribution[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [risk, setRisk] = useState<RiskReport | null>(null);
  const { holdings, loaded } = useLive();
  const { facts, failed: noFacts, reload } = useFacts();
  const spend = facts?.spending.amount ?? null;
  const [spendDraft, setSpendDraft] = useState("");
  const [editSpend, setEditSpend] = useState(false);
  const age = useAge();

  const load = () => {
    setFailed(false);
    api.get<{ contributions: Contribution[] }>("/api/contributions").then((r) => setRows(r.contributions)).catch(() => setFailed(true));
    api.get<RiskReport>("/api/networth/risk").then(setRisk).catch(() => setFailed(true));
  };
  useEffect(load, []);

  const openSpend = () => { setSpendDraft(spend ? String(Math.round(spend)) : ""); setEditSpend(true); };
  const saveSpend = async () => {
    const v = parseFloat(spendDraft.replace(/[$,]/g, ""));
    await api.put("/api/settings", { monthly_expenses: isNaN(v) ? null : v });
    setEditSpend(false);
    haptic();
    reload();
  };

  // Nothing here says "$0" or "none" until it's known.
  if (failed && !(rows && risk)) return <section className="panel"><Empty retry={load}>Couldn&apos;t load these checks.</Empty></section>;
  if (!rows || !loaded || !risk || (!facts && !noFacts))
    return <div className="lg:columns-2 gap-3 space-y-3" role="status" aria-label="Loading">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-44" />)}</div>;

  // ── Free money (employer match) ──
  const k401s = rows.filter((r) => r.plan_type === "401k");
  const matchKnown = k401s.filter((r) => r.monthly_match_max != null);
  const leftOnTable = matchKnown.reduce((t, r) => t + Math.max(0, (r.monthly_match_max ?? 0) - r.monthly_match), 0) * 12;

  // ── IRS limits (yearly pace = monthly × 12; limits are per person across all plans) ──
  const thisYear = new Date().getFullYear();
  const limitYear = Math.max(2026, Math.min(NEWEST, thisYear));
  const limits = LIMITS[limitYear], next = LIMITS[limitYear + 1];
  const k401Limit = k401For(limits, age), iraLimit = iraFor(limits, age);
  const k401Pace = k401s.reduce((t, r) => t + r.monthly, 0) * 12;
  const iraPace = rows.filter((r) => r.plan_type === "ira").reduce((t, r) => t + r.monthly, 0) * 12;

  // ── Emergency fund ──
  const cash = risk.buckets.find((b) => b.key === "cash")?.value ?? 0;
  const months = spend ? cash / spend : null;

  // ── Option expirations ──
  const now = new Date();
  const options = holdings
    .filter((h) => h.kind === "option")
    .map((h) => {
      const exp = occExpiry(h.symbol);
      return { ...h, exp, days: exp ? Math.ceil((exp.getTime() - now.getTime()) / 86_400_000) : null };
    })
    .sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9));

  return (
    <div className="lg:columns-2 gap-3 [&>*]:break-inside-avoid [&>*]:mb-3">
      <Card icon={<Gift size={14} />} title="Employer match">
        {k401s.length === 0 ? (
          <Empty action={{ label: "Open the Savings plan", onClick: () => navigate({ tab: "wealth", anchor: "sec-plan" }) }}>Add your 401(k) to the Savings plan to see if you get the full employer match.</Empty>
        ) : (
          <>
            <ul className="space-y-2">
              {k401s.map((r) => {
                const max = r.monthly_match_max;
                const full = max != null && r.monthly_match >= max - 0.5;
                return (
                  <li key={r.id} className="text-note">
                    <div className="flex justify-between">
                      <span className="text-txt font-bold">{r.account}</span>
                      <span className="tabular-nums text-dim">
                        {fmtUsd(r.monthly_match * 12)}/yr{max != null && <> of {fmtUsd(max * 12)}</>}
                      </span>
                    </div>
                    {max != null ? (
                      <>
                        <Bar pct={(r.monthly_match / max) * 100} color={full ? "var(--color-cyan)" : "var(--color-amber)"} />
                        <div className={`text-caption mt-0.5 ${full ? "text-cyan" : "text-amber"}`}>
                          {full ? "✓ Getting the full match" : `Leaving ${fmtUsd((max - r.monthly_match) * 12)}/yr of free match unclaimed`}
                        </div>
                      </>
                    ) : (
                      <div className="text-note text-dim">
                        Add the <span className="text-dim">max match</span> to this entry in the Savings plan to check you&apos;re getting all of it.
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {leftOnTable > 0 && (
              <p className="text-caption text-amber">
                {fmtUsd(leftOnTable)} a year of match is unclaimed. An employer match is an instant 50–100% return.
              </p>
            )}
          </>
        )}
      </Card>

      <Card icon={<Landmark size={14} />} title={`${limitYear} contribution limits`}>
        {[
          { name: "401(k)", pace: k401Pace, limit: k401Limit, note: "The match doesn't count toward this." },
          { name: "IRA", pace: iraPace, limit: iraLimit, note: `Roth contributions phase out from ${limits.roth} of income if you file single.` },
        ].map((l) => {
          const room = l.limit - l.pace;
          return (
            <div key={l.name} className="text-body">
              <div className="flex justify-between gap-2 mb-1.5">
                <span className="text-txt font-semibold">{l.name}</span>
                <span className="tabular-nums text-dim">{fmtUsd(l.pace)} of {fmtUsd(l.limit)}/yr</span>
              </div>
              <Bar pct={(l.pace / l.limit) * 100} color={room <= 0 ? "var(--color-cyan)" : "var(--color-up)"} />
              <div className="text-note mt-1.5 text-dim">
                {room <= 0
                  ? <span className="text-cyan">✓ On pace to max it out{room < 0 ? ` (over by ${fmtUsd(-room)}, so check with your plan)` : ""}</span>
                  : <>{fmtUsd(room)} of room left. {fmtUsd(room / 12)} more a month would fill it. {l.note}</>}
              </div>
            </div>
          );
        })}
        {next && (
          <p className="text-body text-txt">
            In {limitYear + 1} the 401(k) limit {k401For(next, age) === k401Limit ? "stays at" : "goes to"} {fmtUsd(k401For(next, age))} and
            the IRA {iraFor(next, age) === iraLimit ? "stays at" : "goes to"} {fmtUsd(iraFor(next, age))}.
          </p>
        )}
        <p className="text-note text-dim">Based on a full year of your Savings plan and the IRS limits for age {age}.</p>
      </Card>

      <Card icon={<LifeBuoy size={14} />} title="Emergency fund" action={spend ? <button className="btn" onClick={openSpend}>Edit</button> : undefined}>
        {months != null ? (
          <>
            <div className="flex items-baseline gap-2">
              <span className="font-display text-[34px] leading-none text-txt">{months.toFixed(1)}</span>
              <span className="text-note text-dim">months covered by {fmtUsd(cash)} in cash</span>
            </div>
            <div className="relative">
              <Bar pct={(months / 6) * 100} color={months >= 3 ? "var(--color-cyan)" : "var(--color-amber)"} />
              <div className="absolute top-0 h-2 w-px bg-txt/60" style={{ left: "50%" }} title="3 months" />
            </div>
            <div className="flex justify-between text-caption text-faint -mt-2">
              <span>0</span><span>3 mo</span><span>6 mo</span>
            </div>
            <p className="text-note text-dim leading-relaxed">
              {facts!.spending.from === "recorded" && <>You spend about {fmtUsd(spend!)} a month, going by {facts!.spending.months === 1 ? "last month" : `your last ${facts!.spending.months} months`}. </>}
              {months >= 6 ? "Fully covered: a job loss or emergency won't force you to sell investments at a bad time."
                : months >= 3 ? `Solid cushion. ${fmtUsd(spend! * 6 - cash)} more gets you to 6 months.`
                : `${fmtUsd(spend! * 3 - cash)} more gets you to 3 months, so you're not forced to sell in a crash.`}
            </p>
          </>
        ) : (
          <Empty action={{ label: "Set monthly spending", onClick: openSpend }}>Tell Aero roughly what you spend in a month to see how long your {fmtUsd(cash)} in cash lasts.</Empty>
        )}
      </Card>

      <Card icon={<CalendarX2 size={14} />} title="Option expirations">
        {options.length === 0 ? (
          <Empty action={{ label: "Add an option", onClick: () => navigate({ tab: "wealth", anchor: "sec-wealth" }) }}>Options you hold show up here with the days they have left.</Empty>
        ) : (
          <>
            <ul className="divide-y divide-edge">
              {options.map((o) => {
                const urgent = o.days != null && o.days < 120;
                const soon = o.days != null && o.days < 365;
                return (
                  <li key={o.symbol} className="flex items-center gap-3 py-2 text-body">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-txt font-semibold">{o.display}</span>
                      <span className="block truncate text-note text-dim">{o.label}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-dim">{o.value != null ? fmtUsd(o.value) : "—"}</span>
                    <span className={`shrink-0 tabular-nums text-note min-w-16 text-right font-semibold ${urgent ? "text-down" : soon ? "text-amber" : "text-cyan"}`}>
                      {o.days != null ? (o.days < 0 ? "expired" : `${o.days} days`) : "—"}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="text-note text-dim">
              Options lose value faster in their last few months.
            </p>
          </>
        )}
      </Card>

      {editSpend && (
        <Sheet title="What you spend in a month" onClose={() => setEditSpend(false)}>
          <form className="sheet-form" onSubmit={(e) => { e.preventDefault(); saveSpend(); }}>
            <label className="field-wrap"><span className="field-label">Monthly spending ($)</span>
              <input autoFocus className="field tabular-nums" inputMode="decimal" autoComplete="off" enterKeyHint="done" placeholder="e.g. 2500"
                     value={spendDraft} onChange={(e) => setSpendDraft(e.target.value)} />
            </label>
            <p className="text-note text-dim leading-snug">A rough number is fine. Leave it empty to go by the spending you record.</p>
            <SheetActions submit="Save" />
          </form>
        </Sheet>
      )}
    </div>
  );
}
