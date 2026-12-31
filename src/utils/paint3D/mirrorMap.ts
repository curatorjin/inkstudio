/** Finds for every vertex the place on the other side of the model, so strokes can be mirrored in any pose. */

export interface MirrorInput {
  /** Rest pose, all parts in one space */
  position: Float32Array;
  index: Uint32Array;
}

export interface MirrorMap {
  /** Three vertices of the triangle the mirrored point lies on */
  vertices: Uint32Array;
  /** How much of each, all 0 where the model has no other side */
  weights: Float32Array;
}

/** Closest point of a triangle as shares of its corners (Ericson, Real-Time Collision Detection) */
export function closestOnTriangle(
  p: ArrayLike<number>, px: number, py: number, pz: number, a: number, b: number, c: number, out: Float64Array
): number {
  const [ax, ay, az] = [p[a * 3], p[a * 3 + 1], p[a * 3 + 2]];
  const [abx, aby, abz] = [p[b * 3] - ax, p[b * 3 + 1] - ay, p[b * 3 + 2] - az];
  const [acx, acy, acz] = [p[c * 3] - ax, p[c * 3 + 1] - ay, p[c * 3 + 2] - az];
  const [apx, apy, apz] = [px - ax, py - ay, pz - az];
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  const ab2 = abx * abx + aby * aby + abz * abz;
  const ac2 = acx * acx + acy * acy + acz * acz;
  const abac = abx * acx + aby * acy + abz * acz;
  const [d3, d4] = [d1 - ab2, d2 - abac];
  const [d5, d6] = [d1 - abac, d2 - ac2];
  let v = 0;
  let w = 0;
  const vc = d1 * d4 - d3 * d2;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  if (d1 <= 0 && d2 <= 0) {
    // corner a
  } else if (d3 >= 0 && d4 <= d3) v = 1;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3 || 1);
  else if (d6 >= 0 && d5 <= d6) w = 1;
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6 || 1);
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    w = (d4 - d3) / (d4 - d3 + (d5 - d6) || 1);
    v = 1 - w;
  } else {
    const denominator = 1 / (va + vb + vc || 1);
    v = vb * denominator;
    w = vc * denominator;
  }
  out[0] = 1 - v - w;
  out[1] = v;
  out[2] = w;
  return Math.hypot(apx - abx * v - acx * w, apy - aby * v - acy * w, apz - abz * v - acz * w);
}

/** Triangles sorted into boxes of space */
class TriangleGrid {
  readonly min = [Infinity, Infinity, Infinity];
  readonly cell: number;
  readonly size: [number, number, number];
  readonly diagonal: number;
  private readonly start: Uint32Array;
  private readonly items: Uint32Array;
  private readonly normal: Float32Array;
  private readonly bary = new Float64Array(3);

