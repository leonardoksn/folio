import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stroke } from './types.ts';

vi.mock('./store.ts', () => ({}));
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });

const {
  inkSettings,
  makeStroke,
  strokePolygons,
  strokeLook,
  pressureFactor,
  pencilDensity,
  tiltShade,
  pointFactors,
  RANGES,
} = await import('./ink.ts');

beforeEach(() => {
  for (const tool of ['pen', 'pencil', 'pink', 'yellow', 'eraser']) inkSettings.reset(tool);
});

const area = (p: number[]) => {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
};
const width = (polys: number[][]) => {
  const ys = polys.flatMap((p) => p.filter((_, i) => i % 2));
  return Math.max(...ys) - Math.min(...ys);
};
const stroke = (tool: string, pts: number[]) => ({ ...makeStroke(tool), pts });

describe('makeStroke', () => {
  it('makes an empty round pen stroke in the chosen ink', () => {
    inkSettings.set('pen', 'color', 'red');
    expect(makeStroke('pen')).toEqual({
      tool: 'pen',
      c: [172, 36, 34],
      a: 0.96,
      w: 0.00234,
      tip: 'round',
      pts: [],
      wf: [],
    });
  });
  it('makes a pencil of the chosen lead, graphite or coloured', () => {
    expect(makeStroke('pencil')).toMatchObject({
      g: 'HB',
      c: [48, 48, 52],
      a: 0.92,
      tip: 'round',
      pts: [],
      wf: [],
      gf: [],
    });
    inkSettings.set('pencil', 'color', 'blue');
    expect(makeStroke('pencil')).toMatchObject({ c: [44, 84, 170], a: 0.9 });
  });
  it('makes a chisel highlighter whose opacity never passes 1', () => {
    expect(makeStroke('yellow')).toMatchObject({ tip: 'chisel', a: 0.8, pts: [] });
    inkSettings.set('yellow', 'opacity', RANGES.marker.opacity[1]);
    expect(makeStroke('yellow').a).toBe(1);
  });
  it('scales the width with the size setting', () => {
    const w = makeStroke('pen').w;
    inkSettings.set('pen', 'size', 2);
    expect(makeStroke('pen').w).toBeCloseTo(2 * w, 4);
  });
  it('falls back on unknown colours and leads', () => {
    inkSettings.set('pen', 'color', 'nope');
    inkSettings.set('pencil', 'grade', 'nope');
    expect(makeStroke('pen').c).toEqual([30, 28, 52]);
    expect(makeStroke('pencil').g).toBe('HB');
  });
});

describe('strokePolygons', () => {
  it.each(['pen', 'pencil', 'yellow'])('gives closed outlines, all wound the same way (%s)', (tool) => {
    const polys = strokePolygons(stroke(tool, [0.1, 0.1, 0.3, 0.2, 0.2, 0.4, 0.1, 0.1]), 1000, 1400);
    expect(polys.length).toBeGreaterThan(1);
    for (const p of polys) {
      expect(p.length % 2).toBe(0);
      expect(p.length).toBeGreaterThanOrEqual(6);
      expect(p.every(Number.isFinite)).toBe(true);
      expect(area(p)).toBeGreaterThanOrEqual(0);
    }
  });
  it.each(['pen', 'yellow'])('draws a single dot as one outline (%s)', (tool) => {
    expect(strokePolygons(stroke(tool, [0.5, 0.5]), 1000, 1400)).toHaveLength(1);
  });
  it('joins two points with one outline', () => {
    expect(strokePolygons(stroke('pen', [0.1, 0.5, 0.9, 0.5]), 1000, 1400)).toHaveLength(1);
  });
  it('widens with the page', () => {
    const s = stroke('pen', [0.1, 0.5, 0.9, 0.5]);
    const small = width(strokePolygons(s, 1000, 1400));
    expect(width(strokePolygons(s, 2000, 2800))).toBeCloseTo(2 * small, 0);
  });
  it('widens a point with its width factor', () => {
    const s = stroke('pen', [0.1, 0.5, 0.9, 0.5]);
    const even = width(strokePolygons(s, 1000, 1400));
    expect(width(strokePolygons({ ...s, wf: [2, 2] }, 1000, 1400))).toBeCloseTo(2 * even, 6);
  });
  it('swallows a small end into a much larger one', () => {
    const s = { ...stroke('pen', [0.5, 0.5, 0.5001, 0.5]), wf: [4, 0.2] };
    const [p] = strokePolygons(s, 1000, 1400);
    expect(p.every(Number.isFinite)).toBe(true);
  });
});

describe('how a stroke looks and responds', () => {
  it('draws old strokes with the old fixed inks', () => {
    expect(strokeLook({ tool: 'pink', w: 0.02, pts: [] })).toEqual({
      rgb: [255, 150, 200],
      alpha: 0.48,
      tip: 'round',
      kind: 'marker',
      cover: 1,
    });
  });
  it("averages a pencil stroke's grain", () => {
    expect(strokeLook({ tool: 'pencil', gf: [0.2, 0.6] } as Stroke).cover).toBeCloseTo(0.4);
  });
  it('ignores pressure without a pen, or with no sensitivity', () => {
    expect(pressureFactor('pen', null, 1)).toBe(1);
    expect(pressureFactor('pen', 0.9, 0)).toBe(1);
    expect(pencilDensity(0.7, null, 1)).toBe(0.7);
  });
  it.each(['pen', 'pencil', 'marker'])('widens with pressure, within limits (%s)', (kind) => {
    expect(pressureFactor(kind, 0.9, 1)).toBeGreaterThan(pressureFactor(kind, 0.1, 1));
    expect(pressureFactor(kind, 5, 1)).toBe(pressureFactor(kind, 1, 1));
    expect(pressureFactor(kind, -1, 1)).toBeGreaterThan(0);
  });
  it('covers no more than all of the tooth', () => {
    expect(pencilDensity(0.9, 1, 1)).toBe(1);
  });
  it('shades only when the pencil is laid low', () => {
    expect([tiltShade(null), tiltShade(1.5), tiltShade(0.1)]).toEqual([0, 0, 1]);
    // (inferred from the .js defaults as `tilt?: null`)
    const factors = pointFactors as unknown as (
      tool: string,
      p: number,
      sens: number,
      tilt: number,
    ) => { wf: number; gf: number | null };
    expect(factors('pencil', 0.5, 0, 0.1).wf).toBe(4);
    expect(factors('pen', 0.5, 0, 0.1)).toEqual({ wf: 1, gf: null });
  });
});
