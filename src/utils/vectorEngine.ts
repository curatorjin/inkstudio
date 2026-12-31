/**
 * Lines of vector layers: their curve, bounds and stroke lists. Rust paints and erases the lines
 * (`ink-engine/src/tools/vector_lines.rs`); the curve here is the same one.
 */

import type { Point2D, VectorKnot, VectorStroke } from '../types/editor';
import {
  computeBezierPathBounds,
  evaluateCubicBezier,
  getSegmentControlPoints,
  type CubicSegment,
} from './bezierEngine';

/** What the eraser takes from a line: what it touches, up to the next crossing, or all of it. */
export type VectorEraserMode = 'portion' | 'intersection' | 'touch';

/** Centripetal Catmull-Rom curve from `p1` to `p2`, with handles that cannot make loops. */
function curveBetween(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D): CubicSegment {
  const d01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const d12 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const d23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
  const chord = { x: p2.x - p1.x, y: p2.y - p1.y };
  if (d12 < 1e-3) {
    return {
      p0: p1,
      c1: { x: p1.x + chord.x / 3, y: p1.y + chord.y / 3 },
      c2: { x: p1.x + (chord.x * 2) / 3, y: p1.y + (chord.y * 2) / 3 },
      p3: p2,
    };
  }
  const [dt0, dt1, dt2] = [d01, d12, d23].map((d) => Math.sqrt(Math.max(d, 1e-4)));
  const tangent = (a: Point2D, b: Point2D, c: Point2D, da: number, db: number) => ({
    x: ((b.x - a.x) / da - (c.x - a.x) / (da + db) + (c.x - b.x) / db) * dt1,
    y: ((b.y - a.y) / da - (c.y - a.y) / (da + db) + (c.y - b.y) / db) * dt1,
  });
  const handle = (t: Point2D): Point2D => {
    let x = t.x / 3;
    let y = t.y / 3;
    const forward = (x * chord.x + y * chord.y) / d12;
    if (forward < 0) {
      x -= (forward * chord.x) / d12;
      y -= (forward * chord.y) / d12;
    }
    const length = Math.hypot(x, y);
    const max = 0.38 * d12;
    const scale = length > max ? max / length : 1;
    return { x: x * scale, y: y * scale };
  };
  const h1 = handle(d01 < 1e-3 ? chord : tangent(p0, p1, p2, dt0, dt1));
  const h2 = handle(d23 < 1e-3 ? chord : tangent(p1, p2, p3, dt1, dt2));
  return {
    p0: p1,
    c1: { x: p1.x + h1.x, y: p1.y + h1.y },
    c2: { x: p2.x - h2.x, y: p2.y - h2.y },
    p3: p2,
  };
}

type LineShape = Pick<VectorStroke, 'knots' | 'closed' | 'curveType'>;

/** The curve between neighboring knots; the last piece of a closed line leads back to the start. */
export function lineSegments({ knots, closed, curveType }: LineShape): CubicSegment[] {
  const n = knots.length;
  if (n < 2) return [];
  const isBezier = curveType === 'bezier';
  const isLoop = Boolean(closed) && (isBezier || n >= 3);
  return Array.from({ length: isLoop ? n : n - 1 }, (_, i) => {
    const p1 = knots[i];
    const p2 = knots[(i + 1) % n];
    if (isBezier) return getSegmentControlPoints(p1, p2);
    const before = isLoop ? knots[(i + n - 1) % n] : knots[i - 1];
    const after = isLoop ? knots[(i + 2) % n] : knots[i + 2];
    return curveBetween(
      p1.corner || !before ? p1 : before,
      p1,
      p2,
      p2.corner || !after ? p2 : after
    );
  });
}

export interface LineSample extends Point2D {
  /** Knot index plus the way to the next one, 0..1. */
  at: number;
  width: number;
}

/** Points along the curve of a line, at most about `step` pixels apart. */
export function sampleLine(line: LineShape, step = 3): LineSample[] {
  const { knots } = line;
  if (knots.length === 0) return [];
  const out: LineSample[] = [{ x: knots[0].x, y: knots[0].y, at: 0, width: knots[0].width }];
  lineSegments(line).forEach(({ p0, c1, c2, p3 }, i) => {
    const hull =
      Math.hypot(c1.x - p0.x, c1.y - p0.y) +
      Math.hypot(c2.x - c1.x, c2.y - c1.y) +
      Math.hypot(p3.x - c2.x, p3.y - c2.y);
    const steps = Math.max(1, Math.min(256, Math.ceil(hull / step)));
    const from = knots[i].width;
    const to = knots[(i + 1) % knots.length].width;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const { x, y } = evaluateCubicBezier(p0, c1, c2, p3, t);
      out.push({ x, y, at: i + t, width: from + (to - from) * t });
    }
  });
  return out;
}

export function computeStrokeBounds(
  knots: VectorKnot[],
  closed = false,
  curveType?: VectorStroke['curveType']
): VectorStroke['bounds'] {
  if (knots.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  if (curveType === 'bezier') return computeBezierPathBounds(knots, closed);
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y, width } of sampleLine({ knots, closed, curveType })) {
    bounds.minX = Math.min(bounds.minX, x - width / 2);
    bounds.minY = Math.min(bounds.minY, y - width / 2);
    bounds.maxX = Math.max(bounds.maxX, x + width / 2);
    bounds.maxY = Math.max(bounds.maxY, y + width / 2);
  }
  return bounds;
}

/**
 * Distance between point (px, py) and segment (x1, y1)-(x2, y2).
 */
export function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): { distance: number; t: number; projX: number; projY: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;

  if (lenSq < 1e-9) {
    const d = Math.hypot(px - x1, py - y1);
    return { distance: d, t: 0, projX: x1, projY: y1 };
  }

  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const distance = Math.hypot(px - projX, py - projY);

  return { distance, t, projX, projY };
}

export interface ListedStroke {
  index: number;
  /** Stroke id and the number of strokes before it with the same id. */
  key: [string, number];
  stroke: VectorStroke;
}

export interface StrokeListChange {
  removed: ListedStroke[];
  added: ListedStroke[];
}

/** Key of each stroke in a list; ids can be missing or doubled. */
function strokeKeys(strokes: VectorStroke[]): [string, number][] {
  const seen = new Map<string, number>();
  return strokes.map(({ id = '' }) => {
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return [id, count];
  });
}

/**
 * What an edit changed in the stroke list of a layer; a changed stroke is in both lists. The app
 * and Rust apply such changes to their own list, so strokes that others added stay.
 */
export function strokeListChange(before: VectorStroke[], after: VectorStroke[]): StrokeListChange {
  const missingIn = (list: VectorStroke[], other: VectorStroke[]): ListedStroke[] => {
    const others = new Map(strokeKeys(other).map((key, i) => [JSON.stringify(key), other[i]]));
    return strokeKeys(list)
      .map((key, index) => ({ index, key, stroke: list[index] }))
      .filter(({ key, stroke }) => others.get(JSON.stringify(key)) !== stroke);
  };
  return { removed: missingIn(before, after), added: missingIn(after, before) };
}

export function applyStrokeListChange(
  strokes: VectorStroke[],
  { removed, added }: StrokeListChange
): VectorStroke[] {
  const touched = new Set([...removed, ...added].map((s) => JSON.stringify(s.key)));
  const keys = strokeKeys(strokes);
  const next = strokes.filter((_, i) => !touched.has(JSON.stringify(keys[i])));
  for (const s of added) next.splice(s.index, 0, s.stroke);
  return next;
}
