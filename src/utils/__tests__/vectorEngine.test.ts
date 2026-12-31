import { describe, expect, it } from 'vitest';
import type { VectorKnot } from '../../types/editor';
import { computeStrokeBounds, lineSegments, sampleLine } from '../vectorEngine';

const knot = (x: number, y: number, extra: Partial<VectorKnot> = {}): VectorKnot => ({
  x,
  y,
  pressure: 1,
  width: 4,
  timestamp: 0,
  ...extra,
});

describe('curve of a line', () => {
  it('goes through its knots and blends the width between them', () => {
    const knots = [knot(0, 0, { width: 2 }), knot(30, 0, { width: 6 }), knot(60, 40), knot(90, 40)];
    const points = sampleLine({ knots });
    for (let i = 0; i < knots.length; i++) {
      expect(points.find((p) => p.at === i)).toMatchObject({ x: knots[i].x, y: knots[i].y });
    }
    const between = points.filter((p) => p.at > 0 && p.at < 1);
    expect(between.length).toBeGreaterThan(5);
    expect(between.every((p) => p.width > 2 && p.width < 6)).toBe(true);
  });

  it('is smooth at a knot, but not at a corner', () => {
    const turn = (corner: boolean) => {
      const [a, b] = lineSegments({ knots: [knot(0, 0), knot(50, 0, { corner }), knot(50, 50)] });
      const angle = (p: { x: number; y: number }, q: { x: number; y: number }) =>
        Math.atan2(q.y - p.y, q.x - p.x);
      return Math.abs(angle(a.c2, a.p3) - angle(b.p0, b.c1));
    };
    expect(turn(false)).toBeCloseTo(0);
    expect(turn(true)).toBeCloseTo(Math.PI / 2);
  });

  it('leads a closed line back to its start', () => {
    const knots = [knot(0, 0), knot(50, 0), knot(50, 50)];
    expect(lineSegments({ knots })).toHaveLength(2);
    const loop = lineSegments({ knots, closed: true });
    expect(loop).toHaveLength(3);
    expect(loop[2].p3).toMatchObject({ x: 0, y: 0 });
  });

  it('has bounds with the bulge of the curve and the width', () => {
    const { minX, maxX, minY, maxY } = computeStrokeBounds([
      knot(0, 0),
      knot(50, 50),
      knot(50, 60),
      knot(0, 110),
    ]);
    expect(minX).toBeCloseTo(-2, 0);
    expect(maxX).toBeGreaterThan(52);
    expect([minY, maxY].map(Math.round)).toEqual([-2, 112]);
  });
});
