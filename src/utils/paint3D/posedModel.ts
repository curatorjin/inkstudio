import * as THREE from 'three';
import { inBackground } from './geometryWorker';
import { buildMirrorMap, type MirrorMap } from './mirrorMap';
import { computeNormalsAcrossSplits, originalGeometry, posePositions, splitOf } from './paintLayout';
import type { FrameView } from './frameView';

export interface ModelPart {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  /** Where its vertices and triangle corners start among those of the whole model */
  vertexStart: number;
  cornerStart: number;
  cornerCount: number;
}

export interface SurfacePoint {
  /** Triangle of the whole model and shares of its corners */
  triangle: number;
  shares: [number, number, number];
  /** Distance from the camera along its line of sight */
  depth: number;
}

const GRID = 64;

/** All meshes of a model as one surface, in the pose they have now. */
export class PosedModel {
  readonly parts: ModelPart[] = [];
  readonly index: Uint32Array;
  readonly uv: Float32Array;
  readonly position: Float32Array<ArrayBuffer>;
  readonly normal: Float32Array<ArrayBuffer>;
  /** Longest side of the box around the model */
  size = 1;
  private mirror: MirrorMap | null = null;
  private loadingMirror: Promise<void> | null = null;

  constructor(meshes: readonly THREE.Mesh[], private readonly restOf: (mesh: THREE.Mesh) => ArrayLike<number> | null) {
    let vertices = 0;
    let corners = 0;
    for (const mesh of meshes) {
      const geometry = originalGeometry(mesh);
      const cornerCount = geometry.index?.count ?? geometry.attributes.position.count;
      this.parts.push({ mesh, geometry, vertexStart: vertices, cornerStart: corners, cornerCount });
      vertices += geometry.attributes.position.count;
      corners += cornerCount;
    }
    this.index = new Uint32Array(corners);
    this.uv = new Float32Array(vertices * 2);
    this.position = new Float32Array(vertices * 3);
    this.normal = new Float32Array(vertices * 3);
    for (const { geometry, vertexStart, cornerStart, cornerCount } of this.parts) {
      for (let i = 0; i < cornerCount; i++) {
        this.index[cornerStart + i] = (geometry.index ? geometry.index.getX(i) : i) + vertexStart;
      }
      this.uv.set(geometry.attributes.paintUv.array, vertexStart * 2);
      if (!geometry.attributes.normal) {
        // Faceted models come without: the display computes them per pixel, painting needs them per vertex
        computeNormalsAcrossSplits(geometry);
      }
    }
  }

  get triangles(): number {
    return this.index.length / 3;
  }

  partOf(triangle: number): ModelPart {
    return this.parts.find((p) => triangle * 3 < p.cornerStart + p.cornerCount)!;
  }

  /** Takes over the pose the model has on the stage now. */
  update(): void {
    let [min, max] = [new THREE.Vector3(Infinity, Infinity, Infinity), new THREE.Vector3(-Infinity, -Infinity, -Infinity)];
    const p = new THREE.Vector3();
    for (const { mesh, geometry, vertexStart } of this.parts) {
      const count = geometry.attributes.position.count;
      const own = this.position.subarray(vertexStart * 3, (vertexStart + count) * 3);
      posePositions(mesh, geometry, this.normal.subarray(vertexStart * 3, (vertexStart + count) * 3), own);
      for (let i = 0; i < own.length; i += 3) {
        p.set(own[i], own[i + 1], own[i + 2]);
        min = min.min(p);
        max = max.max(p);
      }
    }
    this.size = Math.max(max.x - min.x, max.y - min.y, max.z - min.z) || 1;
  }

