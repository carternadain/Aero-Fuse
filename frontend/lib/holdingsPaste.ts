// Turns pasted brokerage positions into {symbol, qty, cost} rows.
// Accepts Claude's answer to HOLDINGS_REQUEST, a table with a header row (CSV or copied from a
// web page), or plain lines such as "AAPL 25 150.20" or "AAPL,25,150.20". The preview shows what
// was understood before anything is saved.

export interface PastedRow { symbol: string; qty: number; cost: number | null; kind?: "stock" | "crypto" }
export interface PastedList {
  rows: PastedRow[];
  /** From Claude's first line. Only a list that says how long it is can show what was sold. */
  account: string | null;
  expected: number | null;
}

/** What to ask Claude, in a chat that can see Personal Finance. */
export const HOLDINGS_REQUEST = `Use my linked accounts in Personal Finance to list what I hold in Robinhood right now.

Reply with one code block and nothing else inside it, in exactly this format:

AERO | Robinhood | 2 positions
symbol,type,shares,average cost
AAPL,stock,25,150.20
BTC,crypto,0.12,61000

Rules:
- Those rows are examples. List every stock, ETF and crypto position, one per line, and put the real number of lines in the first line.
- Average cost is per share. If you only see a total cost, divide it by the shares. Leave it empty if you don't know it.
- No $ signs and no commas inside numbers. Don't round the shares.
- Leave out cash and options.
- If you can't read the account, or part of it is missing, say so and don't make the block.

Under the block, tell me the date the holdings are from.`;

const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const SYM_HEAD = /^(symbol|ticker|security|instrument|asset|coin)$/;
const QTY_HEAD = /^(quantity|qty|shares|units|amount|balance|holdings?)$/;
const KIND_HEAD = /^(type|kind)$/;
const AERO_LINE = /^AERO\s*\|\s*(.+?)\s*\|\s*(\d+)\s+positions?$/i;
const COST_HEAD = /(average cost|avg\.? cost|avg\.? price|average price|cost basis per share|cost per share|cost\/share|unit cost|purchase price)/;

const num = (s: string): number | null => {
  const t = s.replace(/[$,\s]/g, "");
  if (!/^-?\d*\.?\d+$/.test(t)) return null;
  const n = parseFloat(t);
  return isFinite(n) ? n : null;
};

function cells(line: string): string[] {
  if (line.includes("\t")) return line.split("\t");
  // Words separated by spaces: commas inside a number are thousands separators there.
  if (/\S\s+\S/.test(line.trim()) && !/,\s*[A-Za-z$]|[A-Za-z]\s*,/.test(line)) return line.trim().split(/\s+/);
  return line.split(/[,;]/);
}

export function parseList(text: string): PastedList {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const at = lines.findIndex((l) => AERO_LINE.test(l));
  if (at < 0) return { rows: parsePositions(text), account: null, expected: null };
  const [, account, count] = lines[at].match(AERO_LINE)!;
  const body = lines.slice(at + 1);
  // Copying the whole reply brings the text under the block along; the list ends before it.
  const end = body.findIndex((l) => l === "" || l.startsWith("```"));
  return { rows: parsePositions(body.slice(0, end < 0 ? undefined : end).join("\n")), account, expected: +count };
}

export function parsePositions(text: string): PastedRow[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const head = cells(lines[0]).map((c) => c.trim().toLowerCase().replace(/^"|"$/g, ""));
  const si = head.findIndex((h) => SYM_HEAD.test(h));
  const qi = head.findIndex((h) => QTY_HEAD.test(h));
  const ci = head.findIndex((h) => COST_HEAD.test(h));
  const ki = head.findIndex((h) => KIND_HEAD.test(h));
  const out = new Map<string, PastedRow>();
  const put = (symbol: string, qty: number | null, cost: number | null, type = "") => {
    const kind = /crypto/i.test(type) ? "crypto" as const : /stock|etf|equity|fund/i.test(type) ? "stock" as const : undefined;
    const s = symbol.trim().replace(/^"|"$/g, "").toUpperCase();
    if (!SYMBOL.test(s) || qty == null || qty < 0) return;
    const prev = out.get(s);
    if (prev) { // the same symbol twice (two lots): add them up, weighting the cost
      const total = prev.qty + qty;
      const cst = prev.cost != null && cost != null && total > 0 ? (prev.qty * prev.cost + qty * cost) / total : prev.cost ?? cost;
      out.set(s, { symbol: s, qty: total, cost: cst, kind: prev.kind ?? kind });
    } else out.set(s, { symbol: s, qty, cost: cost != null && cost > 0 ? cost : null, kind });
  };

  if (si >= 0 && qi >= 0) {
    for (const line of lines.slice(1)) {
      const c = cells(line);
      put(c[si] ?? "", num(c[qi] ?? ""), ci >= 0 ? num(c[ci] ?? "") : null, ki >= 0 ? c[ki] : "");
    }
    return [...out.values()];
  }
  for (const line of lines) {
    const c = cells(line).map((x) => x.trim()).filter(Boolean);
    const sym = c.find((x) => SYMBOL.test(x.replace(/^"|"$/g, "").toUpperCase()) && num(x) == null);
    if (!sym) continue;
    const nums = c.filter((x) => x !== sym).map(num).filter((n): n is number => n != null);
    put(sym, nums[0] ?? null, nums[1] ?? null);
  }
  return [...out.values()];
}

