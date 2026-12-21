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

// Silk: two ribbons, each a fan of thin chart lines strung between two curves that cross,
// so the ribbon twists as it flows. Each curve repeats every PERIOD units and the drawing is
// two periods wide, slid left by half its width on a loop, so the seam never shows.
// Decorative only, no numbers.
const PERIOD = 1200;
type Curve = { base: number; a: [number, number, number]; p: [number, number, number] };
const at = (c: Curve, x: number) => {
  const t = (2 * Math.PI * x) / PERIOD;
  return c.base + c.a[0] * Math.sin(t + c.p[0]) + c.a[1] * Math.sin(2 * t + c.p[1]) + c.a[2] * Math.sin(3 * t + c.p[2]);
};
function ribbon(lines: number, top: Curve, bottom: Curve) {
  return Array.from({ length: lines }, (_, k) => {
    const f = k / (lines - 1);
    const pts: string[] = [];
    for (let x = 0; x <= PERIOD * 2; x += 24) pts.push(`${x} ${(at(top, x) * (1 - f) + at(bottom, x) * f).toFixed(1)}`);
    // brightest through the middle of the ribbon, fading toward its edges
    return { d: `M${pts.join(" L")}`, o: +(0.12 + 0.6 * Math.sin(Math.PI * f) ** 1.5).toFixed(2) };
  });
}
const SILK = [
  ribbon(26, { base: 150, a: [70, 22, 6], p: [0.3, 1.2, 0.4] }, { base: 210, a: [-56, 18, 10], p: [0.9, 2.8, 1.6] }),
  ribbon(18, { base: 250, a: [40, -26, 8], p: [2.4, 0.6, 2.1] }, { base: 270, a: [-48, 14, -6], p: [1.6, 3.4, 0.2] }),
];

// The top edge of the sign-in sheet (phones) is a rising chart line that ends in a live dot.
const EDGE_LINE = "M0 46 C 50 46, 80 30, 130 34 S 210 46, 255 30 S 320 12, 360 12";
const EDGE_FILL = `${EDGE_LINE} C 375 12, 390 13, 400 14 L 400 56 L 0 56 Z`;

