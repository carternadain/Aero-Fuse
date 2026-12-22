"use client";

import { useEffect, useRef } from "react";

// The moving artwork behind the sign-in form: folded ridges that echo the peak of the Aero "A",
// with the logo's dot glowing under the summit, and the sheet the form sits on. One WebGL2
// fragment shader draws it all, so the ridges and the sheet always move as one piece.
// Colors come from the --login-* variables in globals.css, so themes and palettes carry through.

/** The colors the shader needs, in the order of its uC array. */
const COLORS = [
  "--color-bg", "--login-sheet",
  "--login-r0a", "--login-r0b", "--login-r1a", "--login-r1b", "--login-r2a", "--login-r2b",
  "--login-r3a", "--login-r3b", "--login-r4a", "--login-r4b", "--login-r5a", "--login-r5b",
  "--login-orb",
];

const VERT = `#version 300 es
in vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uSize;    // canvas, CSS px
uniform float uDpr;
uniform vec2 uArt;     // artwork box, CSS px: its width, and the y where the greeting starts
uniform float uSheet;  // sheet edge: y on phones, x on wide screens
uniform float uWide;
uniform float uOpen;   // 0 = splash, 1 = settled
uniform float uExit;   // 0..1 after signing in
uniform float uTime;
uniform vec2 uTilt;
uniform float uShade;  // how dark the fold shadows are
uniform vec3 uC[${COLORS.length}];
out vec4 o;

// Shadows darken by deepening the color rather than greying it, so amber stays amber.
vec3 shadow(vec3 c, float k) { return mix(c, c * c * .8, clamp(k, 0., 1.)); }
float ease(float x) { x = clamp(x, 0., 1.); return 1. - pow(1. - x, 4.); }

// Height of ridge i at u (0 = left, 1 = right). 1 is the top of the artwork, 0 the greeting.
float ridge(int i, float u) {
  float n = float(i), t = uTime * .16;
  float peak = mix(.70, .67, uWide) - n * .012 + .018 * sin(t + n * .8);
  float x = u - peak;
  float round_ = .10 + n * .022;
  float fall = x < 0. ? 1. : .72;                       // long climb, shorter drop: a chart, not a hill
  float arch = (sqrt(x * x + round_ * round_) - round_) * fall;
  float base  = i == 0 ? .92 : i == 1 ? .765 : i == 2 ? .555 : i == 3 ? .40 : i == 4 ? .265 : .165;
  float slope = i == 0 ? .86 : i == 1 ? .80 : i == 2 ? .62 : i == 3 ? .46 : i == 4 ? .31 : .19;
  float sway = sin(u * 5.2 + n * .55 + t * 1.3) * (.030 - n * .002) + sin(u * 2.3 - n * .7 - t) * .022;
  return base - slope * arch + sway + uTilt.y * (.010 + n * .004);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;
  vec3 col = uC[0];

  // The whole artwork banks in from a steep climb and levels out, like a camera settling.
  float op = ease(uOpen);
  float ang = (1. - op) * -.95 - uExit * .35;
  vec2 c = uArt * vec2(.5, .55);
  vec2 q = p - c;
  q = mat2(cos(ang), sin(ang), -sin(ang), cos(ang)) * q;
  q = q * (1. - uExit * .25) + c;
  float u = q.x / uArt.x + uTilt.x * .012;
  float v = (uArt.y - q.y) / uArt.y;

  for (int i = 0; i < 6; i++) {
    float n = float(i);
    float arrive = ease(uOpen * 1.22 - n * .044);       // nearer ridges arrive a little later
    float d = ridge(i, u) - (1. - arrive) * (1.9 + n * .22) + uExit * uExit * (2.2 - n * .1) - v;
    float px = d / max(length(vec2(dFdx(d), dFdy(d))) * uDpr, 1e-5);

    // the logo's dot, glowing behind the second ridge
    if (i == 2) {
      float peak = mix(.70, .67, uWide);
      float R = clamp(min(uArt.x, uArt.y) * .075, 22., 46.);
      vec2 oc = vec2(peak * uArt.x, uArt.y * (1. - .632)) + vec2(uTilt.x * 5., (1. - arrive) * uArt.y * 1.6);
      float r = length(q - oc);
      float a = arrive * (1. - uExit);
      col = mix(col, uC[14], a * .55 * exp(-max(r - R, 0.) / (R * 1.5)));
      vec3 ball = mix(uC[14], uC[5], .32 * smoothstep(-.4, 1., (q.y - oc.y) / R));
      col = mix(col, ball, a * smoothstep(.7, -.7, r - R));
    }

    col = shadow(col, uShade * exp(-max(-px, 0.) / 24.) * smoothstep(0., .25, arrive));   // shadow on the fold behind
    vec3 a = uC[2 + i * 2], b = uC[3 + i * 2];
    vec3 f = mix(a, b, smoothstep(-.05, 1.05, u + d * .5));
    f = mix(f, a, smoothstep(0., .4, d) * .5);
    f += (b * .28 + .02) * exp(-max(px, 0.) / 9.) * (i == 5 ? .5 : 1.);              // light catching the edge
    col = mix(col, f, smoothstep(-.6, .6, px));
  }

  // The sheet: one soft crest, trimmed by two thin ribbons that taper to nothing.
  float along = uWide > .5 ? p.y / uSize.y : p.x / uSize.x;
  float amp = uWide > .5 ? 46. : 26.;
  float s = along - (uWide > .5 ? .42 : .64) + .02 * sin(uTime * .2);
  float crest = amp * exp(-s * s * 6.) + 5. * sin(along * 5. + uTime * .22);
  float wake = (1. - ease(uOpen * 1.05 - .05)) * 120.;   // ribbons trail out wide while it moves
  float w1 = (uWide > .5 ? 13. : 8.) * (.35 + .65 * sin(along * 3.1 + .2)) + wake * (.4 + .4 * sin(along * 3.14));
  float w2 = w1 + (uWide > .5 ? 10. : 6.) * (.3 + .7 * sin(along * 2.6 + .9)) + wake * .5;
  float e = (uWide > .5 ? p.x : p.y) - uSheet + crest;
  float g = max(length(vec2(dFdx(e), dFdy(e))) * uDpr, 1e-5);
  col = shadow(col, uShade * .8 * exp(-max(-(e + w2) / g, 0.) / 22.));
  col = mix(col, mix(uC[6], uC[9], along), smoothstep(-.6, .6, (e + w2) / g));
  col = mix(col, mix(uC[11], uC[10], along), smoothstep(-.6, .6, (e + w1) / g));
  col = mix(col, uC[1], smoothstep(-.6, .6, e / g));

  col = mix(col, uC[0], smoothstep(.55, 1., uExit));
  // a grain too fine to see, so the dark gradients don't band
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 170.;
  o = vec4(col, 1.);
}`;

