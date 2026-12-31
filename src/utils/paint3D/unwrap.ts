/**
 * Automatic UVs for painting. A mesh is cut into charts that are nearly flat, every chart is laid on its
 * plane, and the charts are packed into one square without overlaps.
 *
 * Vertices on a cut are needed once per chart. The copies are added at the end, so everything that knows
 * the vertices of a model by number (body sliders, bones, face parts) goes on working.
 */

export interface UnwrapInput {
  position: ArrayLike<number>;
  /** Triangles; without it every three vertices are one */
  index: ArrayLike<number> | null;
}

export interface PaintLayout {
  /** Two per vertex, copies included */
  uv: Float32Array;
  index: Uint32Array;
  /** For every added vertex, the one it is a copy of */
  splitFrom: Uint32Array;
}

/** Atlas size the gaps between charts are made for */
const REFERENCE = 2048;
const GAP = 5;
/** A chart takes triangles that lean less than this from it */
const GROW_COS = Math.cos((52 * Math.PI) / 180);
const MERGE_COS = Math.cos((78 * Math.PI) / 180);

/** Vertices at the same place get the same number, whatever their normals. */
export function weldPositions(position: ArrayLike<number>): { ids: Uint32Array; count: number } {
  const n = position.length / 3;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n * 3; i++) {
    if (position[i] < min) min = position[i];
    if (position[i] > max) max = position[i];
  }
  const step = Math.max(1e-12, (max - min) * 1e-7);
  let bits = 4;
  while (1 << bits < n * 2) bits++;
  const mask = (1 << bits) - 1;
  const table = new Int32Array(1 << bits).fill(-1);
  const ids = new Uint32Array(n);
  const q = new Int32Array(n * 3);
  for (let i = 0; i < n * 3; i++) q[i] = Math.round((position[i] - min) / step);
  let count = 0;
  for (let v = 0; v < n; v++) {
    const [x, y, z] = [q[v * 3], q[v * 3 + 1], q[v * 3 + 2]];
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
    h = (h ^ (h >>> 15)) & mask;
    for (;;) {
      const other = table[h];
      if (other < 0) {
        table[h] = v;
        ids[v] = count++;
        break;
      }
      if (q[other * 3] === x && q[other * 3 + 1] === y && q[other * 3 + 2] === z) {
        ids[v] = ids[other];
        break;
      }
      h = (h + 1) & mask;
    }
  }
  return { ids, count };
}

/** For every side of every triangle, the triangle beyond it, or -1. */
export function triangleNeighbors(index: ArrayLike<number>, ids: Uint32Array, count: number): Int32Array {
  const sides = index.length;
  const next = new Int32Array(sides).fill(-1);
  let bits = 4;
  while (1 << bits < sides * 2) bits++;
  const mask = (1 << bits) - 1;
  const table = new Int32Array(1 << bits).fill(-1);
  const keys = new Float64Array(sides);
  for (let s = 0; s < sides; s++) {
    const a = ids[index[s]];
    const b = ids[index[s % 3 === 2 ? s - 2 : s + 1]];
    if (a === b) continue;
    const key = Math.min(a, b) * count + Math.max(a, b);
    keys[s] = key;
    let h = (Math.imul(Math.min(a, b), 73856093) ^ Math.imul(Math.max(a, b), 19349663)) >>> 0;
    h = (h ^ (h >>> 15)) & mask;
    while (table[h] >= 0 && keys[table[h]] !== key) h = (h + 1) & mask;
    const other = table[h];
    if (other < 0) table[h] = s;
    else if (next[other] < 0) {
      next[other] = Math.floor(s / 3);
      next[s] = Math.floor(other / 3);
    }
  }
  return next;
}

