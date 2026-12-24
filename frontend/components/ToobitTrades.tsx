"use client";

// Toobit futures: what every closed position made or lost, by month, day and coin, plus the
// year's tax file. Positions come from an imported history file and a read-only API key that
// syncs every 4 hours (backend/toobit.py).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { CandlestickChart, FileDown, KeyRound, RefreshCw, Upload } from "lucide-react";
import { api } from "@/lib/api";
import { haptic } from "@/lib/bus";
import { isHidden, MASK } from "@/lib/privacy";
import InfoTip from "./InfoTip";
import Select from "./Select";
import Skeleton from "./Skeleton";
import TradeSizer from "./TradeSizer";
import StatTile, { StatRow } from "./StatTile";
import { askConfirm } from "./DialogHost";
import { Empty, Seg, Sheet, SheetActions } from "./ui";

interface Summary {
  count: number; wins: number; losses: number; win_rate: number | null; gross: number; fees: number; funding: number;
  net: number; avg_win: number | null; avg_loss: number | null; best: number | null; worst: number | null;
  liquidations: number; liquidation_net: number; volume: number;
}
interface Position {
  id: number; market: string; symbol: string; side: "long" | "short"; leverage: number | null; margin_type: string;
  qty: number | null; open_avg: number | null; close_avg: number | null; liquidated: number;
  opened: string; closed: string; gross: number; fees: number; funding: number; net: number;
}
interface Sync {
  connected: boolean; key_hint?: string; created?: string; expires?: string; days_left?: number;
  last_sync?: string | null; last_error?: string | null;
}
interface Report {
  year: number; years: number[]; summary: Summary;
  months: { month: string; net: number; count: number; fees: number }[];
  days: { date: string; net: number; count: number }[];
  coins: { symbol: string; count: number; net: number; fees: number; win_rate: number }[];
  positions: Position[]; total_positions: number; sync: Sync;
}

type Pane = "days" | "coins" | "trades";

