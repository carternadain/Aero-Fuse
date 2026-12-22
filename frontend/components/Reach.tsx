"use client";

// What a screen does when the server can't be reached. A screen that already loaded stays, under a line
// saying so. One that never did would read as an empty account ("day one", "$0"), so it says what's
// really going on instead. Either way it keeps trying and picks up by itself.

import { Fragment, useEffect, useState } from "react";
import { refreshLive, useLive } from "@/lib/live";

const RETRY_MS = 5_000;

export default function Reach({ keep = false, nested = false, children }: {
  /** this screen can open on what the device last showed (Home) */
  keep?: boolean;
  /** inside another Reach that already shows the line and does the retrying */
  nested?: boolean;
  children: React.ReactNode;
}) {
  const { failed, cached, updatedAt } = useLive();
  const [state, setState] = useState({ ok: false, missed: false, turn: 0 });
  const up = updatedAt > 0 && !failed;

  // Remember whether this screen ever loaded. When it only had old numbers to show, start it again once we're back.
  if (up && !state.ok) setState({ ok: true, missed: false, turn: state.turn + (state.missed ? 1 : 0) });
  if (failed && !state.ok && !state.missed) setState({ ...state, missed: true });

  useEffect(() => {
    if (!failed || nested) return;
    const t = setInterval(refreshLive, RETRY_MS);
    return () => clearInterval(t);
  }, [failed, nested]);

  if (failed && !state.ok && !(keep && cached)) {
    return (
      <div role="alert" className={nested ? "py-6" : "pt-10 sm:pt-20"}>
        <p className="font-display text-[28px] sm:text-[34px] leading-tight text-txt text-balance">Can&apos;t reach Aero right now.</p>
        <p className="mt-2 max-w-md text-head text-dim text-pretty">This is a connection problem, not an empty account. The screen comes back by itself once the connection does.</p>
        <button type="button" className="btn mt-5" onClick={() => refreshLive()}>Try now</button>
      </div>
    );
  }
  return (
    <>
      {failed && !nested && (
        <div role="alert" className="panel px-4 py-3 text-body text-txt">
          Can&apos;t reach the server. What you see may be out of date. Trying again every few seconds.
        </div>
      )}
      <Fragment key={state.turn}>{children}</Fragment>
    </>
  );
}
