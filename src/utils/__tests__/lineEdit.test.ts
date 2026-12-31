import { describe, expect, it } from 'vitest';
import type { VectorKnot, VectorStroke } from '../../types/editor';
import {
  boxBetween,
  dabLine,
  hitLine,
  insertKnot,
  isLineInBox,
  knotsInBox,
  moveKnots,
  removeKnots,
  simplifyLine,
  smoothLine,
  toggleCorners,
  withKnots,
  withThickness,
} from '../lineEdit';
import { sampleLine } from '../vectorEngine';

const knot = (x: number, y: number, more: Partial<VectorKnot> = {}): VectorKnot => ({
  x,
  y,
  pressure: 0.5,
  width: 8,
  timestamp: x,
  ...more,
});

const line = (knots: VectorKnot[], more: Partial<VectorStroke> = {}): VectorStroke => {
  const base: VectorStroke = {
    id: 'a',
    layerId: 'layer',
    tool: 'brush',
    knots,
    color: '#000000',
    baseWidth: 10,
    opacity: 1,
    bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    brushId: 'vbrush:1',
    seed: 'ff',
    ...more,
  };
  return withKnots(base, knots);
};

const straight = () => line([knot(0, 100), knot(100, 100), knot(200, 100), knot(300, 100)]);
const widthAt = (l: VectorStroke, x: number) =>
  sampleLine(l).reduce((best, s) => (Math.abs(s.x - x) < Math.abs(best.x - x) ? s : best)).width;

