import { describe, expect, it } from 'vitest';
import {
  clamp,
  easeInOutCubic,
  easeInOutSine,
  easeOutCubic,
  hash01,
  invLerp,
  lerp,
  now,
  rng,
  seg,
  smoothDamp,
  smoothstep,
} from './anim.ts';

describe('interpolation', () => {
  it('clamps to the range', () => {
    expect([clamp(-1, 0, 1), clamp(0.5, 0, 1), clamp(2, 0, 1)]).toEqual([0, 0.5, 1]);
  });
  it('lerps and inverts', () => {
    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(invLerp(10, 20, 12.5)).toBe(0.25);
    expect(invLerp(20, 10, 12.5)).toBe(0.75);
    expect(invLerp(10, 20, 99)).toBe(1);
  });
  it('smoothsteps with flat ends', () => {
    expect([smoothstep(0, 1, -1), smoothstep(0, 1, 0.5), smoothstep(0, 1, 2)]).toEqual([0, 0.5, 1]);
    expect(smoothstep(0, 1, 0.25)).toBeCloseTo(0.15625);
  });
  it.each([easeInOutCubic, easeOutCubic, easeInOutSine])('eases from 0 to 1 without going back (%o)', (ease) => {
    expect(ease(0)).toBeCloseTo(0);
    expect(ease(1)).toBeCloseTo(1);
    for (let i = 1; i <= 20; i++) expect(ease(i / 20)).toBeGreaterThanOrEqual(ease((i - 1) / 20));
  });
  it('gives the progress inside a window of a timeline', () => {
    expect(seg(0, 1, 2)).toBe(0);
    expect(seg(2, 1, 2)).toBe(0.5);
    expect(seg(9, 1, 2)).toBe(1);
    expect(seg(2, 1, 2, (t) => t * t)).toBe(0.25);
  });
});

describe('smoothDamp', () => {
  const run = (start: number, target: number, v: number, dt: number) => {
    const state = { v };
    const seen: number[] = [];
    let x = start;
    for (let i = 0; i < 600; i++) seen.push((x = smoothDamp(x, target, state, 0.2, dt)));
    return { seen, state };
  };
  it.each([
    [0, 10, 0, 1 / 60],
    [10, -10, 0, 1 / 60],
    [0, 10, 1000, 1 / 60],
    [10, 0, -1000, 1 / 60],
    [0, 1, 0, 5],
  ])('converges from %f to %f (velocity %f) without overshooting', (start, target, v, dt) => {
    const { seen, state } = run(start, target, v, dt);
    for (const x of seen) expect((x - target) * Math.sign(start - target)).toBeGreaterThanOrEqual(0);
    expect(seen.at(-1)).toBeCloseTo(target, 6);
    expect(state.v).toBeCloseTo(0, 6);
  });
  it('stays put when no time passes', () => {
    const state = { v: 3 };
    expect(smoothDamp(1, 5, state, 0.2, 0)).toBe(1);
    expect(state.v).toBe(3);
  });
  it('copes with a zero smoothing time', () => {
    expect(smoothDamp(0, 5, { v: 0 }, 0, 1 / 60)).toBeCloseTo(5, 1);
  });
});

describe('randomness', () => {
  it('hashes deterministically into [0,1), differing by text and salt', () => {
    expect(hash01('folio')).toBe(hash01('folio'));
    expect(hash01('folio')).not.toBe(hash01('folip'));
    expect(hash01('folio', 1)).not.toBe(hash01('folio', 2));
    for (const s of ['', 'a', 'ἄλφα', 'x'.repeat(1000)]) {
      expect(hash01(s)).toBeGreaterThanOrEqual(0);
      expect(hash01(s)).toBeLessThan(1);
    }
  });
  it('repeats a sequence per seed, within [0,1)', () => {
    const take = (seed: number) => {
      const r = rng(seed);
      return Array.from({ length: 200 }, r);
    };
    expect(take(0.5)).toEqual(take(0.5));
    expect(take(0.5)).not.toEqual(take(0.25));
    for (const x of take(0.123)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
  it('tells the time in seconds', () => {
    const before = performance.now() / 1000;
    expect(now()).toBeGreaterThanOrEqual(before);
    expect(now() - before).toBeLessThan(1);
  });
});