  private mirrorInput(): { position: Float32Array; index: Uint32Array } {
    const position = new Float32Array(this.position.length);
    const at = new THREE.Vector3();
    // Bones may be posed already, so skinned parts are taken from where they were bound to them
    const root = this.parts[0].mesh.parent;
    const toRoot = root ? root.matrixWorld.clone().invert() : new THREE.Matrix4();
    for (const { mesh, geometry, vertexStart } of this.parts) {
      const skinned = mesh as THREE.SkinnedMesh;
      const matrix = skinned.isSkinnedMesh
        ? skinned.bindMatrix
        : new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld);
      const rest = this.restOf(mesh);
      const own = geometry.attributes.position;
      const split = splitOf(geometry);
      for (let v = 0; v < own.count; v++) {
        const from = split && v >= split.count ? split.from[v - split.count] : v;
        if (rest) at.fromArray(rest as number[], from * 3);
        else at.fromBufferAttribute(own, from);
        at.applyMatrix4(matrix).toArray(position, (vertexStart + v) * 3);
      }
    }
    return { position, index: this.index };
  }

  get hasMirror(): boolean {
    return this.mirror !== null;
  }

  loadMirror(): Promise<void> {
    if (this.mirror) return Promise.resolve();
    this.loadingMirror ??= inBackground('mirror', this.mirrorInput()).then(
      (map) => void (this.mirror = map),
      (err) => {
        this.loadingMirror = null;
        throw err;
      }
    );
    return this.loadingMirror;
  }

  buildMirrorNow(): void {
    this.mirror ??= buildMirrorMap(this.mirrorInput());
  }

  /**
   * For every vertex, where its counterpart on the other side is now, and its normal there. The fourth
   * number of a position is 0 if there is no counterpart.
   */
  mirrored(): { position: Float32Array; normal: Float32Array } | null {
    if (!this.mirror) return null;
    const { vertices, weights } = this.mirror;
    const count = this.position.length / 3;
    const position = new Float32Array(count * 4);
    const normal = new Float32Array(count * 3);
    for (let v = 0; v < count; v++) {
      for (let c = 0; c < 3; c++) {
        const w = weights[v * 3 + c];
        const from = vertices[v * 3 + c] * 3;
        for (let k = 0; k < 3; k++) {
          position[v * 4 + k] += w * this.position[from + k];
          normal[v * 3 + k] += w * this.normal[from + k];
        }
        position[v * 4 + 3] += w;
      }
    }
    return { position, normal };
  }

  /** The point on the other side, or null */
  mirrorPoint({ triangle, shares }: Pick<SurfacePoint, 'triangle' | 'shares'>): Pick<SurfacePoint, 'triangle' | 'shares'> | null {
    if (!this.mirror) return null;
    const { vertices, weights } = this.mirror;
    // The counterpart of the closest corner says where to look
    const best = shares.indexOf(Math.max(...shares));
    const corner = this.index[triangle * 3 + best];
    if (weights[corner * 3] + weights[corner * 3 + 1] + weights[corner * 3 + 2] === 0) return null;
    this.byVertex ??= trianglesByVertex(this.index, this.position.length / 3);
    const target = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const v = this.index[triangle * 3 + c];
      for (let k = 0; k < 3; k++) {
        const from = vertices[v * 3 + k];
        for (let i = 0; i < 3; i++) target[i] += shares[c] * weights[v * 3 + k] * this.position[from * 3 + i];
      }
    }
    let out: Pick<SurfacePoint, 'triangle' | 'shares'> | null = null;
    let distance = Infinity;
    const seen = new Set<number>();
    for (let c = 0; c < 3; c++) {
      const v = this.index[triangle * 3 + c];
      for (let k = 0; k < 3; k++) {
        const near = vertices[v * 3 + k];
        for (let i = this.byVertex.start[near]; i < this.byVertex.start[near + 1]; i++) {
          const t = this.byVertex.items[i];
          if (seen.has(t)) continue;
          seen.add(t);
          const found = this.closestShares(t, target);
          if (found.distance < distance) {
            distance = found.distance;
            out = { triangle: t, shares: found.shares };
          }
        }
      }
    }
    return out;
  }

  private byVertex: { start: Uint32Array; items: Uint32Array } | null = null;

  private closestShares(t: number, p: readonly number[]): { shares: [number, number, number]; distance: number } {
    const tri = new THREE.Triangle();
    const [a, b, c] = [this.index[t * 3], this.index[t * 3 + 1], this.index[t * 3 + 2]];
    tri.a.fromArray(this.position, a * 3);
    tri.b.fromArray(this.position, b * 3);
    tri.c.fromArray(this.position, c * 3);
    const at = new THREE.Vector3(p[0], p[1], p[2]);
    const on = tri.closestPointToPoint(at, new THREE.Vector3());
    const shares = tri.getBarycoord(on, new THREE.Vector3());
    return { shares: shares ? [shares.x, shares.y, shares.z] : [1, 0, 0], distance: on.distanceTo(at) };
  }

  /** World position and normal of a point on the surface */
  at({ triangle, shares }: Pick<SurfacePoint, 'triangle' | 'shares'>): { position: THREE.Vector3; normal: THREE.Vector3 } {
    const [position, normal] = [new THREE.Vector3(), new THREE.Vector3()];
    const p = new THREE.Vector3();
    shares.forEach((share, c) => {
      const v = this.index[triangle * 3 + c] * 3;
      position.addScaledVector(p.fromArray(this.position, v), share);
      normal.addScaledVector(p.fromArray(this.normal, v), share);
    });
    return { position, normal: normal.normalize() };
  }
}

export function trianglesByVertex(index: Uint32Array, vertices: number): { start: Uint32Array; items: Uint32Array } {
  const start = new Uint32Array(vertices + 1);
  for (const v of index) start[v + 1]++;
  for (let v = 0; v < vertices; v++) start[v + 1] += start[v];
  const fill = start.slice();
  const items = new Uint32Array(index.length);
  index.forEach((v, i) => (items[fill[v]++] = Math.floor(i / 3)));
  return { start, items };
}

/** A surface as it lies in the picture, to find what is under a point or a rectangle. */
export class ProjectedModel {
  /** x and y in pixels of the frame, and the depth */
  private readonly screen: Float32Array;
  private readonly start = new Uint32Array(GRID * GRID + 1);
  private readonly items: Uint32Array;
  private readonly seen: Uint32Array;
  private stamp = 0;

