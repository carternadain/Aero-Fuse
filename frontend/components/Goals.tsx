"use client";

import { useEffect, useState } from "react";
import { ChevronRight, Flag, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { haptic, navigate } from "@/lib/bus";
import { parseAmount } from "./AutoInvest";
import { fmtCents, isHidden } from "@/lib/privacy";
import Skeleton from "./Skeleton";
import Select from "./Select";
import { Empty, FieldError, Sheet, SheetActions } from "./ui";

interface Goal {
  id: string; name: string; target: number; date: string | null; metric: "net_worth" | "invested" | "cash";
  current: number; pct: number; months_left: number | null;
  at_date_flat: number | null; at_date_growth: number | null; monthly_needed: number | null;
  eta_months: number | null; eta_date: string | null; on_pace: boolean | null; assumed_growth: number;
  account_id?: number | null;
}

const METRIC: Record<Goal["metric"], string> = { net_worth: "Net worth", invested: "Invested", cash: "Cash" };
const whole = (n: number) => fmtCents(n).replace(/\.\d\d$/, "");
const monthYear = (d: string) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", year: "numeric" });

function Ring({ pct, size = 64, tone }: { pct: number; size?: number; tone: string }) {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} className="-rotate-90 shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-edge)" strokeWidth={6} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={tone} strokeWidth={6} strokeLinecap="round"
              strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(100, pct) / 100)}
              style={{ transition: "stroke-dashoffset 0.8s cubic-bezier(0.2,0.7,0.2,1)" }} />
    </svg>
  );
}

interface AssetAcct { id: number; name: string }

