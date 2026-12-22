// All requests go through Next's rewrite proxy (next.config.mjs) to the FastAPI backend.

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
  });
  if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/api/auth/")) {
    window.location.href = "/login"; // session expired or signed out elsewhere
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${res.status}: ${body || res.statusText}`);
  }
  return res.json();
}

// Several cards on one screen want the same numbers, so a read that is already on its way is shared.
// Any save empties the list, before and after, so what you read after saving is never the older answer.
const reading = new Map<string, Promise<unknown>>();

function read<T>(path: string): Promise<T> {
  const going = reading.get(path);
  if (going) return going as Promise<T>;
  const p = request<T>(path).finally(() => { if (reading.get(path) === p) reading.delete(path); });
  reading.set(path, p);
  return p;
}

async function save<T>(path: string, init: RequestInit): Promise<T> {
  reading.clear();
  try { return await request<T>(path, init); } finally { reading.clear(); }
}

export const api = {
  get: <T>(path: string) => read<T>(path),
  post: <T>(path: string, body?: unknown) =>
    save<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body: unknown) =>
    save<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) =>
    save<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  del: <T>(path: string) => save<T>(path, { method: "DELETE" }),
};

export function fmtPrice(n: number | null | undefined): string {
  if (n == null) return "—";
  const a = Math.abs(n);
  if (a >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (a >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (a === 0) return "0.00";
  return n.toLocaleString("en-US", { maximumSignificantDigits: 4, minimumSignificantDigits: 2 });
}

/** A price move without its sign, in cents unless the price itself is under a dollar: "3,757.48", "0.12", "0.0421". */
export const fmtMove = (n: number, price: number | null) => {
  const a = Math.abs(n);
  return a >= 1 || (price ?? 0) >= 1 ? a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : fmtPrice(a);
};

/** Signed percent with a real minus sign, so + and − line up: "+1.2%", "−0.4%". */
export const fmtPct = (n: number, digits = 1) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(digits)}%`;

/** A result in R, the amount risked on the trade: "+1.80R". */
export const fmtR = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(2)}R`;

export function fmtPnl(n: number | null | undefined): string {
  if (n == null) return "—";
  return fmtPct(n, 2);
}

export function timeAgo(iso: string): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (isNaN(then)) return iso;
  const mins = Math.floor((Date.now() - then) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  if (mins < 1440) return `${Math.floor(mins / 60)}h`;
  return `${Math.floor(mins / 1440)}d`;
}

/** "5m ago", or "Just now". */
export const ago = (iso: string) => {
  const t = timeAgo(iso);
  return t === "now" ? "Just now" : `${t} ago`;
};

/** "neurowave" -> "Neurowave", "credit_card" -> "Credit card". For showing stored values as labels. */
export const sentence = (s: string) => {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};