describe('lines of vector layers', () => {
  it('finds the closest line under the pointer', () => {
    const lines = [straight(), line([knot(0, 130), knot(300, 130)], { id: 'b' })];
    expect(hitLine(lines, { x: 150, y: 106 }, 5)?.index).toBe(0);
    expect(hitLine(lines, { x: 150, y: 127 }, 5)?.index).toBe(1);
    expect(hitLine(lines, { x: 150, y: 160 }, 5)).toBeNull();
    expect(hitLine(lines, { x: 150, y: 100 }, 5)?.at).toBeCloseTo(1.5, 1);
  });

  it('selects with a box', () => {
    const box = boxBetween({ x: 210, y: 120 }, { x: 90, y: 80 });
    expect(knotsInBox(straight(), box)).toEqual([1, 2]);
    expect(isLineInBox(straight(), boxBetween({ x: 40, y: 90 }, { x: 60, y: 110 }))).toBe(true);
    expect(isLineInBox(straight(), boxBetween({ x: 40, y: 0 }, { x: 60, y: 50 }))).toBe(false);
  });

  it('moves points and their handles, and keeps the brush', () => {
    const handled = line([knot(0, 0, { handleOut: { x: 10, y: 0 } }), knot(50, 0)], { curveType: 'bezier' });
    const moved = moveKnots(handled, 5, 7, new Set([0]));
    expect(moved.knots[0]).toMatchObject({ x: 5, y: 7, handleOut: { x: 15, y: 7 } });
    expect(moved.knots[1]).toBe(handled.knots[1]);
    expect(moved).toMatchObject({ brushId: 'vbrush:1', seed: 'ff' });
  });

  it.each([undefined, 'bezier' as const])('adds a point on the curve (%s)', (curveType) => {
    const knots = [knot(0, 0), knot(100, 40, { width: 20, alpha: 0.5 }), knot(200, 0)];
    const { line: next, index } = insertKnot(line(knots, { curveType }), 0.5);
    expect(index).toBe(1);
    expect(next.knots).toHaveLength(4);
    expect(next.knots[1]).toMatchObject({ width: 14, alpha: 0.75 });
  });

  it('removes points until no line is left', () => {
    expect(removeKnots(straight(), new Set([1]))?.knots).toHaveLength(3);
    expect(removeKnots(straight(), new Set([0, 1, 2]))).toBeNull();
  });

  it('makes corners and curves', () => {
    const cornered = toggleCorners(straight(), new Set([1]));
    expect(cornered.knots[1].corner).toBe(true);
    expect(toggleCorners(cornered, new Set([1])).knots[1].corner).toBeUndefined();
  });

  it('makes a line thicker only under the brush', () => {
    const dab = { kind: 'thickness' as const, center: { x: 150, y: 100 }, radius: 40, strength: 1 };
    const thick = dabLine(straight(), dab);
    expect(widthAt(thick, 150)).toBeGreaterThan(9);
    expect(widthAt(thick, 20)).toBeCloseTo(8);
    expect(widthAt(thick, 280)).toBeCloseTo(8);
    for (const k of thick.knots) expect(k.width).toBeCloseTo(8 * (k.thick ?? 1));
    expect(widthAt(dabLine(straight(), { ...dab, isLess: true }), 150)).toBeLessThan(7);
  });

  it('keeps opacity between 0 and 1', () => {
    let faded = straight();
    const dab = { kind: 'opacity' as const, center: { x: 150, y: 100 }, radius: 60, strength: 1 };
    expect(dabLine(faded, dab).knots.every((k) => (k.alpha ?? 1) <= 1)).toBe(true);
    for (let i = 0; i < 12; i++) faded = dabLine(faded, { ...dab, isLess: true });
    expect(Math.min(...faded.knots.map((k) => k.alpha ?? 1))).toBe(0);
    expect(faded.knots[0].alpha ?? 1).toBe(1);
  });

  it.each([undefined, 'bezier' as const])('bends a line where it is pushed (%s)', (curveType) => {
    const dab = { kind: 'bend' as const, center: { x: 150, y: 100 }, radius: 50, strength: 1, dy: 12, dx: 0 };
    const bent = dabLine(line(straight().knots, { curveType }), dab);
    const ys = sampleLine(bent).map((s) => s.y);
    expect(Math.max(...ys)).toBeGreaterThan(110);
    expect(Math.min(...ys)).toBeGreaterThan(97);
    expect(bent.knots[0]).toMatchObject({ x: 0, y: 100 });
  });

  it('bends a pen line without steps', () => {
    let bent = line(straight().knots, { curveType: 'bezier' });
    for (let y = 70; y < 130; y += 5) {
      bent = dabLine(bent, { kind: 'bend', center: { x: 150, y }, radius: 90, strength: 1, dx: 0, dy: 5 });
    }
    const ys = sampleLine(bent).map((s) => s.y);
    const peak = ys.indexOf(Math.max(...ys));
    expect(ys[peak]).toBeGreaterThan(130);
    // It goes down once and up once.
    expect(ys.every((y, i) => i === 0 || (i <= peak ? y >= ys[i - 1] - 0.05 : y <= ys[i - 1] + 0.05))).toBe(true);
    const turn = sampleLine(bent).map((s, i, all) => (i ? Math.atan2(s.y - all[i - 1].y, s.x - all[i - 1].x) : 0));
    const slopes = turn.slice(1, peak);
    expect(slopes.slice(1).filter((a, i) => a < slopes[i] - 0.2).length).toBeLessThan(4);
  });

  it('leaves lines alone that the brush does not touch', () => {
    const l = straight();
    expect(dabLine(l, { kind: 'smooth', center: { x: 150, y: 300 }, radius: 40, strength: 1 })).toBe(l);
  });

  it('smooths a shaky line, but not its ends and corners', () => {
    const knots = Array.from({ length: 31 }, (_, i) => knot(i * 10, 100 + (i % 2 ? 4 : -4)));
    knots[15].corner = true;
    const smooth = smoothLine(line(knots), 0.5);
    const inner = smooth.knots.filter((_, i) => i > 3 && i < 11);
    for (const k of inner) expect(Math.abs(k.y - 100)).toBeLessThan(1);
    expect([smooth.knots[0], smooth.knots[15], smooth.knots[30]]).toEqual([knots[0], knots[15], knots[30]]);
  });

  it('drops points the line does not need', () => {
    const knots = Array.from({ length: 41 }, (_, i) => knot(i * 5, 100, { width: i === 20 ? 16 : 8 }));
    const simple = simplifyLine(line(knots), 0.2);
    expect(simple.knots.map((k) => k.x)).toEqual([0, 95, 100, 105, 200]);
  });

  it('changes the size of the whole line', () => {
    const l = line([knot(0, 0, { width: 4 }), knot(100, 0, { width: 20, thick: 2 })]);
    const big = withThickness(l, 20);
    expect(big.baseWidth).toBe(20);
    expect(big.knots.map((k) => k.width)).toEqual([8, 40]);
    expect(big.knots[1].thick).toBe(2);
    const plain = line([knot(0, 0, { width: 0 }), knot(9, 0, { width: 0 })], { baseWidth: 0 });
    expect(withThickness(plain, 6).knots.map((k) => k.width)).toEqual([6, 6]);
  });

  it('keeps the place of a cut piece on its line', () => {
    const l = { ...straight(), arcStart: 50, arcTotal: 500 };
    const longer = moveKnots(l, 100, 0, new Set([3]));
    expect(longer.arcStart).toBe(50);
    expect(longer.arcTotal).toBeCloseTo(600, 0);
  });
});