/** Calls `visit` with x and y of every texel whose middle is inside the triangle. Stops when it returns true. */
export function eachTexel(
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  width: number, height: number,
  visit: (x: number, y: number) => boolean | void
): boolean {
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (area === 0 || !Number.isFinite(area)) return false;
  if (area < 0) {
    [bx, cx] = [cx, bx];
    [by, cy] = [cy, by];
  }
  const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
  const y1 = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
  const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
  const x1 = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
  // A middle exactly on a shared side belongs to one of the two triangles
  const owns = (dx: number, dy: number) => dy > 0 || (dy === 0 && dx < 0);
  const [o0, o1, o2] = [owns(cx - bx, cy - by), owns(ax - cx, ay - cy), owns(bx - ax, by - ay)];
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const w0 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
      const w1 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
      const w2 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
      if ((w0 > 0 || (w0 === 0 && o0)) && (w1 > 0 || (w1 === 0 && o1)) && (w2 > 0 || (w2 === 0 && o2))) {
        if (visit(x, y)) return true;
      }
    }
  }
  return false;
}

/**
 * Whether a model can be painted on its own UVs. Not if they leave the square or if two places share a part
 * of the texture: paint would show up on both.
 */
export function areUvsPaintable({ position, index }: UnwrapInput, uv: ArrayLike<number> | null | undefined): boolean {
  if (!uv || uv.length / 2 !== position.length / 3) return false;
  for (let i = 0; i < uv.length; i++) if (!(uv[i] >= -0.001 && uv[i] <= 1.001)) return false;
  const size = 1024;
  const seen = new Uint8Array(size * size);
  const corners = index ? index.length : position.length / 3;
  let covered = 0;
  let shared = 0;
  let area = 0;
  let lost = 0;
  for (let i = 0; i + 2 < corners; i += 3) {
    const [a, b, c] = index ? [index[i], index[i + 1], index[i + 2]] : [i, i + 1, i + 2];
    const real = triangleArea(position, a, b, c);
    const [au, av, bu, bv, cu, cv] = [uv[a * 2], uv[a * 2 + 1], uv[b * 2], uv[b * 2 + 1], uv[c * 2], uv[c * 2 + 1]];
    area += real;
    if (Math.abs((bu - au) * (cv - av) - (bv - av) * (cu - au)) < 1e-12) lost += real;
    eachTexel(au * size, av * size, bu * size, bv * size, cu * size, cv * size, size, size, (x, y) => {
      if (seen[y * size + x]) shared++;
      else {
        seen[y * size + x] = 1;
        covered++;
      }
    });
  }
  return covered > size * size * 0.01 && shared < covered * 0.004 && lost < area * 0.01;
}

export function triangleArea(p: ArrayLike<number>, a: number, b: number, c: number): number {
  const [ax, ay, az] = [p[a * 3], p[a * 3 + 1], p[a * 3 + 2]];
  const [ux, uy, uz] = [p[b * 3] - ax, p[b * 3 + 1] - ay, p[b * 3 + 2] - az];
  const [vx, vy, vz] = [p[c * 3] - ax, p[c * 3 + 1] - ay, p[c * 3 + 2] - az];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

interface Chart {
  tris: number[];
  normal: [number, number, number];
  /** Texels per unit, before the common factor */
  weight: number;
  w: number;
  h: number;
  /** Plane axes and where the box starts on them */
  ux: number[];
  uy: number[];
  min: [number, number];
}

/** Lays the boxes out in a square of `side`. Null if they don't fit. */
export function packBoxes(boxes: ReadonlyArray<{ w: number; h: number }>, side: number): Array<[number, number]> | null {
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[b].h - boxes[a].h || boxes[b].w - boxes[a].w || a - b);
  const out = new Array<[number, number]>(boxes.length);
  // The skyline: spans of the bottom edge and how high they are filled
  let line: Array<{ x: number; y: number; w: number }> = [{ x: 0, y: 0, w: side }];
  for (const i of order) {
    const { w, h } = boxes[i];
    let best = -1;
    let bestY = Infinity;
    for (let s = 0; s < line.length; s++) {
      const x = line[s].x;
      if (x + w > side) break;
      let y = 0;
      for (let k = s; k < line.length && line[k].x < x + w; k++) y = Math.max(y, line[k].y);
      if (y + h <= side && y < bestY) {
        best = s;
        bestY = y;
      }
    }
    if (best < 0) return null;
    const x = line[best].x;
    out[i] = [x, bestY];
    const next: typeof line = [];
    for (const span of line) {
      const end = span.x + span.w;
      if (end <= x || span.x >= x + w) {
        next.push(span);
        continue;
      }
      if (span.x < x) next.push({ x: span.x, y: span.y, w: x - span.x });
      if (end > x + w) next.push({ x: x + w, y: span.y, w: end - x - w });
    }
    next.push({ x, y: bestY + h, w });
    next.sort((a, b) => a.x - b.x);
    line = [];
    for (const span of next) {
      const last = line[line.length - 1];
      if (last && last.y === span.y) last.w += span.w;
      else line.push(span);
    }
  }
  return out;
}

