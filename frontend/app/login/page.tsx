"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, Eye, EyeOff, Fingerprint, Loader2, Lock, ShieldCheck } from "lucide-react";
import AeroMark from "@/components/AeroMark";
import { passkeyName, passkeysSupported, signInWithPasskey, wasCancelled } from "@/lib/passkey";

function greeting(h: number): string {
  return h < 5 ? "Still up?" : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

// Flowing "market" waves behind the brand: a stacked area chart that never stops moving.
// Each layer is two identical periods side by side, slid left by half its width on a loop,
// so the seam never shows. Decorative only, no numbers.
const PERIOD = 1200;
function wave(base: number, a: [number, number, number], p: [number, number, number]) {
  const pts: string[] = [];
  for (let x = 0; x <= PERIOD * 2; x += 20) {
    const t = (2 * Math.PI * x) / PERIOD;
    const y = base + a[0] * Math.sin(t + p[0]) + a[1] * Math.sin(2 * t + p[1]) + a[2] * Math.sin(3 * t + p[2]);
    pts.push(`${x} ${y.toFixed(1)}`);
  }
  const line = `M${pts.join(" L")}`;
  return { line, area: `${line} L${PERIOD * 2} 400 L0 400 Z` };
}
const WAVES = [
  wave(120, [46, 22, 10], [0.4, 1.9, 0.2]),
  wave(170, [40, 26, 8], [2.2, 0.3, 1.4]),
  wave(220, [52, 16, 12], [4.1, 2.6, 0.9]),
  wave(270, [34, 24, 9], [1.1, 4.4, 2.8]),
];

// The top edge of the sign-in sheet is a rising chart line that ends in a live dot.
const EDGE_LINE = "M0 46 C 50 46, 80 30, 130 34 S 210 46, 255 30 S 330 10, 380 10";
const EDGE_FILL = `${EDGE_LINE} L 400 10 L 400 56 L 0 56 Z`;

export default function Login() {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(0);          // bumps on each failure so the nudge replays
  const [busy, setBusy] = useState<"password" | "passkey" | null>(null);
  const [done, setDone] = useState(false);        // signed in, on the way to the app
  const [passkey, setPasskey] = useState<string | null>(null); // button label once a passkey exists for this site
  const [now, setNow] = useState<Date | null>(null); // time is only known in the browser
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNow(new Date());
    const tick = setInterval(() => setNow(new Date()), 15_000);
    if (passkeysSupported()) {
      fetch("/api/auth/passkey/status", { cache: "no-store" }).then((r) => r.json())
        .then((s) => { if (s.registered) setPasskey(passkeyName()); }).catch(() => {});
    }
    return () => clearInterval(tick);
  }, []);

  const enter = () => {
    setDone(true);
    // a beat for the check mark and the fade to land; skipped when motion is reduced
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => { window.location.href = "/"; }, still ? 0 : 750);
  };
  const fail = (msg: string) => {
    setError(msg);
    setShake((n) => n + 1);
    setBusy(null);
  };

  const usePasskey = async () => {
    setBusy("passkey");
    setError("");
    try {
      await signInWithPasskey();
      enter();
    } catch (e) {
      if (wasCancelled(e)) setBusy(null);
      else fail(e instanceof Error ? e.message : "Sign-in failed");
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy || done) return;
    setBusy("password");
    setError("");
    try {
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (r.ok) { enter(); return; }
      const body = await r.json().catch(() => ({}));
      fail(body.detail || "Sign-in failed");
    } catch {
      fail("Can't reach the server. Check your connection and try again.");
    }
    setPassword("");
    field.current?.focus();
  };

  const working = busy != null || done;
  const hello = now ? greeting(now.getHours()) : "Welcome back.";

  return (
    <main className="login relative flex min-h-dvh flex-col overflow-hidden">
      {/* ── Waves: a flowing stacked area chart in the app's accents ── */}
      <div className="login-waves" aria-hidden="true">
        {WAVES.map((w, i) => (
          <div key={i} className={`login-wave login-wave-${i + 1}`}>
            <svg viewBox={`0 0 ${PERIOD * 2} 400`} preserveAspectRatio="none">
              <defs>
                <linearGradient id={`login-wave-fill-${i}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" className="login-wave-top" />
                  <stop offset="1" className="login-wave-bottom" />
                </linearGradient>
              </defs>
              <path d={w.area} fill={`url(#login-wave-fill-${i})`} />
              <path d={w.line} className="login-wave-line" />
            </svg>
          </div>
        ))}
      </div>

      {/* ── Brand: starts as a splash in the middle, then settles top left ── */}
      <div className="login-brand">
        <div className="login-mark grid place-items-center rounded-[13px] bg-panel text-txt">
          <AeroMark size={20} draw />
        </div>
        <span className="font-display text-[20px] font-semibold tracking-tight">Aero</span>
      </div>

      {/* the waves' room; it takes whatever height the greeting and sheet leave */}
      <div className="min-h-[24dvh] flex-1" />

      {/* ── Greeting, on the hero color ── */}
      <section className="login-col login-rise relative" style={{ animationDelay: "var(--login-d2)" }}>
        <p className="login-soft text-[12.5px] font-medium tabular-nums">
          {/* reserve the width until the browser knows the time, so nothing shifts */}
          <span className={now ? "" : "invisible"}>
            {now ? `${dayFmt.format(now)} · ${timeFmt.format(now)}` : "Wednesday, September 30 · 12:00 PM"}
          </span>
        </p>
        <h1 className="font-display text-[38px] sm:text-[46px] lg:text-[52px] font-semibold leading-[1.02] tracking-[-0.03em] mt-1.5">
          {hello}
        </h1>
        <p className="login-soft text-[15px] mt-2 max-w-[32ch]">Sign in to see where your money stands today.</p>
      </section>

      {/* ── Sign-in sheet: the app's own background, rising in ── */}
      <form onSubmit={submit} className="login-sheet" aria-busy={working}>
        <svg className="login-edge" viewBox="0 0 400 56" preserveAspectRatio="none" aria-hidden="true">
          <path d={EDGE_FILL} className="login-edge-fill" />
        </svg>
        <svg className="login-edge-stroke" viewBox="0 0 400 56" preserveAspectRatio="none" aria-hidden="true">
          <path d={EDGE_LINE} className="login-edge-line" />
        </svg>
        <span className="login-edge-dot" aria-hidden="true" />

        {/* the two shake classes are the same motion under two names: swapping names replays it without remounting (which would drop focus) */}
        <div className={`login-col ${shake === 0 ? "" : shake % 2 ? "login-shake" : "login-shake-b"}`}>
          {passkey && (
            <div className="login-rise" style={{ animationDelay: "var(--login-d3)" }}>
              <button type="button" onClick={usePasskey} disabled={working}
                      className="login-btn login-btn-primary">
                {busy === "passkey" ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Fingerprint size={18} aria-hidden="true" />}
                {busy === "passkey" ? "Waiting for your device…" : `Sign in with ${passkey}`}
              </button>
              <div className="flex items-center gap-3 mt-5 text-[12px] text-faint" aria-hidden="true">
                <span className="flex-1 border-t border-edge" />or use your password<span className="flex-1 border-t border-edge" />
              </div>
            </div>
          )}

          <div className="login-rise" style={{ animationDelay: "var(--login-d3)" }}>
            <label htmlFor="login-password" className="sr-only">Password</label>
            <div className="login-field relative">
              <Lock size={17} className="login-field-icon absolute left-0.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input
                id="login-password"
                ref={field}
                className="w-full min-h-[52px] bg-transparent pl-9 pr-12 text-base text-txt placeholder:text-faint outline-none"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "login-error" : caps ? "login-caps" : undefined}
                type={show ? "text" : "password"}
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                placeholder="Password"
                value={password}
                disabled={done}
                onChange={(e) => { setPassword(e.target.value); if (error) setError(""); }}
                onKeyUp={(e) => setCaps(e.getModifierState?.("CapsLock") ?? false)}
                onBlur={() => setCaps(false)}
              />
              <button type="button" onClick={() => { setShow((s) => !s); field.current?.focus(); }} aria-pressed={show}
                      aria-label={show ? "Hide password" : "Show password"}
                      className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 grid place-items-center rounded-xl text-dim hover:text-txt hover:bg-panel2 transition-colors focus-visible:outline-2 focus-visible:outline-cyan">
                {show ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
              </button>
            </div>

            {/* one line that is always there, so nothing jumps when a message appears */}
            <div className="min-h-[22px] mt-2 text-[12.5px]">
              {error ? <p id="login-error" role="alert" className="text-down">{error}</p>
                : caps ? <p id="login-caps" className="text-warn">Caps Lock is on.</p> : null}
            </div>
          </div>

          <div className="login-rise" style={{ animationDelay: "var(--login-d4)" }}>
            <button type="submit" disabled={working || !password}
                    className={`login-btn mt-2 ${passkey ? "login-btn-quiet" : "login-btn-primary"}`}>
              {done ? <><Check size={18} className="login-pop" aria-hidden="true" />Welcome back</>
                : busy === "password" ? <><Loader2 size={18} className="animate-spin" aria-hidden="true" />Signing in…</>
                : <>Sign in<ArrowRight size={17} className="login-arrow" aria-hidden="true" /></>}
            </button>

            <p className="mt-6 flex items-center justify-center gap-1.5 text-[12px] text-faint">
              <ShieldCheck size={13} className="text-up" aria-hidden="true" /> Private. Only you can sign in here.
            </p>
          </div>
        </div>
      </form>

      {/* Signed in: the app's background rises over everything with the mark in the middle, then the app opens. */}
      <div className={`login-exit ${done ? "is-on" : ""}`} aria-hidden="true">
        <div className="login-exit-mark grid place-items-center w-16 h-16 rounded-[20px] bg-panel border border-edge2/70 text-txt">
          <AeroMark size={30} />
        </div>
      </div>
      <p className="sr-only" role="status">{done ? "Signed in. Opening Aero." : ""}</p>
    </main>
  );
}