function Form({ g, accounts, onDone }: { g?: Partial<Goal>; accounts: AssetAcct[]; onDone: (rows?: Goal[]) => void }) {
  const [f, setF] = useState({
    name: g?.name ?? "", target: g?.target ? String(g.target) : "", date: g?.date ?? "",
    metric: g?.metric ?? "net_worth", account: g?.account_id != null ? String(g.account_id) : "",
  });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const target = parseAmount(f.target);
  const errs = {
    name: f.name.trim() ? null : "Give your goal a name, like $100k club.",
    target: target.error?.replace("Enter an amount, like $200.", "Enter a target, like $100,000.") ?? null,
  };
  const show = (k: keyof typeof errs) => (tried ? errs[k] : null);

  const save = async (ev?: React.FormEvent) => {
    ev?.preventDefault();
    if (busy) return;
    setTried(true); setErr(null);
    if (errs.name || errs.target) return;
    setBusy(true);
    try {
      const r = await api.post<{ goals: Goal[] }>("/api/goals", {
        id: g?.id, name: f.name.trim(), target: target.value, date: f.date || null, metric: f.metric,
        account_id: f.account ? Number(f.account) : null,
      });
      haptic();
      onDone(r.goals);
    } catch (x) {
      setErr(`Couldn't save. ${String(x instanceof Error ? x.message : x).replace(/^\d+:\s*/, "").replace(/^\{"detail":"(.*)"\}$/, "$1")}`);
      setBusy(false);
    }
  };
  const del = async () => {
    setBusy(true); setErr(null);
    try { onDone((await api.del<{ goals: Goal[] }>(`/api/goals/${g!.id}`)).goals); haptic(); }
    catch { setErr("Couldn't delete that goal. Try again."); setBusy(false); }
  };
  const tracked = !!f.account;
  const known = accounts.some((a) => String(a.id) === f.account);
  return (
    <Sheet title={g ? "Edit goal" : "New goal"} onClose={() => onDone()}>
    <form noValidate onSubmit={save} className="sheet-form">
      <div className="field-wrap">
        <label htmlFor="goal-name" className="field-label">Goal name</label>
        <input id="goal-name" className="field" placeholder="e.g. $100k club" autoComplete="off" enterKeyHint="next" value={f.name}
               aria-invalid={!!show("name")} aria-describedby={show("name") ? "goal-name-err" : undefined}
               onChange={(e) => setF({ ...f, name: e.target.value })} />
        <FieldError id="goal-name-err" msg={show("name")} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
        <div className="field-wrap">
          <label htmlFor="goal-target" className="field-label">Target</label>
          <input id="goal-target" className="field tabular-nums" type="text" inputMode="decimal" placeholder="$100,000" autoComplete="off" autoCorrect="off"
                 enterKeyHint="next" value={f.target} aria-invalid={!!show("target")} aria-describedby={show("target") ? "goal-target-err" : undefined}
                 onChange={(e) => setF({ ...f, target: e.target.value })} />
          <FieldError id="goal-target-err" msg={show("target")} />
        </div>
        <label className="field-wrap"><span className="field-label">Target date (optional)</span>
          <input className="field tabular-nums" type="date" enterKeyHint="done" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
      </div>
      <label className="field-wrap"><span className="field-label">Measured by</span>
        <Select className="field" value={f.metric} disabled={tracked} onChange={(v) => setF({ ...f, metric: v as Goal["metric"] })}>
          {Object.entries(METRIC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select></label>
      {(accounts.length > 0 || tracked) && (
        <label className="field-wrap"><span className="field-label">Track an account</span>
          <Select className="field" value={f.account} onChange={(v) => setF({ ...f, account: v })}>
            <option value="">None, use the measure above</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            {tracked && !known && <option value={f.account}>Linked account</option>}
          </Select>
          <span className="text-note text-dim leading-snug mt-0.5">
            {tracked ? "Progress is this account's balance." : "Optional. Progress follows one account's balance, like a house fund."}
          </span>
        </label>
      )}
      <SheetActions error={err} busy={busy} submit={g ? "Save changes" : "Add goal"}
                    del={g?.id ? { label: "Delete goal", ask: `Delete the goal “${g.name}”?`, run: del } : undefined} />
    </form>
    </Sheet>
  );
}

/** A goal opens its sheet from anywhere on the row; on Home it is just a readout. */
function Row({ onClick, label, children }: { onClick?: () => void; label: string; children: React.ReactNode }) {
  const cls = "block w-full text-left border-t border-edge/50 first:border-t-0";
  return onClick
    ? <button type="button" aria-label={label} onClick={onClick}
              className={`${cls} active:bg-panel2 [@media(hover:hover)]:hover:bg-panel2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan`}>{children}</button>
    : <div className={cls}>{children}</div>;
}

/** Goals with a progress ring and simple pace math from the savings plan. */
export default function Goals({ compact = false }: { compact?: boolean }) {
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [accounts, setAccounts] = useState<AssetAcct[]>([]);

  const [failed, setFailed] = useState(false);
  const load = () => { setFailed(false); api.get<{ goals: Goal[] }>("/api/goals").then((r) => setGoals(r.goals)).catch(() => setFailed(true)); };
  useEffect(load, []);
  useEffect(() => {
    api.get<{ accounts: { id: number; name: string; kind: string }[] }>("/api/accounts") // compact (Home) still needs names for the row label
      .then((r) => setAccounts((r.accounts ?? []).filter((a) => a.kind === "asset").map((a) => ({ id: a.id, name: a.name }))))
      .catch(() => {});
  }, []);

  const done = (rows?: Goal[]) => { if (rows) setGoals(rows); setEditing(null); };
  const acctName = (id?: number | null) => (id == null ? null : accounts.find((a) => a.id === id)?.name ?? "Linked account");

  const shown = compact ? (goals ?? []).slice(0, 2) : goals ?? [];

  return (
    <section className="panel">
      <div className="panel-head">
        {/* Home has no section heading above this card, so it keeps its title there */}
        {compact ? <span className="panel-title"><Flag size={14} />Goals</span>
          : <span className="panel-title"><Flag size={14} />Your goals</span>}
        {compact ? (
          <button className="btn" onClick={() => navigate({ tab: "wealth", anchor: "sec-goals" })}>Manage</button>
        ) : (
          <button className="btn btn-primary btn-icon" onClick={() => setEditing("new")} aria-label="Add a goal"><Plus size={16} /></button>
        )}
      </div>
      {!goals && failed ? (
        <Empty retry={load}>Couldn&apos;t load your goals.</Empty>
      ) : !goals ? (
        <div className="p-3"><Skeleton className="h-16" /></div>
      ) : !goals.length ? (
        <Empty action={{ label: "Add a goal", onClick: () => compact ? navigate({ tab: "wealth", anchor: "sec-goals" }) : setEditing("new") }}>
          Set a target, like $100k by June 2027, and see whether your plan gets you there on time.
        </Empty>
      ) : (
        <div>
          {shown.map((g) => {
            const tone = g.pct >= 100 ? "var(--color-up)" : g.on_pace === false ? "var(--color-amber)" : "var(--color-cyan)";
            return (
              <Row key={g.id} onClick={compact ? undefined : () => setEditing(g.id)} label={`Edit ${g.name}`}>
                <div className="flex items-center gap-3 px-4 py-3">
                  <div className="relative">
                    <Ring pct={g.pct} tone={tone} size={compact ? 54 : 64} />
                    <span className="absolute inset-0 flex items-center justify-center text-note font-extrabold text-txt tabular-nums">
                      {Math.floor(g.pct)}%
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="min-w-0 text-head font-bold text-txt">{g.name}</span>
                      {g.pct >= 100 ? <span className="text-caption font-bold text-up">Reached</span>
                        : g.on_pace != null && (
                          <span className={`text-caption font-bold px-1.5 py-0.5 rounded ${g.on_pace ? "bg-up/15 text-up" : "bg-amber/15 text-amber"}`}>
                            {g.on_pace ? "On pace" : "Behind"}
                          </span>
                        )}
                    </div>
                    <div className="text-note text-dim tabular-nums">
                      {whole(g.current)} of {whole(g.target)} {g.account_id != null ? ` · ${acctName(g.account_id)}` : g.name.toLowerCase().includes(METRIC[g.metric].toLowerCase()) ? "" : ` · ${METRIC[g.metric]}`}{g.date && ` · by ${monthYear(g.date)}`}
                    </div>
                  </div>
                  {!compact && <ChevronRight size={16} className="shrink-0 text-faint" aria-hidden />}
                </div>
                {!compact && g.pct < 100 && (
                  <p className="px-4 pb-4 -mt-1 text-note text-dim leading-relaxed tabular-nums">
                    {g.at_date_growth != null && g.date
                      ? <>At this pace you&apos;d have about <b className="font-semibold text-txt">{isHidden() ? "•••" : whole(g.at_date_growth)}</b> by then{g.assumed_growth > 0 && <>, with {(g.assumed_growth * 100).toFixed(0)}% growth a year</>}.</>
                      : g.eta_date && <>Your plan gets there around {monthYear(g.eta_date)}.</>}
                    {!g.date && !g.eta_date && <>Nothing is set aside for this each month yet. Add it in Cash under Every month to see a date.</>}
                    {g.date && g.on_pace === false && g.eta_date && <> You&apos;d reach {whole(g.target)} around {monthYear(g.eta_date)}.</>}
                    {g.on_pace === false && g.monthly_needed != null && <> Saving {isHidden() ? "•••" : whole(g.monthly_needed)} a month gets you there on time{g.assumed_growth > 0 && <> even with no growth</>}.</>}
                  </p>
                )}
              </Row>
            );
          })}
        </div>
      )}
      {editing && <Form key={editing} g={goals?.find((g) => g.id === editing)} accounts={accounts} onDone={done} />}
    </section>
  );
}