/** Resolve CSS variables (including color-mix) to 0..1 RGB by painting them. */
function readColors(host: HTMLElement): Float32Array {
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.appendChild(probe);
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const x = c.getContext("2d", { willReadFrequently: true });
  const out = new Float32Array(COLORS.length * 3);
  COLORS.forEach((name, i) => {
    probe.style.color = `var(${name})`;
    if (!x) return;
    x.fillStyle = getComputedStyle(probe).color;
    x.fillRect(0, 0, 1, 1);
    const d = x.getImageData(0, 0, 1, 1).data;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = d[k] / 255;
  });
  probe.remove();
  return out;
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const prog = gl.createProgram();
  if (!prog) return null;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  if (gl.getProgramParameter(prog, gl.LINK_STATUS)) return prog;
  console.warn("Sign-in artwork is off:", gl.getProgramInfoLog(prog));
  return null;
}

export interface SceneState {
  open: number;    // 0 splash … 1 settled
  exit: number;    // 0 … 1 after signing in
  rise: number;    // how far below its resting place the sheet is, CSS px
  moving: boolean; // draw every frame; otherwise the slow drift runs at half rate
}

/**
 * `tick` advances the page's own animation and returns the state to draw. `sheet` is the form's
 * box and `text` the greeting; the artwork is laid out around wherever they land.
 */