/** Weighted average cost after buying `shares` at `price`. */
export function costAfterBuy(qty: number, cost: number | null, shares: number, price: number): number | null {
  if (qty <= 0) return price;
  if (cost == null) return null; // unknown before, so still unknown
  return (qty * cost + shares * price) / (qty + shares);
}

export const CRYPTO = new Set(["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK", "DOT", "LTC", "BNB", "MATIC", "ATOM", "NEAR", "SUI", "UNI", "LIT", "ONDO", "HYPE", "XLM", "USDC", "RENDER", "RSC", "GUSD", "SHIB", "PEPE", "ARB", "OP", "AAVE", "TON", "TRX", "BCH", "HBAR"]);

export interface Held { id: number; symbol: string; kind: "crypto" | "stock" | "option"; qty: number; cost_basis: number | null; label: string }
export type PlanStatus = "new" | "update" | "same" | "twice" | "zero";
export interface PlanRow<H> { p: PastedRow; h: H | null; cost: number | null; costOdd: boolean; elsewhere: string | null; status: PlanStatus }

/** The account a list most likely belongs to: its name if you use it, else where most of its symbols are. */
export function guessAccount(list: PastedList, held: Held[]): string {
  const named = list.account?.toLowerCase();
  const labels = [...new Set(held.map((h) => h.label))];
  const byName = named && labels.find((l) => l && (l.toLowerCase().includes(named) || named.includes(l.toLowerCase())));
  if (byName) return byName;
  const syms = new Set(list.rows.map((r) => r.symbol));
  let best = list.account ?? "", most = 0;
  for (const l of labels) {
    const n = held.filter((h) => h.label === l && h.kind !== "option" && syms.has(h.symbol.toUpperCase())).length;
    if (n > most) { best = l; most = n; }
  }
  return best;
}

/** Compare a list with what one account holds now. */
export function planImport<H extends Held>(list: PastedList, held: H[], account: string): { rows: PlanRow<H>[]; missing: H[] } {
  const mine = held.filter((h) => h.kind !== "option" && h.label === account);
  const rows = list.rows.map((p): PlanRow<H> => {
    const match = mine.filter((h) => h.symbol.toUpperCase() === p.symbol && (!p.kind || h.kind === p.kind));
    const h = match.length === 1 ? match[0] : null;
    const old = h?.cost_basis ?? null;
    // A total cost in the average column would wreck gains, so keep the old cost when it looks like one.
    const costOdd = p.cost != null && old != null && Math.abs(p.cost / old - 1) > 0.5 && Math.abs(p.cost / p.qty / old - 1) < 0.1;
    const cost = costOdd ? null : p.cost;
    const same = h != null && Math.abs(h.qty - p.qty) < 1e-9 && (cost == null || Math.abs((old ?? -1) - cost) < 1e-9);
    const other = h ? undefined : held.find((x) => x.kind !== "option" && x.label !== account && x.symbol.toUpperCase() === p.symbol);
    return { p, h, cost, costOdd, elsewhere: other ? other.label || "Other holdings" : null,
             status: match.length > 1 ? "twice" : !(p.qty > 0) ? "zero" : !h ? "new" : same ? "same" : "update" };
  });
  const syms = new Set(list.rows.map((r) => r.symbol));
  return { rows, missing: mine.filter((h) => !syms.has(h.symbol.toUpperCase())) };
}