  constructor(
    private readonly model: PosedModel,
    private readonly frame: FrameView,
    /** Four numbers per vertex: the mirrored surface instead of the surface itself */
    mirrored?: Float32Array
  ) {
    const count = model.position.length / 3;
    this.screen = new Float32Array(count * 3);
    const e = frame.matrix.elements;
    const [source, stride] = mirrored ? [mirrored, 4] : [model.position, 3];
    for (let v = 0; v < count; v++) {
      const [x, y, z] = [source[v * stride], source[v * stride + 1], source[v * stride + 2]];
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      const ok = w > 1e-6 && (!mirrored || mirrored[v * 4 + 3] > 0.99);
      this.screen[v * 3] = ok ? ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w * 0.5 + 0.5) * frame.width : NaN;
      this.screen[v * 3 + 1] = ok ? (0.5 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w * 0.5) * frame.height : NaN;
      this.screen[v * 3 + 2] = w;
    }
    this.seen = new Uint32Array(model.triangles);
    this.eachCell((cell) => this.start[cell + 1]++);
    for (let i = 0; i < GRID * GRID; i++) this.start[i + 1] += this.start[i];
    this.items = new Uint32Array(this.start[GRID * GRID]);
    const fill = this.start.slice();
    this.eachCell((cell, t) => (this.items[fill[cell]++] = t));
  }

  private eachCell(visit: (cell: number, t: number) => void): void {
    const { index } = this.model;
    for (let t = 0; t < index.length / 3; t++) {
      const box = this.boxOf(t);
      if (!box) continue;
      const [x0, y0, x1, y1] = this.cells(box);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) visit(y * GRID + x, t);
    }
  }

  /** Null for triangles outside the frame or behind the camera */
  private boxOf(t: number): [number, number, number, number] | null {
    const { index } = this.model;
    const [a, b, c] = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3];
    const s = this.screen;
    const [x0, x1] = [Math.min(s[a], s[b], s[c]), Math.max(s[a], s[b], s[c])];
    const [y0, y1] = [Math.min(s[a + 1], s[b + 1], s[c + 1]), Math.max(s[a + 1], s[b + 1], s[c + 1])];
    return x1 >= 0 && y1 >= 0 && x0 <= this.frame.width && y0 <= this.frame.height ? [x0, y0, x1, y1] : null;
  }

  private cells([x0, y0, x1, y1]: readonly [number, number, number, number]): [number, number, number, number] {
    const at = (v: number, size: number) => Math.min(GRID - 1, Math.max(0, Math.floor((v / size) * GRID)));
    return [at(x0, this.frame.width), at(y0, this.frame.height), at(x1, this.frame.width), at(y1, this.frame.height)];
  }

  /** Every triangle that may touch the rectangle, given as left, top, right, bottom */
  eachIn(rect: readonly [number, number, number, number], visit: (t: number) => void): void {
    const [x0, y0, x1, y1] = this.cells(rect);
    this.stamp++;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const cell = y * GRID + x;
        for (let i = this.start[cell]; i < this.start[cell + 1]; i++) {
          const t = this.items[i];
          if (this.seen[t] === this.stamp) continue;
          this.seen[t] = this.stamp;
          const box = this.boxOf(t);
          if (box && box[0] <= rect[2] && box[2] >= rect[0] && box[1] <= rect[3] && box[3] >= rect[1]) visit(t);
        }
      }
    }
  }

  /** The front of the surface under a point of the frame */
  pick(x: number, y: number): SurfacePoint | null {
    if (!(x >= 0 && y >= 0 && x <= this.frame.width && y <= this.frame.height)) return null;
    const [cx, cy] = this.cells([x, y, x, y]);
    const { index } = this.model;
    const s = this.screen;
    let best: SurfacePoint | null = null;
    for (let i = this.start[cy * GRID + cx]; i < this.start[cy * GRID + cx + 1]; i++) {
      const t = this.items[i];
      const [a, b, c] = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3];
      const area = (s[b] - s[a]) * (s[c + 1] - s[a + 1]) - (s[b + 1] - s[a + 1]) * (s[c] - s[a]);
      if (!area) continue;
      const wa = ((s[b] - x) * (s[c + 1] - y) - (s[b + 1] - y) * (s[c] - x)) / area;
      const wb = ((s[c] - x) * (s[a + 1] - y) - (s[c + 1] - y) * (s[a] - x)) / area;
      const wc = 1 - wa - wb;
      if (!(wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6)) continue;
      // Even steps in the picture are not even in space
      const [pa, pb, pc] = [wa / s[a + 2], wb / s[b + 2], wc / s[c + 2]];
      const depth = 1 / (pa + pb + pc);
      if (best && depth >= best.depth) continue;
      best = { triangle: t, shares: [pa * depth, pb * depth, pc * depth], depth };
    }
    return best;
  }
}