export function unwrapMesh({ position, index: given }: UnwrapInput): PaintLayout {
  const vertices = position.length / 3;
  const index = given ? Uint32Array.from(given) : Uint32Array.from({ length: vertices }, (_, i) => i);
  const count = Math.floor(index.length / 3);
  const { ids, count: points } = weldPositions(position);
  const neighbors = triangleNeighbors(index, ids, points);

  const normals = new Float32Array(count * 3);
  const areas = new Float32Array(count);
  let total = 0;
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3];
    const [ux, uy, uz] = [position[b] - position[a], position[b + 1] - position[a + 1], position[b + 2] - position[a + 2]];
    const [vx, vy, vz] = [position[c] - position[a], position[c + 1] - position[a + 1], position[c + 2] - position[a + 2]];
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(x, y, z);
    areas[t] = length / 2;
    total += length / 2;
    if (length > 0) {
      normals[t * 3] = x / length;
      normals[t * 3 + 1] = y / length;
      normals[t * 3 + 2] = z / length;
    }
  }
  if (total <= 0) return { uv: new Float32Array(vertices * 2), index, splitFrom: new Uint32Array(0) };

  const chartOf = new Int32Array(count).fill(-1);
  const lean = (t: number, n: readonly number[]) => normals[t * 3] * n[0] + normals[t * 3 + 1] * n[1] + normals[t * 3 + 2] * n[2];

  /** Grows charts over the given triangles, always taking the triangle that leans least. */
  const grow = (from: Iterable<number>, cos: number): Array<{ tris: number[]; normal: [number, number, number] }> => {
    const grown: Array<{ tris: number[]; normal: [number, number, number] }> = [];
    const BUCKETS = 24;
    for (const seed of from) {
      if (chartOf[seed] !== -1) continue;
      const id = nextChart++;
      const sum: [number, number, number] = [0, 0, 0];
      const n: [number, number, number] = [normals[seed * 3], normals[seed * 3 + 1], normals[seed * 3 + 2]];
      const tris: number[] = [];
      const queue: number[][] = Array.from({ length: BUCKETS }, () => []);
      queue[0].push(seed);
      let low = 0;
      while (low < BUCKETS) {
        const t = queue[low].pop();
        if (t === undefined) {
          low++;
          continue;
        }
        if (chartOf[t] !== -1) continue;
        // The chart may have turned away since this one was queued
        if (tris.length && areas[t] > 0 && lean(t, n) < cos) continue;
        chartOf[t] = id;
        tris.push(t);
        for (let k = 0; k < 3; k++) sum[k] += normals[t * 3 + k] * areas[t];
        const length = Math.hypot(...sum);
        if (length > 0) for (let k = 0; k < 3; k++) n[k] = sum[k] / length;
        for (let k = 0; k < 3; k++) {
          const o = neighbors[t * 3 + k];
          if (o < 0 || chartOf[o] !== -1) continue;
          const d = areas[o] > 0 ? lean(o, n) : 1;
          if (d < cos) continue;
          const bucket = Math.min(BUCKETS - 1, Math.max(0, Math.floor(((1 - d) / (1 - cos)) * BUCKETS)));
          queue[bucket].push(o);
          if (bucket < low) low = bucket;
        }
      }
      grown.push({ tris, normal: n });
    }
    return grown;
  };

  let nextChart = 0;
  const all = function* () {
    for (let t = 0; t < count; t++) yield t;
  };
  let parts = grow(all(), GROW_COS);

  // Crumbs join the neighbor they share the longest border with, so there are fewer seams
  const crumb = total * 0.0004;
  const byId = new Map(parts.map((p) => [chartOf[p.tris[0]], p]));
  const areaOf = (p: { tris: number[] }) => p.tris.reduce((sum, t) => sum + areas[t], 0);
  for (const [id, part] of [...byId].sort((a, b) => a[1].tris.length - b[1].tris.length)) {
    if (part.tris.length > 4000 || areaOf(part) > crumb) continue;
    const borders = new Map<number, number>();
    for (const t of part.tris) {
      for (let k = 0; k < 3; k++) {
        const o = neighbors[t * 3 + k];
        if (o < 0 || chartOf[o] === id) continue;
        const [a, b] = [index[t * 3 + k] * 3, index[t * 3 + ((k + 1) % 3)] * 3];
        const side = Math.hypot(position[a] - position[b], position[a + 1] - position[b + 1], position[a + 2] - position[b + 2]);
        borders.set(chartOf[o], (borders.get(chartOf[o]) ?? 0) + side);
      }
    }
    for (const [other] of [...borders].sort((a, b) => b[1] - a[1])) {
      const into = byId.get(other);
      if (!into || !part.tris.every((t) => areas[t] === 0 || lean(t, into.normal) > MERGE_COS)) continue;
      for (const t of part.tris) {
        chartOf[t] = other;
        into.tris.push(t);
      }
      byId.delete(id);
      break;
    }
  }
  parts = [...byId.values()];

  const averageTriangle = total / count;
  const layOut = (part: { tris: number[]; normal: [number, number, number] }): Chart => {
    const { tris, normal: n } = part;
    // Any axis across the normal, then the turn that gives the smallest box
    const helper = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const cross = (a: readonly number[], b: readonly number[]) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    let e1 = cross(helper, n);
    const l = Math.hypot(...e1) || 1;
    e1 = e1.map((v) => v / l);
    const e2 = cross(n, e1);
    const box = (x: readonly number[], y: readonly number[]) => {
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const t of tris) {
        for (let k = 0; k < 3; k++) {
          const v = index[t * 3 + k] * 3;
          const px = position[v] * x[0] + position[v + 1] * x[1] + position[v + 2] * x[2];
          const py = position[v] * y[0] + position[v + 1] * y[1] + position[v + 2] * y[2];
          if (px < b[0]) b[0] = px;
          if (py < b[1]) b[1] = py;
          if (px > b[2]) b[2] = px;
          if (py > b[3]) b[3] = py;
        }
      }
      return b;
    };
    let best: { ux: number[]; uy: number[]; b: number[] } | null = null;
    const turns = tris.length > 20000 ? 4 : 9;
    for (let i = 0; i < turns; i++) {
      const angle = (i / turns) * (Math.PI / 2);
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const ux = e1.map((v, k) => v * cos + e2[k] * sin);
      const uy = e2.map((v, k) => v * cos - e1[k] * sin);
      const b = box(ux, uy);
      if (!best || (b[2] - b[0]) * (b[3] - b[1]) < (best.b[2] - best.b[0]) * (best.b[3] - best.b[1]) * 0.999) best = { ux, uy, b };
    }
    let { ux, uy, b } = best!;
    if (b[2] - b[0] > b[3] - b[1]) {
      // Standing boxes pack better. Turned, not mirrored.
      [ux, uy] = [uy.map((v) => -v), ux];
      b = [-b[3], b[0], -b[1], b[2]];
    }
    // Where the model has more triangles, a face or a hand, there is more to paint
    const area = areaOf(part);
    const weight = area > 0 ? Math.min(2.2, Math.max(0.75, (averageTriangle / (area / tris.length)) ** 0.25)) : 1;
    return { tris, normal: n, weight, ux, uy, min: [b[0], b[1]], w: b[2] - b[0], h: b[3] - b[1] };
  };

  let charts = parts.map(layOut);
  const boxArea = () => charts.reduce((sum, c) => sum + c.w * c.h * c.weight ** 2, 0);
  let scale = Math.sqrt((REFERENCE * REFERENCE * 0.8) / Math.max(1e-12, boxArea()));

  // A chart that folds over itself loses the triangles that land on taken texels; they start charts of their own
  const owner = new Int32Array(REFERENCE * REFERENCE);
  const finished: Chart[] = [];
  for (let round = 0; charts.length; round++) {
    const evicted: number[] = [];
    for (const chart of charts) {
      const s = scale * chart.weight;
      const fit = Math.min(1, (REFERENCE - 2) / Math.max(1, chart.w * s, chart.h * s));
      const k = s * fit;
      const [w, h] = [Math.ceil(chart.w * k) + 1, Math.ceil(chart.h * k) + 1];
      owner.fill(0, 0, w * h);
      const at = (v: number, axis: readonly number[], min: number) =>
        (position[v * 3] * axis[0] + position[v * 3 + 1] * axis[1] + position[v * 3 + 2] * axis[2] - min) * k;
      const kept: number[] = [];
      for (const t of chart.tris) {
        const [a, b, c] = [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]];
        const corners: [number, number, number, number, number, number] = [
          at(a, chart.ux, chart.min[0]), at(a, chart.uy, chart.min[1]),
          at(b, chart.ux, chart.min[0]), at(b, chart.uy, chart.min[1]),
          at(c, chart.ux, chart.min[0]), at(c, chart.uy, chart.min[1]),
        ];
        const taken = kept.length > 0 && eachTexel(...corners, w, h, (x, y) => owner[y * w + x] !== 0);
        if (taken) {
          evicted.push(t);
          continue;
        }
        eachTexel(...corners, w, h, (x, y) => void (owner[y * w + x] = t + 1));
        kept.push(t);
      }
      finished.push(kept.length === chart.tris.length ? chart : layOut({ tris: kept, normal: chart.normal }));
    }
    if (!evicted.length) break;
    for (const t of evicted) chartOf[t] = -1;
    charts = grow(evicted, round < 6 ? GROW_COS : 0.999).map(layOut);
  }
  charts = finished;

  scale = Math.sqrt((REFERENCE * REFERENCE * 0.85) / Math.max(1e-12, boxArea()));
  let places: Array<[number, number]> | null = null;
  for (let attempt = 0; attempt < 200; attempt++) {
    const boxes = charts.map((c) => ({
      w: Math.ceil(c.w * scale * c.weight) + GAP * 2,
      h: Math.ceil(c.h * scale * c.weight) + GAP * 2,
    }));
    places = boxes.some((b) => b.w > REFERENCE || b.h > REFERENCE) ? null : packBoxes(boxes, REFERENCE);
    if (places) break;
    scale *= 0.965;
  }
  if (!places) throw new Error('The model is too fragmented to lay out for painting.');

  const uvs: number[] = new Array(vertices * 2).fill(0);
  const splitFrom: number[] = [];
  const used = new Uint8Array(vertices);
  const outIndex = new Uint32Array(index.length);
  const own = new Map<number, number>();
  charts.forEach((chart, i) => {
    own.clear();
    const k = scale * chart.weight;
    const [ox, oy] = [places![i][0] + GAP, places![i][1] + GAP];
    for (const t of chart.tris) {
      for (let c = 0; c < 3; c++) {
        const v = index[t * 3 + c];
        let to = own.get(v);
        if (to === undefined) {
          if (used[v]) {
            to = vertices + splitFrom.length;
            splitFrom.push(v);
          } else {
            used[v] = 1;
            to = v;
          }
          own.set(v, to);
          const [x, y, z] = [position[v * 3], position[v * 3 + 1], position[v * 3 + 2]];
          uvs[to * 2] = ((x * chart.ux[0] + y * chart.ux[1] + z * chart.ux[2] - chart.min[0]) * k + ox) / REFERENCE;
          uvs[to * 2 + 1] = ((x * chart.uy[0] + y * chart.uy[1] + z * chart.uy[2] - chart.min[1]) * k + oy) / REFERENCE;
        }
        outIndex[t * 3 + c] = to;
      }
    }
  });
  return { uv: Float32Array.from(uvs), index: outIndex, splitFrom: Uint32Array.from(splitFrom) };
}
