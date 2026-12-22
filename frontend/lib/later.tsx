"use client";

// Screens you aren't looking at load after the one you are. `later()` wraps a component whose code is
// fetched when it's first shown, or in the background once the app is up (`loadTheRest`), whichever
// comes first. Once fetched it renders straight away, with no placeholder flash.

import { useEffect, useState, type ComponentType } from "react";
import { Empty } from "@/components/ui";
import Skeleton from "@/components/Skeleton";

const queue: (() => Promise<unknown>)[] = [];
const RELOADED = "later-reload";

/** An open app outlives a deploy, and the old files go with it. Loading the page again gets the new ones. */
function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < 60_000) return false;
    sessionStorage.setItem(RELOADED, String(Date.now()));
  } catch { return false; }
  window.location.reload();
  return true;
}

export function later<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  placeholder = "h-72",
): ComponentType<P> {
  let Ready: ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const get = () => (pending ??= load().then(
    (m) => { Ready = m.default; },
    (e) => { pending = null; throw e; },
  ));
  queue.push(get);

  return function Later(props: P) {
    const [, redraw] = useState(0);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Ready || failed) return;
      let alive = true;
      get().then(
        () => { if (alive) redraw((n) => n + 1); },
        () => { if (alive && !(navigator.onLine && reloadOnce())) setFailed(true); },
      );
      return () => { alive = false; };
    }, [failed]);
    if (Ready) return <Ready {...props} />;
    if (failed) return <div className="panel"><Empty retry={() => setFailed(false)}>This part didn&apos;t load. Check your connection.</Empty></div>;
    return <div role="status" aria-label="Loading"><Skeleton className={`rounded-2xl ${placeholder}`} /></div>;
  };
}

/** Fetch every other screen, one at a time, so the first tap on a tab is instant. */
export async function loadTheRest() {
  for (const get of queue) await get().catch(() => { /* tried again when it's opened */ });
}