  constructor(private readonly p: Float32Array, private readonly index: Uint32Array) {
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i++) {
      const k = i % 3;
      if (p[i] < this.min[k]) this.min[k] = p[i];
      if (p[i] > max[k]) max[k] = p[i];
    }
    const extent = max.map((v, k) => v - this.min[k]);
    this.diagonal = Math.hypot(...extent) || 1;
    const triangles = index.length / 3;
    const across = Math.min(128, Math.max(4, Math.round(Math.sqrt(triangles) / 3)));
    this.cell = Math.max(...extent) / across || 1;
    this.size = extent.map((e) => Math.max(1, Math.ceil(e / this.cell + 1e-6))) as [number, number, number];
    this.normal = new Float32Array(triangles * 3);
    const cells = this.size[0] * this.size[1] * this.size[2];
    const counts = new Uint32Array(cells + 1);
    const each = (visit: (cell: number, t: number) => void) => {
      for (let t = 0; t < triangles; t++) {
        const lo = [0, 0, 0];
        const hi = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          const [a, b, c] = [p[index[t * 3] * 3 + k], p[index[t * 3 + 1] * 3 + k], p[index[t * 3 + 2] * 3 + k]];
          lo[k] = this.at(Math.min(a, b, c), k);
          hi[k] = this.at(Math.max(a, b, c), k);
        }
        for (let z = lo[2]; z <= hi[2]; z++) {
          for (let y = lo[1]; y <= hi[1]; y++) {
            for (let x = lo[0]; x <= hi[0]; x++) visit((z * this.size[1] + y) * this.size[0] + x, t);
          }
        }
      }
    };
    each((cell) => counts[cell + 1]++);
    for (let i = 0; i < cells; i++) counts[i + 1] += counts[i];
    this.start = counts;
    this.items = new Uint32Array(counts[cells]);
    const fill = counts.slice();
    each((cell, t) => (this.items[fill[cell]++] = t));
    for (let t = 0; t < triangles; t++) {
      const [a, b, c] = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3];
      const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
      const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const l = Math.hypot(x, y, z) || 1;
      this.normal.set([x / l, y / l, z / l], t * 3);
    }
  }

  private at(value: number, k: number): number {
    return Math.min(this.size[k] - 1, Math.max(0, Math.floor((value - this.min[k]) / this.cell)));
  }

  /** Closest triangle that faces about the same way, or null if none is within `reach` */
  closest(x: number, y: number, z: number, n: readonly number[], reach: number, bary: Float32Array, to: number): { t: number; d: number } | null {
    let best = -1;
    let bestScore = reach;
    let bestDistance = reach;
    const [cx, cy, cz] = [this.at(x, 0), this.at(y, 1), this.at(z, 2)];
    const rings = Math.ceil(reach / this.cell) + 1;
    const facing = this.diagonal * 0.01;
    for (let ring = 0; ring <= rings; ring++) {
      if (best >= 0 && bestScore <= (ring - 1) * this.cell) break;
      for (let k = Math.max(0, cz - ring); k <= Math.min(this.size[2] - 1, cz + ring); k++) {
        for (let j = Math.max(0, cy - ring); j <= Math.min(this.size[1] - 1, cy + ring); j++) {
          const shell = Math.abs(k - cz) === ring || Math.abs(j - cy) === ring;
          for (let i = Math.max(0, cx - ring); i <= Math.min(this.size[0] - 1, cx + ring); i++) {
            if (!shell && Math.abs(i - cx) !== ring) continue;
            const cell = (k * this.size[1] + j) * this.size[0] + i;
            for (let at = this.start[cell]; at < this.start[cell + 1]; at++) {
              const t = this.items[at];
              const d = closestOnTriangle(this.p, x, y, z, this.index[t * 3], this.index[t * 3 + 1], this.index[t * 3 + 2], this.bary);
              const dot = this.normal[t * 3] * n[0] + this.normal[t * 3 + 1] * n[1] + this.normal[t * 3 + 2] * n[2];
              const score = d + (dot < 0 ? facing : 0);
              if (score >= bestScore) continue;
              best = t;
              bestScore = score;
              bestDistance = d;
              bary.set(this.bary, to);
            }
          }
        }
      }
    }
    return best < 0 ? null : { t: best, d: bestDistance };
  }
}

function vertexNormals({ position: p, index }: MirrorInput): Float32Array {
  const out = new Float32Array(p.length);
  for (let i = 0; i + 2 < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v + k] += n[k];
  }
  return out;
}

export function buildMirrorMap(input: MirrorInput): MirrorMap {
  const { position: p, index } = input;
  const count = p.length / 3;
  const vertices = new Uint32Array(count * 3);
  const weights = new Float32Array(count * 3);
  if (index.length < 3) return { vertices, weights };
  const grid = new TriangleGrid(p, index);
  const normals = vertexNormals(input);
  const reach = grid.diagonal * 0.04;
  const center = [0, 1, 2].map((k) => grid.min[k] + (maxOf(p, k) - grid.min[k]) / 2);

  const find = (v: number, axis: 0 | 2, plane: number) => {
    const at = [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
    const n = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]];
    at[axis] = 2 * plane - at[axis];
    n[axis] = -n[axis];
    return grid.closest(at[0], at[1], at[2], n, reach, weights, v * 3);
  };

  // Left and right are along x, unless the model came in turned by 90 degrees
  let best = { axis: 0 as 0 | 2, plane: center[0], error: Infinity };
  for (const axis of [0, 2] as const) {
    for (const plane of new Set([center[axis], 0])) {
      let error = 0;
      const step = Math.max(1, Math.floor(count / 400));
      let tried = 0;
      for (let v = 0; v < count; v += step, tried++) error += find(v, axis, plane)?.d ?? reach * 2;
      error = error / tried + (axis === 2 ? grid.diagonal * 0.0005 : 0);
      if (error < best.error) best = { axis, plane, error };
    }
  }
  weights.fill(0);
  for (let v = 0; v < count; v++) {
    const hit = find(v, best.axis, best.plane);
    if (hit) for (let k = 0; k < 3; k++) vertices[v * 3 + k] = index[hit.t * 3 + k];
    else weights.fill(0, v * 3, v * 3 + 3);
  }
  return { vertices, weights };
}

function maxOf(p: Float32Array, k: number): number {
  let max = -Infinity;
  for (let i = k; i < p.length; i += 3) if (p[i] > max) max = p[i];
  return max;
}