/** Dollars with a real minus sign, cents under $1,000. */
function usd(n: number | null | undefined, sign = false): string {
  if (n == null) return "—";
  if (isHidden()) return MASK;
  const a = Math.abs(n);
  const s = a >= 1000 ? Math.round(a).toLocaleString("en-US") : a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "−" : sign && n > 0 ? "+" : ""}$${s}`;
}
const tone = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : undefined);
const toneText = (n: number) => (n > 0 ? "text-up" : n < 0 ? "text-down" : "text-txt");
const coin = (s: string) => s.replace(/(USDT|USDC)$/, "");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });
const when = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function ToobitTrades() {
  const [year, setYear] = useState<number | null>(null);
  const [limit, setLimit] = useState(60);
  const [d, setD] = useState<Report | null>(null);
  const [err, setErr] = useState(false);
  const [pane, setPane] = useState<Pane>("days");
  const [keyOpen, setKeyOpen] = useState(false);

  const load = useCallback((y: number | null, n: number) => {
    api.get<Report>(`/api/toobit?limit=${n}${y ? `&year=${y}` : ""}`).then((r) => { setD(r); setErr(false); }).catch(() => setErr(true));
  }, []);
  useEffect(() => { load(year, limit); }, [year, limit, load]);
  const refresh = () => load(year, limit);

  if (!d) {
    return err
      ? <div className="panel"><Empty retry={() => { setErr(false); refresh(); }}>Couldn&apos;t load your Toobit trades.</Empty></div>
      : <div className="space-y-3"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;
  }
  const s = d.summary;
  const empty = d.total_positions === 0 && d.years.length <= 1;

  return (
    <div className="space-y-3">
      <TradeSizer />
      {empty ? (
        <section className="panel">
          <Empty>No Toobit trades yet. Import your position history below, or connect a read-only key to bring them in.</Empty>
        </section>
      ) : (
        <>
          <section className="panel overflow-hidden">
            <div className="panel-head">
              <div className="min-w-0">
                <h3 className="panel-title"><CandlestickChart size={14} />Toobit futures in {d.year}</h3>
                <p className="text-note text-dim pl-[31px] tabular-nums">
                  {s.count.toLocaleString()} closed {s.count === 1 ? "position" : "positions"}
                  {s.win_rate != null && ` · ${Math.round(s.win_rate)}% won`}
                </p>
              </div>
              <div className="flex items-center gap-1">
                {d.years.length > 1 && (
                  <Select className="field !w-auto min-h-10" aria-label="Year" value={d.year} onChange={(v) => { setYear(+v); setLimit(60); }}>
                    {d.years.map((y) => <option key={y} value={y}>{y}</option>)}
                  </Select>
                )}
                <InfoTip topic="Toobit P&L">
                  <p>Closed positions only, in dollars (USDT and USDC count 1:1). Each result already has its opening and closing fees and funding taken out, the same way Toobit shows realized P&amp;L. Days are in Phoenix time.</p>
                </InfoTip>
              </div>
            </div>
            <div className="px-4 pt-3 pb-3">
              <div className="text-note text-dim">Net result</div>
              <div className={`text-[34px] leading-none mt-1 font-bold font-display tabular-nums ${toneText(s.net)}`}>{usd(s.net, true)}</div>
            </div>
            <StatRow className="sm:grid-cols-3 !border-b-0 border-t border-edge">
              <StatTile label="From trading" value={usd(s.gross, true)} tone={tone(s.gross)} />
              <StatTile label="Fees" value={usd(s.fees)} tone={tone(s.fees)} />
              <StatTile label="Funding" value={usd(s.funding, true)} tone={tone(s.funding)} />
            </StatRow>
            {(s.liquidations > 0 || s.best != null) && (
              <p className="px-4 py-2.5 border-t border-edge text-note text-dim tabular-nums text-pretty">
                {s.best != null && <>Best {usd(s.best, true)} · worst {usd(s.worst)}</>}
                {s.liquidations > 0 && <>{s.best != null && " · "}<span className="text-down whitespace-nowrap">{s.liquidations} liquidated, {usd(s.liquidation_net)}</span></>}
              </p>
            )}
          </section>

          <MonthChart months={d.months} />

          <Seg className="max-w-md" label="Toobit details" value={pane} onChange={setPane}
               options={[["days", "Days"], ["coins", "Coins"], ["trades", "Trades"]] as const} />
          {pane === "days" && <DayGrid year={d.year} days={d.days} />}
          {pane === "coins" && <Coins coins={d.coins} />}
          {pane === "trades" && (
            <Trades positions={d.positions} total={d.total_positions} more={() => setLimit((n) => n + 100)} />
          )}

          <TaxFile year={d.year} count={s.count} />
        </>
      )}

      <Connect sync={d.sync} onKey={() => setKeyOpen(true)} onChanged={refresh} />
      {keyOpen && <KeySheet onDone={(changed) => { setKeyOpen(false); if (changed) refresh(); }} />}
    </div>
  );
}

// ── month bars ──

function MonthChart({ months }: { months: Report["months"] }) {
  const data = months.map((m) => ({ ...m, label: MONTHS[+m.month.slice(5) - 1] }));
  const traded = data.filter((m) => m.count);
  if (!traded.length) return null;
  const best = traded.reduce((a, m) => (m.net > a.net ? m : a)), worst = traded.reduce((a, m) => (m.net < a.net ? m : a));
  return (
    <section className="panel">
      <div className="panel-head"><h3 className="panel-title">By month</h3></div>
      <div className="h-[160px] px-2 pt-2 pb-3" role="img"
           aria-label={`Net result by month: ${traded.map((m) => `${m.label} ${usd(m.net, true)}`).join(", ")}`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, bottom: 0, left: 0, right: 0 }}>
            <XAxis dataKey="label" tickLine={false} axisLine={false} interval={0}
                   tick={{ fill: "var(--color-faint)", fontSize: 11 }} tickFormatter={(l: string) => l.slice(0, 1)} />
            <ReferenceLine y={0} stroke="var(--color-edge2)" />
            <Tooltip cursor={{ fill: "var(--color-panel2)" }}
                     contentStyle={{ background: "var(--color-panel)", border: "1px solid var(--color-edge2)", borderRadius: 8, fontSize: 12 }}
                     labelStyle={{ color: "var(--color-dim)" }}
                     formatter={(v, _n, p) => [`${usd(Number(v), true)} · ${p.payload.count} closed · fees ${usd(p.payload.fees)}`, "Net"]} />
            <Bar dataKey="net" radius={4} maxBarSize={28} isAnimationActive={false}>
              {data.map((m) => <Cell key={m.month} fill={m.net >= 0 ? "var(--color-up)" : "var(--color-down)"} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {traded.length > 1 && (
        <p className="px-4 py-2.5 border-t border-edge text-note text-dim tabular-nums">
          Best {MONTH_NAMES[+best.month.slice(5) - 1]} {usd(best.net, true)} · worst {MONTH_NAMES[+worst.month.slice(5) - 1]} {usd(worst.net, true)}
        </p>
      )}
    </section>
  );
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// ── day squares ──

const dkey = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;

function DayGrid({ year, days }: { year: number; days: Report["days"] }) {
  const [pick, setPick] = useState<{ date: string; net: number; count: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const byDay = useMemo(() => Object.fromEntries(days.map((x) => [x.date, x])), [days]);
  const scale = useMemo(() => Math.max(1, ...days.map((x) => Math.abs(x.net))), [days]);
  const cols = useMemo(() => {
    const start = new Date(year, 0, 1);
    start.setDate(start.getDate() - start.getDay());
    const end = new Date(Math.min(new Date(year, 11, 31).getTime(), Date.now()));
    const out: (Date | null)[][] = [];
    for (const x = new Date(start); x <= end; ) {
      const col: (Date | null)[] = [];
      for (let i = 0; i < 7; i++) {
        col.push(x.getFullYear() === year && x <= end ? new Date(x) : null);
        x.setDate(x.getDate() + 1);
      }
      out.push(col);
    }
    return out;
  }, [year]);
  // Open on the latest weeks; earlier ones scroll in from the left.
  useLayoutEffect(() => { const el = scroller.current; if (el) el.scrollLeft = el.scrollWidth; }, [cols]);

  const fill = (net: number) => {
    const k = Math.sqrt(Math.min(1, Math.abs(net) / scale));
    return `color-mix(in srgb, ${net >= 0 ? "var(--color-up)" : "var(--color-down)"} ${Math.round(28 + k * 67)}%, var(--color-panel))`;
  };
  const green = days.filter((x) => x.net > 0).length, red = days.filter((x) => x.net < 0).length;

  return (
    <section className="panel">
      <div className="panel-head">
        <h3 className="panel-title">Days</h3>
        <span className="text-note text-dim tabular-nums" aria-live="polite">
          {pick ? `${shortDay(pick.date)} · ${pick.count} closed · ${usd(pick.net, true)}` : `${green} green, ${red} red`}
        </span>
      </div>
      {/* Tap or hover a square for its day. Every trade is also in the Trades list, which a screen reader can read. */}
      <div ref={scroller} className="flex gap-[3px] overflow-x-auto px-4 py-3" data-noswipe role="img"
           aria-label={`${green} green days and ${red} red days in ${year}`} onPointerLeave={() => setPick(null)}>
        {cols.map((col, w) => (
          <div key={w} className="flex flex-col gap-[3px] shrink-0">
            {col.map((x, i) => {
              if (!x) return <span key={i} className="w-[14px] h-[14px]" />;
              const v = byDay[dkey(x)];
              if (!v) return <span key={i} className="w-[14px] h-[14px] rounded-[3px] bg-panel2" />;
              return (
                <span key={i} className="w-[14px] h-[14px] rounded-[3px] cursor-default" style={{ background: fill(v.net) }}
                      onPointerEnter={() => setPick(v)} onClick={() => setPick(v)} />
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}

// ── coins ──

function Coins({ coins }: { coins: Report["coins"] }) {
  const [order, setOrder] = useState<"worst" | "best">("worst");
  const list = order === "worst" ? coins : [...coins].reverse();
  return (
    <section className="panel">
      <div className="panel-head">
        <h3 className="panel-title">Coins</h3>
        <Seg compact label="Order" value={order} onChange={setOrder} options={[["worst", "Worst first"], ["best", "Best first"]] as const} />
      </div>
      {list.length === 0 ? <Empty>Nothing closed this year.</Empty> : (
        <div className="divide-y divide-edge border-t border-edge">
          {list.map((c) => (
            <div key={c.symbol} className="flex items-center gap-3 px-4 min-h-[52px] py-2">
              <div className="min-w-0 flex-1">
                <div className="text-body font-bold text-txt">{coin(c.symbol)}</div>
                <div className="text-note text-dim tabular-nums">{c.count} closed · {c.win_rate}% won · fees {usd(c.fees)}</div>
              </div>
              <span className={`tabular-nums font-bold ${toneText(c.net)}`}>{usd(c.net, true)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ── trades ──

function Trades({ positions, total, more }: { positions: Position[]; total: number; more: () => void }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h3 className="panel-title">Trades</h3>
        <span className="text-note text-dim tabular-nums">Newest first</span>
      </div>
      {positions.length === 0 ? <Empty>Nothing closed this year.</Empty> : (
        <div className="divide-y divide-edge border-t border-edge">
          {positions.map((p) => (
            <div key={p.id} className="flex items-center gap-3 px-4 min-h-[56px] py-2">
              <div className="min-w-0 flex-1">
                <div className="text-body font-bold text-txt flex items-center gap-1.5 flex-wrap">
                  {coin(p.symbol)}
                  <span className={`text-caption font-semibold rounded px-1 py-px ${p.side === "long" ? "bg-up/15 text-up" : "bg-down/15 text-down"}`}>
                    {p.side === "long" ? "Long" : "Short"}{p.leverage ? ` ${p.leverage}x` : ""}
                  </span>
                  {p.liquidated ? <span className="text-caption font-semibold text-down">Liquidated</span> : null}
                </div>
                <div className="text-note text-dim tabular-nums text-pretty">
                  {when(p.closed)} · fees {usd(p.fees)}{p.funding ? ` · funding ${usd(p.funding, true)}` : ""}
                </div>
              </div>
              <span className={`tabular-nums font-bold ${toneText(p.net)}`}>{usd(p.net, true)}</span>
            </div>
          ))}
        </div>
      )}
      {positions.length < total && (
        <div className="p-3 border-t border-edge">
          <button className="btn w-full" onClick={() => { haptic(); more(); }}>
            Show more <span className="text-dim tabular-nums">({(total - positions.length).toLocaleString()} left)</span>
          </button>
        </div>
      )}
    </section>
  );
}

// ── tax file ──

function TaxFile({ year, count }: { year: number; count: number }) {
  if (!count) return null;
  return (
    <section className="panel">
      <div className="panel-head"><h3 className="panel-title"><FileDown size={14} />{year} tax file</h3></div>
      <div className="px-4 py-3 space-y-3">
        <p className="text-note text-dim text-pretty">
          Every closed position laid out like Form 8949, with a summary on top. Toobit won&apos;t send you a 1099, so this is your record. Hand it to your tax preparer and ask them to confirm how to report crypto futures.
        </p>
        <a href={`/api/toobit/tax.csv?year=${year}`} download className="btn btn-primary btn-lg w-full sm:w-auto">
          <FileDown size={15} aria-hidden /> Download {year} tax file (.csv)
        </a>
        <p className="text-caption text-faint">Your {year} result also counts in Taxes as one line.</p>
      </div>
    </section>
  );
}

// ── connect / import ──

function Connect({ sync, onKey, onChanged }: { sync: Sync; onKey: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState<"" | "sync" | "import">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const syncNow = async () => {
    haptic(); setBusy("sync"); setMsg(null);
    try {
      const r = await api.post<{ added: number }>("/api/toobit/sync");
      setMsg({ ok: true, text: r.added ? `${r.added} new ${r.added === 1 ? "trade" : "trades"} added.` : "Up to date." });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, "Sync failed.") });
      onChanged();
    }
    setBusy("");
  };
  const importFile = async (f: File) => {
    setBusy("import"); setMsg(null);
    try {
      const r = await api.post<{ added: number; skipped: number }>("/api/toobit/import", { csv: await f.text() });
      setMsg({ ok: true, text: `${r.added.toLocaleString()} added${r.skipped ? `, ${r.skipped.toLocaleString()} already saved` : ""}.` });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, "Couldn't read that file.") });
    }
    setBusy("");
    if (file.current) file.current.value = "";
  };
  const remove = async () => {
    if (!(await askConfirm("Remove your Toobit key from Aero? Trades already saved stay."))) return;
    await api.del("/api/toobit/key");
    onChanged();
  };

  const soon = sync.connected && sync.days_left != null && sync.days_left <= 14;
  return (
    <section className="panel">
      <div className="panel-head"><h3 className="panel-title"><KeyRound size={14} />Bring in trades</h3></div>
      <div className="px-4 py-3 space-y-3">
        {sync.connected ? (
          <div className="text-note text-dim space-y-1 tabular-nums">
            <p>Read-only key {sync.key_hint} syncs every 4 hours.
              {sync.last_sync ? ` Last sync ${when(sync.last_sync)}.` : " First sync is running."}</p>
            {sync.last_error && <p className="text-down" role="alert">Last try failed: {sync.last_error}</p>}
            {soon && (
              <p className={sync.days_left! < 0 ? "text-down" : "text-warn"} role="status">
                {sync.days_left! < 0 ? "This key has expired." : `This key expires in ${sync.days_left} day${sync.days_left === 1 ? "" : "s"}.`} Make a new one on Toobit and save it here.
              </p>
            )}
          </div>
        ) : (
          <p className="text-note text-dim text-pretty">
            Save a read-only Toobit API key and new trades come in every 4 hours. Toobit&apos;s API only reaches back 90 days, so import your older history from a file.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {sync.connected && (
            <button className="btn btn-primary" disabled={!!busy} onClick={syncNow}>
              <RefreshCw size={14} aria-hidden className={busy === "sync" ? "animate-spin" : ""} />{busy === "sync" ? "Syncing…" : "Sync now"}
            </button>
          )}
          <button className={`btn ${sync.connected ? "" : "btn-primary"}`} disabled={!!busy} onClick={onKey}>
            <KeyRound size={14} aria-hidden />{sync.connected ? "Replace key" : "Add read-only key"}
          </button>
          <button className="btn" disabled={!!busy} onClick={() => file.current?.click()}>
            <Upload size={14} aria-hidden />{busy === "import" ? "Importing…" : "Import history file"}
          </button>
          {sync.connected && <button className="btn btn-quiet-danger" disabled={!!busy} onClick={remove}>Remove key</button>}
          <input ref={file} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-hidden
                 onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); }} />
        </div>
        {msg && <p role={msg.ok ? "status" : "alert"} className={`text-note ${msg.ok ? "text-up" : "text-down"}`}>{msg.text}</p>}
      </div>
    </section>
  );
}

function errText(e: unknown, fallback: string): string {
  const m = e instanceof Error ? e.message.replace(/^\d+:\s*/, "") : "";
  try { return JSON.parse(m).detail ?? fallback; } catch { return m || fallback; }
}

function KeySheet({ onDone }: { onDone: (changed: boolean) => void }) {
  const [f, setF] = useState({ api_key: "", secret: "", created: new Date().toLocaleDateString("en-CA") });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await api.put("/api/toobit/key", f);
      haptic();
      onDone(true);
    } catch (x) {
      setErr(errText(x, "Couldn't save that key."));
      setBusy(false);
    }
  };
  return (
    <Sheet title="Add a read-only Toobit key" onClose={() => onDone(false)}
           sub="On Toobit, open API Management, create a key with only read access (no trading, no withdrawals), then paste it here.">
      <form onSubmit={save} className="space-y-3">
        <label className="block space-y-1">
          <span className="text-note text-dim">API key</span>
          <input className="field font-mono" autoComplete="off" spellCheck={false} required value={f.api_key}
                 onChange={(e) => setF({ ...f, api_key: e.target.value })} />
        </label>
        <label className="block space-y-1">
          <span className="text-note text-dim">Secret key</span>
          <input className="field font-mono" type="password" autoComplete="off" spellCheck={false} required value={f.secret}
                 onChange={(e) => setF({ ...f, secret: e.target.value })} />
        </label>
        <label className="block space-y-1">
          <span className="text-note text-dim">Day you made it</span>
          <input className="field" type="date" required value={f.created} onChange={(e) => setF({ ...f, created: e.target.value })} />
          <span className="block text-caption text-faint">Toobit keys stop working after 90 days. Aero warns you 2 weeks before.</span>
        </label>
        <SheetActions error={err} submit="Check and save key" busy={busy} busyLabel="Checking with Toobit…" />
      </form>
    </Sheet>
  );
}
