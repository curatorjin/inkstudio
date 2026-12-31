/**
 * Edits of the lines on vector layers: moving and bending them, and changing their thickness and
 * opacity. Everything here returns new lines, or the same object when nothing changed.
 */

import type { Point2D, VectorKnot, VectorStroke } from '../types/editor';
import { evaluateCubicBezier, insertBezierAnchorAt, toggleBezierAnchorSmooth } from './bezierEngine';
import {
  computeStrokeBounds,
  lineSegments,
  pointToSegmentDistance,
  sampleLine,
} from './vectorEngine';

export type LineBrushKind = 'bend' | 'thickness' | 'opacity' | 'smooth';

const MIN_THICK = 0.05;
const MAX_THICK = 20;
const MAX_KNOTS = 4000;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const isBezier = (line: VectorStroke) => line.curveType === 'bezier';
const isLoop = (line: VectorStroke) => Boolean(line.closed) && (isBezier(line) || line.knots.length >= 3);

const lengthOf = (samples: Point2D[]) =>
  samples.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - samples[i - 1].x, p.y - samples[i - 1].y) : 0), 0);

/** The line with other knots. A cut piece keeps its place on the whole line, so its tapers stay. */
export function withKnots(line: VectorStroke, knots: VectorKnot[]): VectorStroke {
  const next: VectorStroke = {
    ...line,
    knots,
    bounds: computeStrokeBounds(knots, Boolean(line.closed), line.curveType),
  };
  if (line.arcTotal !== undefined) {
    const start = line.arcStart ?? 0;
    const grown = lengthOf(sampleLine(next)) - lengthOf(sampleLine(line));
    next.arcTotal = Math.max(start + 1, line.arcTotal + grown);
  }
  return next;
}

function isNear(line: VectorStroke, p: Point2D, radius: number): boolean {
  const { minX, minY, maxX, maxY } = line.bounds;
  const reach = radius + line.baseWidth;
  return p.x >= minX - reach && p.x <= maxX + reach && p.y >= minY - reach && p.y <= maxY + reach;
}

export interface LineHit {
  index: number;
  /** Knot index plus the way to the next one. */
  at: number;
  distance: number;
}

/** The place on a line closest to `p`; `distance` is measured from the painted edge. */
export function closestOnLine(line: VectorStroke, p: Point2D): Omit<LineHit, 'index'> | null {
  const samples = sampleLine(line);
  if (samples.length === 1) {
    const [s] = samples;
    return { at: 0, distance: Math.max(0, Math.hypot(p.x - s.x, p.y - s.y) - s.width / 2) };
  }
  let best: Omit<LineHit, 'index'> | null = null;
  let bestCenter = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const [a, b] = [samples[i - 1], samples[i]];
    const hit = pointToSegmentDistance(p.x, p.y, a.x, a.y, b.x, b.y);
    if (hit.distance >= bestCenter) continue;
    bestCenter = hit.distance;
    const half = mix(a.width, b.width, hit.t) / 2;
    best = { at: mix(a.at, b.at, hit.t), distance: Math.max(0, hit.distance - half) };
  }
  return best;
}

