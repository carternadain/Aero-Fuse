"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Eye, EyeOff, Fingerprint, Loader2, Lock } from "lucide-react";
import LoginScene, { type SceneState } from "@/components/LoginScene";
import { greeting } from "@/lib/greeting";
import { forgetAll } from "@/lib/remember";
import { passkeyName, passkeysSupported, signInWithPasskey, wasCancelled } from "@/lib/passkey";

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });

// Entrance timing, ms. The splash plays once per browser session; after that the screen just settles.
const SPLASH = 1150;
const OPEN = 1700;
const EXIT = 750;
const SEEN = "login-splash-seen";

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const easeOut = (x: number) => 1 - Math.pow(1 - clamp(x), 4);
const easeInOut = (x: number) => { const c = clamp(x); return c < 0.5 ? 8 * c ** 4 : 1 - Math.pow(-2 * c + 2, 4) / 2; };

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
  const [phase, setPhase] = useState<"boot" | "splash" | "open">("boot");
  const [flat, setFlat] = useState(false);        // no WebGL: plain color instead of the artwork
  const root = useRef<HTMLElement>(null);
  const brand = useRef<HTMLDivElement>(null);
  const hello = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Clock for the entrance and exit. A ref, because it changes every frame.
  const clock = useRef({ start: 0, splash: SPLASH, from: 0, exit: 0, settled: false });

  useEffect(() => {
    forgetAll(); // signed out: no balances stay behind on this device
    setNow(new Date());
    const tick = setInterval(() => setNow(new Date()), 15_000);
    if (passkeysSupported()) {
      fetch("/api/auth/passkey/status", { cache: "no-store" }).then((r) => r.json())
        .then((s) => { if (s.registered) setPasskey(passkeyName()); }).catch(() => {});
    }

    let seen = false;
    try { seen = sessionStorage.getItem(SEEN) === "1"; sessionStorage.setItem(SEEN, "1"); } catch { /* private mode */ }
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const c = clock.current;
    c.start = performance.now();
    c.splash = seen || still ? 0 : SPLASH;
    c.from = still ? 1 : seen ? 0.42 : 0;
    setPhase(c.splash ? "splash" : "open");
    const opened = setTimeout(() => setPhase("open"), c.splash);

    // Any key or tap skips the rest of the splash, so it never stands in the way.
    const skip = () => {
      if (performance.now() - c.start < c.splash) { c.splash = performance.now() - c.start; setPhase("open"); }
    };
    window.addEventListener("pointerdown", skip);
    window.addEventListener("keydown", skip);
    // With a real keyboard, be ready to type straight away. On a phone this would throw up the keyboard.
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) field.current?.focus({ preventScroll: true });
    return () => {
      clearInterval(tick);
      clearTimeout(opened);
      window.removeEventListener("pointerdown", skip);
      window.removeEventListener("keydown", skip);
    };
  }, []);

  // One clock moves the artwork, the logo and the sheet together. Written straight to
  // styles, so a frame never re-renders the form.
  const tick = useCallback((t: number): SceneState => {
    const c = clock.current;
    const el = root.current, b = brand.current, s = sheet.current;
    const raw = c.start ? clamp((t - c.start - c.splash) / OPEN) : 0;
    const open = c.from + (1 - c.from) * raw;
    const exit = c.exit ? clamp((t - c.exit) / EXIT) : 0;
    const wide = window.innerWidth >= 900;
    const travel = el && s ? (wide ? el.offsetWidth - s.offsetLeft : el.offsetHeight - s.offsetTop) + 300 : 0; // far enough to clear its trailing ribbons
    const rise = travel * (1 - easeOut((open - 0.1) / 0.9)) + travel * exit * exit;
    if (!c.settled || exit) {
      if (s) s.style.transform = rise > 0.1 ? (wide ? `translateX(${rise}px)` : `translateY(${rise}px)`) : "";
      if (b && el) {
        // the logo starts in the middle of the screen at a larger size and glides to its corner
        const k = 1 - easeInOut(open / 0.62);
        const x = (el.offsetWidth - b.offsetWidth) / 2 - b.offsetLeft;
        const y = (Math.min(el.offsetHeight, window.innerHeight) - b.offsetHeight) / 2 - b.offsetTop;
        b.style.transform = k > 0.0005 ? `translate(${x * k}px, ${y * k}px) scale(${1 + 0.7 * k})` : "";
      }
      c.settled = raw === 1 && c.start > 0;
    }
    return { open, exit, rise, moving: !c.settled || exit > 0 };
  }, []);

  const enter = () => {
    setDone(true);
    // a beat for the check mark, then the ridges sweep up into the app; skipped when motion is reduced
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!still) setTimeout(() => { clock.current.exit = performance.now(); }, 220);
    setTimeout(() => { window.location.href = "/"; }, still ? 0 : 220 + EXIT);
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
    if (!password) { setError("Enter your password."); field.current?.focus(); return; }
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

  return (
    <main ref={root} className="login" data-phase={phase} data-flat={flat || undefined} data-done={done || undefined}>
      <LoginScene tick={tick} sheet={sheet} text={hello} onUnavailable={() => setFlat(true)} />

      {/* The two strokes of the A slide together, the dot drops in, then the name appears. */}
      <div ref={brand} className="login-brand" role="img" aria-label="Aero">
        <svg viewBox="116 106 280 300" width={30} height={32} aria-hidden="true">
          <path className="login-leg login-leg-l" d="M146 376 L256 136" />
          <path className="login-leg login-leg-r" d="M256 136 L366 376" />
          <circle className="login-bead" cx="256" cy="300" r="27" />
        </svg>
        <span className="login-word font-display" aria-hidden="true"><span>Aero</span></span>
      </div>

      <div ref={hello} className="login-hello">
        {/* invisible until the browser knows the time, so nothing shifts */}
        <p className={`text-[14px] font-medium ${now ? "" : "invisible"}`}>{now ? dayFmt.format(now) : "Wednesday, September 30"}</p>
        <h1 className="font-display">{now ? greeting(now.getHours()) : "Welcome back."}</h1>
      </div>

      <form ref={sheet} onSubmit={submit} noValidate className="login-sheet" aria-busy={working}>
        {/* the two shake classes are the same motion under two names: swapping names replays it without remounting (which would drop focus) */}
        <div className={`login-form ${shake === 0 ? "" : shake % 2 ? "login-shake" : "login-shake-b"}`}>
          <h2 className="login-title font-display">Sign in to Aero</h2>

          {passkey && (
            <>
              <button type="button" onClick={usePasskey} disabled={working} className="login-btn login-btn-primary">
                {busy === "passkey" ? <Loader2 size={19} className="animate-spin" aria-hidden="true" /> : <Fingerprint size={19} aria-hidden="true" />}
                {busy === "passkey" ? "Waiting for your device…" : `Sign in with ${passkey}`}
              </button>
              <p className="my-4 text-center text-[13px] text-dim">or use your password</p>
            </>
          )}

          <div className="login-field">
            <input
              id="login-password"
              ref={field}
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
            <label htmlFor="login-password">Password</label>
            <button type="button" onClick={() => { setShow((s) => !s); field.current?.focus(); }} aria-pressed={show}
                    aria-label="Show password" className="login-eye">
              {show ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
            </button>
          </div>

          {/* one line that is always there, so the form doesn't jump when a message appears */}
          <div className="min-h-[20px] mt-2 mb-2 px-1 text-[13px] leading-[20px]">
            {error ? <p id="login-error" role="alert" className="text-down">{error}</p>
              : caps ? <p id="login-caps" className="text-warn">Caps Lock is on.</p> : null}
          </div>

          <button type="submit" disabled={working} className={`login-btn ${passkey ? "login-btn-quiet" : "login-btn-primary"}`}>
            {done ? <><Check size={19} className="login-pop" aria-hidden="true" />Welcome back</>
              : busy === "password" ? <><Loader2 size={19} className="animate-spin" aria-hidden="true" />Signing in…</>
              : "Sign in"}
          </button>

          <p className="mt-5 flex items-center justify-center gap-1.5 text-[13px] text-dim">
            <Lock size={12} aria-hidden="true" /> Private. Only you can sign in.
          </p>
        </div>
      </form>

      <p className="sr-only" role="status">{done ? "Signed in. Opening Aero." : ""}</p>
    </main>
  );
}