// The full intro (the mark drawing itself, then settling) plays once per browser session;
// after that the screen simply fades up. Runs before first paint, so nothing flickers.
const INTRO_ONCE = `try{if(!sessionStorage.getItem("aero-intro")){document.documentElement.dataset.loginIntro="1";sessionStorage.setItem("aero-intro","1")}}catch(e){}`;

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
    // a keyboard is there anyway on desktop, so be ready to type; on phones the keyboard would cover the screen
    if (window.matchMedia("(pointer: fine)").matches) field.current?.focus({ preventScroll: true });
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
    if (busy || done) return;
    if (!password) { field.current?.focus(); return; }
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
      <script dangerouslySetInnerHTML={{ __html: INTRO_ONCE }} />

      {/* ── Silk: luminous chart lines flowing behind everything ── */}
      <div className="login-glow" aria-hidden="true" />
      <div className="login-silk" aria-hidden="true">
        {SILK.map((lines, i) => (
          <div key={i} className={`login-ribbon login-ribbon-${i + 1}`}>
            <svg viewBox={`0 0 ${PERIOD * 2} 400`} preserveAspectRatio="none">
              <defs>
                {/* repeats every half of the drawing, so the color loops with the motion */}
                <linearGradient id={`login-silk-${i}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={PERIOD * 2} y2="0">
                  {[0, 0.25, 0.5, 0.75, 1].map((o, j) => <stop key={o} offset={o} className={j % 2 ? "login-silk-b" : "login-silk-a"} />)}
                </linearGradient>
              </defs>
              <g stroke={`url(#login-silk-${i})`} className="login-silk-lines">
                {lines.map((l, k) => <path key={k} d={l.d} strokeOpacity={l.o} />)}
              </g>
            </svg>
          </div>
        ))}
      </div>

      {/* ── Brand: on first visit it starts as a splash in the middle, then settles top left ── */}
      <div className="login-brand">
        <div className="login-mark grid place-items-center rounded-[13px] bg-panel text-txt">
          <AeroMark size={20} draw />
        </div>
        <span className="font-display text-[20px] font-semibold tracking-tight">Aero</span>
      </div>

      {/* the silk's room; it takes whatever height the greeting and sheet leave */}
      <div className="login-space min-h-[22dvh] flex-1" />

      {/* ── Greeting ── */}
      <section className="login-col login-hero-text login-rise" style={{ animationDelay: "var(--login-d2)" }}>
        <p className="login-soft text-[13px] font-medium tabular-nums">
          {/* reserve the width until the browser knows the time, so nothing shifts */}
          <span className={now ? "" : "invisible"}>
            {now ? `${dayFmt.format(now)} · ${timeFmt.format(now)}` : "Wednesday, September 30 · 12:00 PM"}
          </span>
        </p>
        <h1 className="font-display text-[40px] sm:text-[48px] font-semibold leading-[1.02] tracking-[-0.035em] mt-1.5">
          {hello}
        </h1>
        <p className="login-soft text-[15px] leading-snug mt-2 max-w-[30ch]">Sign in to see where your money stands today.</p>
      </section>

      {/* ── Sign-in sheet: rises from the bottom on phones, floats as a card on larger screens ── */}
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
              <div className="flex items-center gap-3 my-5 text-[12px] text-faint" aria-hidden="true">
                <span className="flex-1 border-t border-edge" />or use your password<span className="flex-1 border-t border-edge" />
              </div>
            </div>
          )}

          <div className="login-rise" style={{ animationDelay: "var(--login-d3)" }}>
            {/* floating label: sits in the field, lifts above the text on focus or once something is typed */}
            <div className="login-field relative">
              <Lock size={17} className="login-field-icon absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input
                id="login-password"
                ref={field}
                className="peer w-full h-[58px] bg-transparent pl-11 pr-14 pt-[18px] text-[16px] text-txt outline-none"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "login-error" : caps ? "login-caps" : undefined}
                type={show ? "text" : "password"}
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                placeholder=" "
                value={password}
                disabled={done}
                onChange={(e) => { setPassword(e.target.value); if (error) setError(""); }}
                onKeyUp={(e) => setCaps(e.getModifierState?.("CapsLock") ?? false)}
                onBlur={() => setCaps(false)}
              />
              <label htmlFor="login-password" className="login-label">Password</label>
              <button type="button" onClick={() => { setShow((s) => !s); field.current?.focus(); }} aria-pressed={show}
                      aria-label={show ? "Hide password" : "Show password"}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-11 h-11 grid place-items-center rounded-xl text-dim hover:text-txt hover:bg-panel2 transition-colors focus-visible:outline-2 focus-visible:outline-cyan">
                {show ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>

            {/* one line that is always there, so nothing jumps when a message appears */}
            <div className="min-h-[22px] mt-2 px-1 text-[12.5px]">
              {error ? <p id="login-error" role="alert" className="text-down">{error}</p>
                : caps ? <p id="login-caps" className="text-warn">Caps Lock is on.</p> : null}
            </div>
          </div>

          <div className="login-rise" style={{ animationDelay: "var(--login-d4)" }}>
            <button type="submit" disabled={working}
                    className={`login-btn mt-1 ${passkey ? "login-btn-quiet" : "login-btn-primary"} ${done ? "is-done" : ""}`}>
              {done ? <><Check size={18} className="login-pop" aria-hidden="true" />Welcome back</>
                : busy === "password" ? <><Loader2 size={18} className="animate-spin" aria-hidden="true" />Signing in…</>
                : <>Sign in<ArrowRight size={17} className="login-arrow" aria-hidden="true" /></>}
            </button>

            <p className="mt-5 flex items-center justify-center gap-1.5 text-[12px] text-faint">
              <ShieldCheck size={13} className="text-up" aria-hidden="true" /> Private. Only you can sign in here.
            </p>
          </div>
        </div>
      </form>
      <div className="login-space-b" aria-hidden="true" />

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