export default function LoginScene({ tick, sheet, text, onUnavailable }: {
  tick: (now: number) => SceneState;
  sheet: React.RefObject<HTMLElement | null>;
  text: React.RefObject<HTMLElement | null>;
  onUnavailable: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ tick, onUnavailable });
  useEffect(() => { live.current = { tick, onUnavailable }; });

  useEffect(() => {
    const cv = ref.current;
    const host = cv?.parentElement;
    if (!cv || !host) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const gl = cv.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
    const prog = gl && link(gl);
    let raf = 0;

    if (!gl || !prog) {
      // No artwork: the page falls back to flat color, and still needs its entrance ticked.
      live.current.onUnavailable();
      const run = (now: number) => { live.current.tick(now); raf = requestAnimationFrame(run); };
      raf = requestAnimationFrame(run);
      return () => cancelAnimationFrame(raf);
    }

    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, "a");
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const at = (n: string) => gl.getUniformLocation(prog, n);
    const U = {
      size: at("uSize"), dpr: at("uDpr"), art: at("uArt"), sheet: at("uSheet"), wide: at("uWide"), open: at("uOpen"),
      exit: at("uExit"), time: at("uTime"), tilt: at("uTilt"), shade: at("uShade"), colors: at("uC"),
    };

    let edge = 0;
    let wide = false;
    let dirty = true;
    const measure = () => {
      const box = host.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(box.width * dpr), h = Math.round(box.height * dpr);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      gl.viewport(0, 0, w, h);
      wide = window.matchMedia("(min-width: 900px)").matches;
      // offset* ignore transforms, so a sheet that is still rising measures at its resting place
      const s = sheet.current, t = text.current;
      edge = s ? (wide ? s.offsetLeft : s.offsetTop) : box.height;
      const textTop = t ? t.offsetTop : box.height / 2;
      gl.uniform2f(U.size, box.width, box.height);
      gl.uniform1f(U.dpr, dpr);
      gl.uniform2f(U.art, wide ? edge : box.width, Math.max(textTop, 120));
      gl.uniform1f(U.wide, wide ? 1 : 0);
      dirty = true;
    };
    const paint = () => {
      gl.uniform3fv(U.colors, readColors(host));
      gl.uniform1f(U.shade, document.documentElement.dataset.theme === "light" ? 0.5 : 0.8);
      dirty = true;
    };
    measure();
    paint();

    // A slight parallax for a mouse; phones just get the drift.
    const aim = { x: 0, y: 0 }, tilt = { x: 0, y: 0 };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      aim.x = (e.clientX / window.innerWidth) * 2 - 1;
      aim.y = 1 - (e.clientY / window.innerHeight) * 2;
    };

    const born = performance.now();
    let last = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const s = live.current.tick(now);
      if (still.matches ? !dirty && !s.moving : !s.moving && now - last < 32) return;
      last = now;
      dirty = false;
      if (!still.matches) {
        tilt.x += (aim.x - tilt.x) * 0.06;
        tilt.y += (aim.y - tilt.y) * 0.06;
      }
      gl.uniform1f(U.open, s.open);
      gl.uniform1f(U.exit, s.exit);
      gl.uniform1f(U.sheet, edge + s.rise);
      gl.uniform1f(U.time, still.matches ? 0 : (now - born) / 1000);
      gl.uniform2f(U.tilt, tilt.x, tilt.y);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    raf = requestAnimationFrame(draw);

    const ro = new ResizeObserver(measure);
    ro.observe(host);
    if (sheet.current) ro.observe(sheet.current);
    if (text.current) ro.observe(text.current);
    const lost = (e: Event) => { e.preventDefault(); live.current.onUnavailable(); };
    cv.addEventListener("webglcontextlost", lost);
    window.addEventListener("pointermove", move);
    window.addEventListener("themechange", paint);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      cv.removeEventListener("webglcontextlost", lost);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("themechange", paint);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    };
  }, [sheet, text]);

  return <canvas ref={ref} className="login-canvas" aria-hidden="true" />;
}
