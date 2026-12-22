// Plaid Link: Plaid's own sign-in window for a bank or brokerage. Aero never sees the password;
// it gets a one-time token, and the server swaps that for a key it keeps.

import { api } from "./api";

export interface PlaidAccount {
  account_id: string; item_id: string; name: string; mask: string; type: string; subtype: string;
  target: "holdings" | "balance" | "skip"; label: string; aero_account_id: number | null;
}
export interface PlaidItem {
  item_id: string; institution: string; kind: "invest" | "bank"; created_at: string;
  last_sync: string | null; error: string | null; accounts: PlaidAccount[];
}
export interface PlaidStatus {
  configured: boolean; demo?: boolean; env?: string; used?: number; limit?: number | null;
  items: PlaidItem[]; labels?: string[]; link_js?: string;
  aero_accounts?: { id: number; name: string; kind: "asset" | "liability" }[];
}

interface Handler { open: () => void; exit: () => void; destroy: () => void }
interface PlaidGlobal {
  create: (cfg: {
    token: string;
    onSuccess: (publicToken: string, meta: { institution?: { name?: string; institution_id?: string } | null }) => void;
    onExit: (err: { display_message?: string; error_message?: string } | null) => void;
  }) => Handler;
}

let loading: Promise<PlaidGlobal> | null = null;

function loadScript(src: string): Promise<PlaidGlobal> {
  const w = window as unknown as { Plaid?: PlaidGlobal };
  if (w.Plaid) return Promise.resolve(w.Plaid);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.async = true;
    s.onload = () => (w.Plaid ? resolve(w.Plaid) : reject(new Error("Plaid didn't load")));
    s.onerror = () => { loading = null; reject(new Error("Couldn't load Plaid. Check your connection.")); };
    document.head.appendChild(s);
  });
  return loading;
}

export type LinkResult =
  | { ok: true; status: PlaidStatus }
  | { ok: false; cancelled: boolean; message?: string };

/** Open Plaid's window. A new login, or `itemId` to sign in again to one already linked. */
export async function openLink(kind: "invest" | "bank", linkJs: string, itemId?: string): Promise<LinkResult> {
  const [{ link_token }, Plaid] = await Promise.all([
    api.post<{ link_token: string }>("/api/plaid/link-token", { kind, item_id: itemId ?? null }),
    loadScript(linkJs),
  ]);
  return new Promise((resolve) => {
    const h = Plaid.create({
      token: link_token,
      onSuccess: async (public_token, meta) => {
        h.destroy();
        try {
          const status = itemId
            ? await api.post<PlaidStatus>(`/api/plaid/items/${encodeURIComponent(itemId)}/relinked`)
            : await api.post<PlaidStatus>("/api/plaid/exchange", {
                public_token, kind, institution: meta.institution?.name ?? "", institution_id: meta.institution?.institution_id ?? "",
              });
          resolve({ ok: true, status });
        } catch (e) {
          resolve({ ok: false, cancelled: false, message: plaidMessage(e) });
        }
      },
      onExit: (err) => {
        h.destroy();
        resolve({ ok: false, cancelled: !err, message: err?.display_message || err?.error_message });
      },
    });
    h.open();
  });
}

/** A readable line from an api error ("502: {"detail":{"code":..,"message":..}}"). */
export function plaidMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const body = raw.replace(/^\d+:\s*/, "");
  try {
    const d = JSON.parse(body).detail;
    if (typeof d === "string") return d;
    if (d?.message) return d.message;
  } catch { /* not JSON */ }
  return "Something went wrong talking to Plaid. Try again in a moment.";
}

/** Plaid codes that mean "sign in to the bank again". */
export const needsSignIn = (code: string | null | undefined) =>
  !!code && /ITEM_LOGIN_REQUIRED|PENDING_EXPIRATION|PENDING_DISCONNECT|USER_PERMISSION_REVOKED|INVALID_CREDENTIALS|MFA/.test(code);
