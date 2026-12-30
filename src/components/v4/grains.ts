/**
 * Grains (the drawing Ot and Brais chose on 30 Dec for Mamoru Strategies), told as the landing's story.
 * A thousand grains are the whole balance, always the same thousand: only their order and colour change. They sit the way
 * seeds do in a flower head (golden angle) and every grain takes the same area, so 700 and 300 are exactly 70 % and 30 %.
 * Interest is extra grains, born in the middle, that push the rest out.
 */
export type Mode = "deposit" | "allocate" | "adapt" | "around";

const N = 1000;
const EXTRA = 36;
const GA = Math.PI * (3 - Math.sqrt(5));
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const ramp = (v: number, a: number, b: number) => {
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const seed = (i: number, k = 1) => (((Math.sin(i * 12.9898 * k + 78.233) * 43758.5453) % 1) + 1) % 1;

type RGB = readonly [number, number, number];
const IDLE: RGB = [181, 162, 116]; // dollars that are not in a strategy yet
const VAULT: RGB = [47, 93, 80];
const BITCOIN: RGB = [15, 15, 14];

/** Seconds a scene takes to tell its part. Held longer, it goes on calmly. */
export const SCENE_S = 3.8;

/** The market, as a drawing: it falls, it comes back, and it means nothing. 1 is up, 0 is down. */
const CYCLE = 10.4;
export const market = (t: number) => {
  if (t <= 0) return 1 + 0.05 * Math.sin(t * 3.1);
  const c = t % CYCLE;
  return 1 - ramp(c, 0.3, 1.3) + ramp(c, 5.5, 6.7) + 0.05 * Math.sin(t * 3.1) + 0.035 * Math.sin(t * 7.3);
};
/** The part in the vault: it follows the market, a moment later. */
const inVault = (t: number) => {
  const c = t % CYCLE;
  return 0.7 + 0.17 * (ramp(c, 1.3, 2.5) - ramp(c, 6.8, 8));
};

interface Grain {
  x: number; y: number; vx: number; vy: number;
  c: [number, number, number];
  z: number; k: number; big: number; poured: boolean;
}

export class Grains {
  private g: Grain[];
  private ctx: CanvasRenderingContext2D | null;
  private W = 0;
  private H = 0;
  private raf = 0;
  private last = 0;
  private on = false;
  private fresh = true;
  private carry = false;
  private mode: Mode = "deposit";
  private t = 0;
  private pointer = { x: 0, y: 0, on: false };
  /** The scene stops moving at this second (a paused story does not move for ever). */
  limit = Infinity;
  onframe?: (t: number) => void;

  /** `words` is what an "around" drawing leaves room for. */
  constructor(private canvas: HTMLCanvasElement, private still: boolean, private words?: HTMLElement) {
    this.ctx = canvas.getContext("2d");
    this.g = Array.from({ length: N + EXTRA }, (_, i) => ({
      x: 0, y: 0, vx: 0, vy: 0, c: [...IDLE], z: 0, k: 38 + 60 * seed(i), big: 0.7 + 0.6 * seed(i, 5), poured: false,
    }));
    const box = canvas.parentElement!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    if (words) new ResizeObserver(() => this.resize()).observe(words);
    if (!still) {
      box.addEventListener("pointermove", (e) => {
        if (e.pointerType !== "mouse") return;
        const r = canvas.getBoundingClientRect();
        this.pointer = { x: e.clientX - r.left, y: e.clientY - r.top, on: true };
      });
      box.addEventListener("pointerleave", () => (this.pointer.on = false));
    }
  }

  play(mode: Mode) {
    this.mode = mode;
    this.t = this.still ? SCENE_S : 0;
    this.limit = Infinity;
    this.carry = mode === "deposit" && !this.fresh;
    if (mode === "deposit") for (const g of this.g) g.poured = false;
    if (this.still) this.paint(0);
    else this.wake();
  }

  run(on: boolean) {
    this.on = on;
    if (on) this.wake();
  }

  wake() {
    if (this.raf || !this.on || this.still) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.raf = 0;
    if (!this.on || this.t > this.limit) return;
    this.raf = requestAnimationFrame(this.tick);
    if (this.last && now - this.last < 11) return; // 60 a second is enough for a drawing this calm
    const dt = this.last ? clamp((now - this.last) / 1000, 0, 0.05) : 0;
    this.last = now;
    this.t += dt;
    this.paint(dt);
  };

  private resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    const d = Math.min(2, devicePixelRatio || 1);
    this.W = w;
    this.H = h;
    this.canvas.width = Math.round(w * d);
    this.canvas.height = Math.round(h * d);
    this.ctx?.setTransform(d, 0, 0, d, 0, 0);
    // A new size is not a movement: what was in its place stays in its place.
    this.fresh = this.fresh || this.mode !== "deposit" || this.t > SCENE_S;
    this.paint(0);
  }

  private paint(dt: number) {
    const { ctx, W, H, t, mode, still } = this;
    if (!ctx || !W) return;
    ctx.clearRect(0, 0, W, H);
    const snap = still || (this.fresh && mode !== "deposit");
    this.fresh = false;
    const batch = new Map<number, number[]>();
    const pull = Math.min(1, dt * 7);

    const cx = W / 2, cy = H / 2;
    const R = Math.min(W, H) * 0.5 * 0.86;
    const u = R * Math.sqrt(0.93 / N);
    const born = mode === "allocate" ? clamp((t - 1) * 6, 0, 18) : mode === "adapt" ? 18 + clamp((t - 0.6) * 8, 0, 18) : 0;
    const part = mode === "adapt" ? inVault(t) : 0.7;
    const n = N * part;
    const open = mode === "allocate" ? ramp(t, 1.9, 2.7) : mode === "adapt" ? 1 : 0;
    const up = mode === "adapt" ? market(t) : 1;

    // Around: a wide ring that runs off the stage, turning slowly around the words.
    let ring: { x: number; y: number; rx: number; ry: number; q: number } | undefined;
    if (mode === "around" && this.words) {
      const o = this.canvas.getBoundingClientRect(), r = this.words.getBoundingClientRect();
      const pad = W < 480 ? 22 : 44;
      ring = { x: r.left - o.left + r.width / 2, y: r.top - o.top + r.height / 2, rx: (r.width / 2) * 1.16 + pad * 0.6, ry: (r.height / 2) * 1.1 + pad, q: clamp(Math.sqrt(W * H) / 185, 3.2, 6) };
    }

    for (let i = 0; i < N + EXTRA; i++) {
      const g = this.g[i];
      const extra = i >= N;
      let x: number, y: number, a: number, size: number;
      let z = 1;
      let tone: RGB = VAULT;

      if (ring) {
        if (extra) continue;
        const k = Math.sqrt((i + 0.5) / N);
        a = i * GA + (still ? 0 : t * 0.035);
        const wobble = 1 + 0.025 * Math.sin(a * 3 + t * 0.5);
        x = ring.x + Math.cos(a) * (ring.rx + k * Math.max(40, W * 0.55 - ring.rx * 0.8)) * wobble;
        y = ring.y + Math.sin(a) * (ring.ry + k * Math.max(40, H * 0.57 - ring.ry * 0.6)) * wobble;
        tone = i % 10 < 3 ? BITCOIN : i % 10 < 8 ? VAULT : IDLE;
        z = g.big;
        size = ring.q;
      } else {
        size = u * 0.92;
        const j = extra ? N - 1 - i : i; // the ones born later have the lower numbers, and sit nearer the middle
        const age = j + born;
        a = j * GA;
        if (age < 0) z = 0;
        else if (extra) z = clamp(age / 5, 0.25, 1);
        let r = u * Math.sqrt(Math.max(0, age) + 0.5);
        if (mode === "deposit") tone = IDLE;
        else {
          if (mode === "allocate" && j / N > (t - 0.15) / 1.1) tone = IDLE;
          const out = open * ramp(j, n - 8, n + 22); // 0 in the vault, 1 in bitcoin's ring
          if (out > 0) {
            // The ring opens and closes with the market, and not evenly.
            const far = clamp((j - n) / (N - n));
            const gust = still ? 0 : Math.sin(a * 3 + t * 0.9) * 0.5 + Math.sin(a * 5 - t * 1.4 + 2) * 0.35;
            const loose = mode === "adapt" ? 0.45 + 0.9 * (1 - ramp(t % CYCLE, 1.6, 3)) : 0.6;
            r += R * out * Math.max(0.018, 0.022 + 0.034 * up + 0.05 * gust * loose * (0.3 + far));
            tone = [0, 1, 2].map((m) => lerp(tone[m], BITCOIN[m], out)) as unknown as RGB;
          }
        }
        x = cx + Math.cos(a) * r;
        y = cy + Math.sin(a) * r;

        if (mode === "deposit" && !still) {
          // Rice poured from above: the middle first, then the rim. A story that starts again lets the old grains fall.
          if (extra) z = 0;
          else if (this.carry && t < 0.6) (x = g.x), (y = H + 60), (z = 1), (tone = g.c);
          else if (!g.poured) {
            g.x = cx + (seed(i, 3) - 0.5) * R * 0.3;
            g.y = -14 - 40 * seed(i, 2);
            g.vx = g.vy = g.z = 0;
            g.c = [...IDLE];
            if (t < 0.75 + (1.9 * i) / N) continue;
            g.poured = true;
          }
        }
      }

      if (snap) (g.x = x), (g.y = y), (g.vx = g.vy = 0);
      else {
        let ax = (x - g.x) * g.k - g.vx * 11;
        let ay = (y - g.y) * g.k - g.vy * 11;
        if (this.pointer.on) {
          const dx = g.x - this.pointer.x, dy = g.y - this.pointer.y, d2 = dx * dx + dy * dy;
          if (d2 < 3600) {
            const d = Math.sqrt(d2) + 0.01;
            const f = ((1 - d / 60) * 2600) / d;
            ax += dx * f;
            ay += dy * f;
          }
        }
        g.vx += ax * dt;
        g.vy += ay * dt;
        g.x += g.vx * dt;
        g.y += g.vy * dt;
      }
      const m = snap ? 1 : pull;
      for (let q = 0; q < 3; q++) g.c[q] += (tone[q] - g.c[q]) * m;
      g.z += (z - g.z) * (extra && !snap ? Math.min(1, dt * 12) : m);

      // One path per colour: once the colours settle, a thousand grains are two fills.
      const q = size * g.z;
      if (q <= 0.05 || g.x < -12 || g.x > W + 12 || g.y < -12 || g.y > H + 12) continue;
      const key = ((g.c[0] >> 2) << 12) | ((g.c[1] >> 2) << 6) | (g.c[2] >> 2);
      let path = batch.get(key);
      if (!path) batch.set(key, (path = []));
      path.push(g.x, g.y, Math.cos(a) * q * 0.94, Math.sin(a) * q * 0.94);
    }

    for (const [key, v] of batch) {
      const of = (s: number) => ((key >> s) & 63) * 4 + 2;
      ctx.fillStyle = `rgb(${of(12)},${of(6)},${of(0)})`;
      ctx.beginPath();
      for (let k = 0; k < v.length; k += 4) {
        const x = v[k], y = v[k + 1], ax = v[k + 2], ay = v[k + 3], bx = -ay * 0.85, by = ax * 0.85;
        ctx.moveTo(x - ax, y - ay);
        ctx.bezierCurveTo(x - ax + bx, y - ay + by, x + ax + bx, y + ay + by, x + ax, y + ay);
        ctx.bezierCurveTo(x + ax - bx, y + ay - by, x - ax - bx, y - ay - by, x - ax, y - ay);
      }
      ctx.fill();
    }
    this.onframe?.(t);
  }
}
