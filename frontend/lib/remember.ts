"use client";

// What Home last showed, kept on this device so it opens on those numbers instead of empty
// boxes while the current ones load. The sign-in page clears it, so it never outlives a session
// or crosses between the demo and the real account.

const PREFIX = "aero-last:";
const KEEP_MS = 3 * 86_400_000; // older than this, a placeholder is more honest than the old numbers

export function recall<T>(name: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const hit = JSON.parse(localStorage.getItem(PREFIX + name) ?? "null") as { t: number; v: T } | null;
    return hit && Date.now() - hit.t < KEEP_MS ? hit.v : null;
  } catch { return null; }
}

export function remember(name: string, v: unknown) {
  try { localStorage.setItem(PREFIX + name, JSON.stringify({ t: Date.now(), v })); } catch { /* full or private mode */ }
}

export function forgetAll() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
  } catch { /* private mode */ }
}