/** The line under `p`: the closest one, and of those that are equally close the topmost. */
export function hitLine(lines: VectorStroke[], p: Point2D, radius: number): LineHit | null {
  let best: LineHit | null = null;
  lines.forEach((line, index) => {
    if (line.deleted || !isNear(line, p, radius)) return;
    const hit = closestOnLine(line, p);
    if (hit && hit.distance <= radius && (!best || hit.distance <= best.distance)) best = { index, ...hit };
  });
  return best;
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boxBetween(a: Point2D, b: Point2D): Box {
  return {
    minX: Math.min(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxX: Math.max(a.x, b.x),
    maxY: Math.max(a.y, b.y),
  };
}

const isInside = (p: Point2D, b: Box) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;

export function isLineInBox(line: VectorStroke, box: Box): boolean {
  return !line.deleted && sampleLine(line).some((p) => isInside(p, box));
}

export function knotsInBox(line: VectorStroke, box: Box): number[] {
  return line.knots.flatMap((k, i) => (isInside(k, box) ? [i] : []));
}

function movedKnot(k: VectorKnot, dx: number, dy: number): VectorKnot {
  const next = { ...k, x: k.x + dx, y: k.y + dy };
  if (k.handleIn) next.handleIn = { x: k.handleIn.x + dx, y: k.handleIn.y + dy };
  if (k.handleOut) next.handleOut = { x: k.handleOut.x + dx, y: k.handleOut.y + dy };
  return next;
}

/** Moves some knots of a line, or all of it. */
export function moveKnots(line: VectorStroke, dx: number, dy: number, only?: ReadonlySet<number>): VectorStroke {
  if ((dx === 0 && dy === 0) || only?.size === 0) return line;
  return withKnots(
    line,
    line.knots.map((k, i) => (!only || only.has(i) ? movedKnot(k, dx, dy) : k))
  );
}

function mixKnots(a: VectorKnot, b: VectorKnot, t: number, p: Point2D): VectorKnot {
  const out: VectorKnot = {
    x: p.x,
    y: p.y,
    pressure: mix(a.pressure, b.pressure, t),
    width: mix(a.width, b.width, t),
    timestamp: mix(a.timestamp, b.timestamp, t),
  };
  for (const key of ['tiltX', 'tiltY', 'twist', 'velocity', 'thick', 'alpha'] as const) {
    if (a[key] === undefined && b[key] === undefined) continue;
    const missing = key === 'thick' || key === 'alpha' ? 1 : 0;
    out[key] = mix(a[key] ?? missing, b[key] ?? missing, t);
  }
  return out;
}

/** Adds a knot on the curve. */
export function insertKnot(line: VectorStroke, at: number): { line: VectorStroke; index: number } {
  const n = line.knots.length;
  const last = isLoop(line) ? n - 1 : n - 2;
  if (last < 0) return { line, index: 0 };
  const i = clamp(Math.floor(at), 0, last);
  const t = clamp(at - i, 0, 1);
  if (t < 0.01) return { line, index: i };
  if (t > 0.99) return { line, index: (i + 1) % n };
  const [a, b] = [line.knots[i], line.knots[(i + 1) % n]];
  if (isBezier(line)) {
    const { knots, insertedIndex } = insertBezierAnchorAt(line.knots, i, t, Boolean(line.closed));
    const { x, y, handleIn, handleOut, handleType } = knots[insertedIndex];
    knots[insertedIndex] = { ...mixKnots(a, b, t, { x, y }), handleIn, handleOut, handleType };
    return { line: withKnots(line, knots), index: insertedIndex };
  }
  const { p0, c1, c2, p3 } = lineSegments(line)[i];
  const knots = [...line.knots];
  knots.splice(i + 1, 0, mixKnots(a, b, t, evaluateCubicBezier(p0, c1, c2, p3, t)));
  return { line: withKnots(line, knots), index: i + 1 };
}

/** `null` when too little is left for a line. */
export function removeKnots(line: VectorStroke, gone: ReadonlySet<number>): VectorStroke | null {
  const knots = line.knots.filter((_, i) => !gone.has(i));
  if (knots.length === line.knots.length) return line;
  if (knots.length < 2) return null;
  return withKnots(knots.length < 3 && !isBezier(line) ? { ...line, closed: false } : line, knots);
}

export function toggleCorners(line: VectorStroke, which: ReadonlySet<number>): VectorStroke {
  if (which.size === 0) return line;
  if (isBezier(line)) {
    let { knots } = line;
    for (const i of which) knots = toggleBezierAnchorSmooth(knots, i, Boolean(line.closed));
    return withKnots(line, knots);
  }
  const makeCorner = [...which].some((i) => !line.knots[i]?.corner);
  return withKnots(
    line,
    line.knots.map((k, i) => {
      if (!which.has(i)) return k;
      const { corner: _, ...rest } = k;
      return makeCorner ? { ...rest, corner: true } : rest;
    })
  );
}

/** 1 in the middle of the brush, 0 at its edge. */
const falloff = (p: Point2D, center: Point2D, radius: number) => {
  const d = Math.hypot(p.x - center.x, p.y - center.y) / radius;
  return d >= 1 ? 0 : (1 - d * d) ** 2;
};

/** Adds knots under the brush where they are too far apart for its size. */
function denser(line: VectorStroke, center: Point2D, radius: number): VectorStroke {
  const gap = Math.max(3, radius / 3);
  const n = line.knots.length;
  const segments = lineSegments(line);
  const places: number[] = [];
  segments.forEach(({ p0, c1, c2, p3 }, i) => {
    const length =
      (Math.hypot(p3.x - p0.x, p3.y - p0.y) +
        Math.hypot(c1.x - p0.x, c1.y - p0.y) +
        Math.hypot(c2.x - c1.x, c2.y - c1.y) +
        Math.hypot(p3.x - c2.x, p3.y - c2.y)) /
      2;
    const parts = Math.min(64, Math.ceil(length / gap));
    for (let k = 1; k < parts; k++) {
      const p = evaluateCubicBezier(p0, c1, c2, p3, k / parts);
      if (Math.hypot(p.x - center.x, p.y - center.y) <= radius + gap) places.push(i + k / parts);
    }
  });
  if (places.length === 0 || n + places.length > MAX_KNOTS) return line;
  if (isBezier(line)) {
    // From the end, so that the places before stay valid; within one piece the rest is shorter.
    let out = line;
    let cut = Infinity;
    for (const at of places.reverse()) {
      const i = Math.floor(at);
      const t = at - i;
      const inPiece = Math.floor(cut) === i ? t / (cut - i) : t;
      out = insertKnot(out, i + inPiece).line;
      cut = at;
    }
    return out;
  }
  const knots: VectorKnot[] = [];
  let next = 0;
  line.knots.forEach((k, i) => {
    knots.push(k);
    for (; next < places.length && Math.floor(places[next]) === i; next++) {
      const t = places[next] - i;
      const { p0, c1, c2, p3 } = segments[i];
      knots.push(mixKnots(k, line.knots[(i + 1) % n], t, evaluateCubicBezier(p0, c1, c2, p3, t)));
    }
  });
  return withKnots(line, knots);
}

/** The middle of the curve around each knot: further around for a larger `reach`. */
function averaged(line: VectorStroke, reach: number): Point2D[] {
  const samples = sampleLine(line, 2);
  const loop = isLoop(line);
  const dist = [0];
  for (let i = 1; i < samples.length; i++) {
    dist.push(dist[i - 1] + Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y));
  }
  const total = dist[dist.length - 1];
  const pointAt = (d: number): Point2D => {
    const want = loop && total > 0 ? ((d % total) + total) % total : clamp(d, 0, total);
    let lo = 0;
    let hi = dist.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (dist[mid] <= want) lo = mid;
      else hi = mid;
    }
    const t = (want - dist[lo]) / Math.max(1e-6, dist[hi] - dist[lo]);
    return { x: mix(samples[lo].x, samples[hi].x, t), y: mix(samples[lo].y, samples[hi].y, t) };
  };
  const cornersAt = line.knots.flatMap((k, i) => (k.corner ? [i] : []));
  let s = 0;
  const places = line.knots.map((_, i) => {
    while (s < samples.length - 1 && samples[s].at < i) s++;
    return dist[s];
  });
  return line.knots.map((k, i) => {
    if (k.corner) return k;
    // Ends and corners stay: the reach gets shorter towards them.
    let half = reach;
    if (loop) half = Math.min(half, total / 4);
    else half = Math.min(half, places[i], total - places[i]);
    for (const c of cornersAt) half = Math.min(half, Math.abs(places[c] - places[i]));
    if (half < 0.5) return k;
    let [x, y, sum] = [0, 0, 0];
    for (let step = -6; step <= 6; step++) {
      const w = 1 - Math.abs(step) / 7;
      const p = pointAt(places[i] + (half * step) / 6);
      x += p.x * w;
      y += p.y * w;
      sum += w;
    }
    return { x: x / sum, y: y / sum };
  });
}

