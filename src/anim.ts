// Small math / easing / damping helpers shared by the shelf and the reader.

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const invLerp = (a: number, b: number, v: number): number => clamp((v - a) / (b - a), 0, 1);
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = invLerp(a, b, x);
  return t * t * (3 - 2 * t);
};

export type Ease = (t: number) => number;

export const easeInOutCubic: Ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOutCubic: Ease = (t) => 1 - Math.pow(1 - t, 3);
export const easeInOutSine: Ease = (t) => -(Math.cos(Math.PI * t) - 1) / 2;

/** Window of a timeline: returns eased 0..1 progress of `time` inside [start, start+dur]. */
export function seg(time: number, start: number, dur: number, ease: Ease = (x) => x): number {
  return ease(clamp((time - start) / dur, 0, 1));
}

/**
 * Critically damped smoothing (Game Programming Gems 4, "SmoothDamp").
 * `state` is an object holding the velocity in `state.v`.
 */
export function smoothDamp(
  current: number,
  target: number,
  state: { v: number },
  smoothTime: number,
  dt: number,
): number {
  smoothTime = Math.max(0.0001, smoothTime);
  if (dt <= 0) return current;
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (state.v + omega * change) * dt;
  state.v = (state.v - omega * temp) * exp;
  let out = target + (change + temp) * exp;
  if (target - current > 0 === out > target) {
    out = target;
    state.v = 0;
  }
  return out;
}

/** Deterministic hash → [0,1). */
export function hash01(str: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Seeded PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = Math.floor(seed * 4294967296) >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const now = (): number => performance.now() / 1000;