function smoothedBy(line: VectorStroke, reach: number, amountAt: (k: VectorKnot) => number): VectorStroke {
  const target = averaged(line, reach);
  let changed = false;
  const knots = line.knots.map((k, i) => {
    const amount = amountAt(k);
    if (amount <= 0) return k;
    const [dx, dy] = [(target[i].x - k.x) * amount, (target[i].y - k.y) * amount];
    if (Math.abs(dx) + Math.abs(dy) < 1e-4) return k;
    changed = true;
    return movedKnot(k, dx, dy);
  });
  return changed ? withKnots(line, knots) : line;
}

/** Smooths a whole line. `strength` 0..1. */
export function smoothLine(line: VectorStroke, strength: number): VectorStroke {
  if (line.knots.length < 3) return line;
  return smoothedBy(line, 6 + 54 * clamp(strength, 0, 1), () => 1);
}

export interface LineDab {
  kind: LineBrushKind;
  center: Point2D;
  radius: number;
  /** 0..1 */
  strength: number;
  /** Less instead of more; does nothing for bending and smoothing. */
  isLess?: boolean;
  /** How far the brush moved, for bending. */
  dx?: number;
  dy?: number;
}

/** One touch of a line brush. */
export function dabLine(line: VectorStroke, dab: LineDab): VectorStroke {
  const { kind, center, strength, isLess, dx = 0, dy = 0 } = dab;
  const radius = Math.max(1, dab.radius);
  if (line.deleted || line.knots.length < 2 || !isNear(line, center, radius)) return line;
  const hit = closestOnLine(line, center);
  if (!hit || hit.distance > radius) return line;
  if (kind === 'bend' && dx === 0 && dy === 0) return line;
  const dense = denser(line, center, radius);
  if (kind === 'smooth') {
    return smoothedBy(dense, radius / 2, (k) => falloff(k, center, radius) * clamp(strength, 0, 1));
  }
  let changed = false;
  const knots = dense.knots.map((k) => {
    const w = falloff(k, center, radius);
    if (w <= 0) return k;
    changed = true;
    if (kind === 'bend') {
      // Handles move on their own: the direction of the line changes with its shape.
      const pushed = (p: Point2D): Point2D => {
        const share = falloff(p, center, radius) * clamp(strength, 0, 1);
        return { x: p.x + dx * share, y: p.y + dy * share };
      };
      const next = { ...k, ...pushed(k) };
      if (k.handleIn) next.handleIn = pushed(k.handleIn);
      if (k.handleOut) next.handleOut = pushed(k.handleOut);
      return next;
    }
    const step = 0.2 * clamp(strength, 0, 1) * w * (isLess ? -1 : 1);
    if (kind === 'opacity') return { ...k, alpha: clamp((k.alpha ?? 1) + step, 0, 1) };
    const before = k.thick ?? 1;
    const thick = clamp(before * Math.exp(step), MIN_THICK, MAX_THICK);
    return { ...k, thick, width: (k.width * thick) / before };
  });
  return changed ? withKnots(dense, knots) : line;
}

/** Removes knots the line looks the same without. `tolerance` is in canvas pixels. */
export function simplifyLine(line: VectorStroke, tolerance: number): VectorStroke {
  const { knots } = line;
  if (isBezier(line) || knots.length < 3) return line;
  const keep = new Set([0, knots.length - 1]);
  knots.forEach((k, i) => k.corner && keep.add(i));
  if (isLoop(line)) keep.add(Math.floor(knots.length / 2));
  const error = (k: VectorKnot, a: VectorKnot, b: VectorKnot) => {
    const { distance, t } = pointToSegmentDistance(k.x, k.y, a.x, a.y, b.x, b.y);
    const width = Math.abs(k.width - mix(a.width, b.width, t)) / 2;
    const alpha = Math.abs((k.alpha ?? 1) - mix(a.alpha ?? 1, b.alpha ?? 1, t)) * 10;
    return Math.max(distance, width, alpha);
  };
  const stops = [...keep].sort((a, b) => a - b);
  const todo = stops.slice(1).map((to, i) => [stops[i], to]);
  while (todo.length > 0) {
    const [from, to] = todo.pop()!;
    let worst = tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const e = error(knots[i], knots[from], knots[to]);
      if (e > worst) [worst, at] = [e, i];
    }
    if (at < 0) continue;
    keep.add(at);
    todo.push([from, at], [at, to]);
  }
  if (keep.size === knots.length) return line;
  return withKnots(
    line,
    knots.filter((_, i) => keep.has(i))
  );
}

/** Another brush size for the whole line; thinner and thicker places stay so. */
export function withThickness(line: VectorStroke, baseWidth: number): VectorStroke {
  const next = clamp(baseWidth, 0.5, 2000);
  if (next === line.baseWidth) return line;
  const ratio = line.baseWidth > 0 ? next / line.baseWidth : 0;
  const knots = line.knots.map((k) => ({ ...k, width: ratio ? k.width * ratio : next * (k.thick ?? 1) }));
  return withKnots({ ...line, baseWidth: next }, knots);
}
