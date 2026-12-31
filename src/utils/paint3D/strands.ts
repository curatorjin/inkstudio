import * as THREE from 'three';
import type { ModelPart, PosedModel, SurfacePoint } from './posedModel';
import type { StrandStyle } from './strandStyle';

/** A place on the surface */
export type Tie = Pick<SurfacePoint, 'triangle' | 'shares'>;

export interface StrandPoint extends Tie {
  /** From there to the point, along the triangle's own axes, for a model of scale 1 */
  offset: [number, number, number];
  /** The same from the first point of the stroke, for strokes that hang on it */
  fromRoot: [number, number, number];
  /** Share of the full width, from pen pressure */
  width: number;
}

/** One stroke. All its points are tied to the same mesh of the model. */
export interface Strand {
  /** 0..1, sRGB */
  color: [number, number, number];
  /** Half of the full width, for a model of scale 1 */
  radius: number;
  style: StrandStyle;
  /** The surface under the first point, also after that point was erased */
  root: Tie;
  points: StrandPoint[];
  /** The part of the whole stroke that is left after erasing, 0..1 */
  range: [number, number];
  seed: number;
}

const SIDES = 10;
const MAX_RINGS = 400;

/** Axes of a triangle: along its first side, across, and out of the surface */
function triangleAxes(positions: ArrayLike<number>, a: number, b: number, c: number, normal: THREE.Vector3 | null): THREE.Matrix3 {
  const p = new THREE.Vector3().fromArray(positions as number[], a * 3);
  const x = new THREE.Vector3().fromArray(positions as number[], b * 3).sub(p);
  const side = new THREE.Vector3().fromArray(positions as number[], c * 3).sub(p);
  const z = new THREE.Vector3().crossVectors(x, side);
  if (z.lengthSq() === 0) z.copy(normal ?? new THREE.Vector3(0, 0, 1));
  z.normalize();
  x.addScaledVector(z, -x.dot(z));
  if (x.lengthSq() === 0) x.set(1, 0, 0).addScaledVector(z, -z.x);
  if (x.lengthSq() < 1e-12) x.set(0, 1, 0);
  x.normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  return new THREE.Matrix3().set(x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z);
}

/** Size of one unit of the model's root on the stage */
export const rootScale = (root: THREE.Object3D): number =>
  Math.cbrt(Math.abs(root.matrixWorld.determinant())) || 1;

const strandCorners = (model: PosedModel, triangle: number): [number, number, number] => [
  model.index[triangle * 3],
  model.index[triangle * 3 + 1],
  model.index[triangle * 3 + 2],
];

/** From a place on the surface to a point in space, along the axes of the surface */
function offsetFrom(model: PosedModel, tie: Tie, world: THREE.Vector3, scale: number): [number, number, number] {
  const [a, b, c] = strandCorners(model, tie.triangle);
  const { position, normal } = model.at(tie);
  const axes = triangleAxes(model.position, a, b, c, normal);
  return world.clone().sub(position).applyMatrix3(axes.transpose()).divideScalar(scale).toArray();
}

/** Ties a point in space to a place on the surface, in the pose the model has now. */
export const tiePoint = (model: PosedModel, tie: Tie, root: Tie, world: THREE.Vector3, width: number, scale: number): StrandPoint => ({
  triangle: tie.triangle,
  shares: [...tie.shares],
  offset: offsetFrom(model, tie, world, scale),
  fromRoot: offsetFrom(model, root, world, scale),
  width,
});

/** Where the points of a strand are on the stage now */
export function strandOnStage(model: PosedModel, strand: Strand, scale: number): THREE.Vector3[] {
  const byRoot = strand.style.attach === 'root';
  return strand.points.map((p) => {
    const tie = byRoot ? strand.root : p;
    const [a, b, c] = strandCorners(model, tie.triangle);
    const { position, normal } = model.at(tie);
    return new THREE.Vector3(...(byRoot ? p.fromRoot : p.offset))
      .multiplyScalar(scale)
      .applyMatrix3(triangleAxes(model.position, a, b, c, normal))
      .add(position);
  });
}

/** The same strand on the other side of the model, or null if there is no other side. */
export function mirrorStrand(model: PosedModel, strand: Strand): Strand | null {
  const root = model.mirrorPoint(strand.root);
  if (!root) return null;
  const points: StrandPoint[] = [];
  for (const p of strand.points) {
    const twin = mirrorStrandPoint(model, p, strand.root, root);
    if (!twin) return null;
    points.push(twin);
  }
  return { ...strand, root, points };
}

export function mirrorStrandPoint(model: PosedModel, p: StrandPoint, root: Tie, twinRoot: Tie): StrandPoint | null {
  const twin = model.mirrorPoint(p);
  return (
    twin && {
      ...twin,
      offset: mirrorOffset(model, p, p.offset, twin),
      fromRoot: mirrorOffset(model, root, p.fromRoot, twinRoot),
      width: p.width,
    }
  );
}

/** Two axes of a triangle say nothing about left and right. Its image on the other side does. */
function mirrorOffset(
  model: PosedModel,
  from: Tie,
  offset: readonly [number, number, number],
  to: Tie
): [number, number, number] {
  const [a, b, c] = strandCorners(model, from.triangle);
  const axes = triangleAxes(model.position, a, b, c, model.at(from).normal);
  const world = new THREE.Vector3(...offset).applyMatrix3(axes);
  const e = axes.elements;
  const normal = new THREE.Vector3(e[6], e[7], e[8]);
  const height = world.dot(normal);
  const along = world.addScaledVector(normal, -height);
  // The image of each corner on the other side shows where the sides of the triangle go
  const corners = [a, b, c].map((v, i) => {
    const shares: [number, number, number] = [0, 0, 0];
    shares[i] = 1;
    const twin = model.mirrorPoint({ triangle: from.triangle, shares });
    return { here: new THREE.Vector3().fromArray(model.position, v * 3), there: twin ? model.at(twin).position : null };
  });
  const [ta, tb, tc] = strandCorners(model, to.triangle);
  const target = triangleAxes(model.position, ta, tb, tc, model.at(to).normal);
  const t = target.elements;
  const out = new THREE.Vector3(t[6], t[7], t[8]).multiplyScalar(height);
  if (corners.every((k) => k.there)) {
    const [u, v] = [corners[1].here.clone().sub(corners[0].here), corners[2].here.clone().sub(corners[0].here)];
    const [uu, uv, vv] = [u.dot(u), u.dot(v), v.dot(v)];
    const [du, dv] = [along.dot(u), along.dot(v)];
    const det = uu * vv - uv * uv;
    if (det > 1e-20) {
      const image = new THREE.Vector3()
        .addScaledVector(corners[1].there!.clone().sub(corners[0].there!), (du * vv - dv * uv) / det)
        .addScaledVector(corners[2].there!.clone().sub(corners[0].there!), (dv * uu - du * uv) / det);
      const length = along.length();
      if (image.lengthSq() > 0) out.add(image.setLength(length));
    }
  }
  return out.applyMatrix3(target.transpose()).toArray();
}

/**
 * Cuts out what lies under the eraser. `erased` says it for a point on the stage. Returns null if the strand
 * is untouched, otherwise what is left of it.
 */
export function eraseStrand(strand: Strand, places: readonly THREE.Vector3[], erased: (at: THREE.Vector3) => boolean): Strand[] | null {
  const lengths = [0];
  for (let i = 1; i < places.length; i++) lengths.push(lengths[i - 1] + places[i].distanceTo(places[i - 1]));
  const total = lengths[lengths.length - 1];
  if (places.length < 2 || total === 0) return places.some(erased) ? [] : null;
  const STEP = 1 / 4;
  // Finer than the points, so a small eraser doesn't slip between them
  const samples: Array<{ i: number; gone: boolean }> = [];
  const at = new THREE.Vector3();
  let any = false;
  for (let i = 0; i <= places.length - 1; i += STEP) {
    const low = Math.min(places.length - 2, Math.floor(i));
    const gone = erased(at.lerpVectors(places[low], places[low + 1], i - low));
    any ||= gone;
    samples.push({ i, gone });
  }
  if (!any) return null;
  const share = (i: number) => {
    const low = Math.min(places.length - 2, Math.floor(i));
    return (lengths[low] + (lengths[low + 1] - lengths[low]) * (i - low)) / total;
  };
  const out: Strand[] = [];
  let start: number | null = null;
  const close = (end: number) => {
    if (start === null) return;
    const [first, last] = [start, end];
    start = null;
    if (last - first < STEP) return;
    const points = [pointAt(strand, first)];
    for (let i = Math.floor(first) + 1; i < last; i++) points.push(strand.points[i]);
    points.push(pointAt(strand, last));
    const [from, to] = strand.range;
    out.push({ ...strand, points, range: [from + (to - from) * share(first), from + (to - from) * share(last)] });
  };
  samples.forEach(({ i, gone }, s) => {
    if (gone) close(samples[s - 1]?.i ?? 0);
    else start ??= i;
  });
  close(places.length - 1);
  return out;
}

/** Between two points tied to different triangles there is no common tie, so the closer one is taken. */
function pointAt(strand: Strand, i: number): StrandPoint {
  const [low, high] = [strand.points[Math.floor(i)], strand.points[Math.min(strand.points.length - 1, Math.ceil(i))]];
  const t = i - Math.floor(i);
  if (low === high || t === 0) return low;
  const width = low.width + (high.width - low.width) * t;
  if (low.triangle === high.triangle) {
    const mix = (a: readonly number[], b: readonly number[]) => a.map((v, k) => v + (b[k] - v) * t) as [number, number, number];
    return {
      triangle: low.triangle,
      shares: mix(low.shares, high.shares),
      offset: mix(low.offset, high.offset),
      fromRoot: mix(low.fromRoot, high.fromRoot),
      width,
    };
  }
  return { ...(t < 0.5 ? low : high), width };
}

const random = (seed: number) => {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) / 4294967296;
  };
};

/** Thickness along the stroke, 0..1. Rounded like the tip of a brush. */
export function taperAt(t: number, { taperStart, taperEnd }: Pick<StrandStyle, 'taperStart' | 'taperEnd'>): number {
  const ramp = (x: number) => Math.sin((Math.min(1, Math.max(0, x)) * Math.PI) / 2) ** 0.8;
  const [a, b] = [taperStart > 0 ? ramp(t / taperStart) : 1, taperEnd > 0 ? ramp((1 - t) / taperEnd) : 1];
  return Math.min(a, b);
}

/** The surface a part had when it was tied to its bones, with today's body shape */
class BindSurface {
  /** Units of the mesh for one unit of the model's root */
  readonly unit: number;
  private readonly position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

  constructor(private readonly model: PosedModel, private readonly part: ModelPart, scale: number) {
    this.position = part.geometry.attributes.position;
    let [local, posed] = [0, 0];
    const { index } = model;
    const step = Math.max(3, Math.floor(part.cornerCount / 3 / 300) * 3);
    const [p, q, r] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = part.cornerStart; i < part.cornerStart + part.cornerCount; i += step) {
      const [a, b] = [index[i], index[i + 1]];
      posed += p.fromArray(model.position, a * 3).distanceTo(q.fromArray(model.position, b * 3));
      local += p.fromBufferAttribute(this.position, a - part.vertexStart).distanceTo(r.fromBufferAttribute(this.position, b - part.vertexStart));
    }
    this.unit = posed > 0 && local > 0 ? (local / posed) * scale : 1;
  }

  /** Place, normal, and axes of a point of the surface, in the space of the mesh */
  at(p: Tie) {
    const corners = strandCorners(this.model, p.triangle).map((v) => v - this.part.vertexStart) as [number, number, number];
    const flat = new Float32Array(9);
    const place = new THREE.Vector3();
    const v = new THREE.Vector3();
    corners.forEach((corner, k) => {
      v.fromBufferAttribute(this.position, corner).toArray(flat, k * 3);
      place.addScaledVector(v, p.shares[k]);
    });
    const { normal } = this.part.geometry.attributes;
    const n = new THREE.Vector3();
    if (normal) corners.forEach((corner, k) => n.addScaledVector(v.fromBufferAttribute(normal as THREE.BufferAttribute, corner), p.shares[k]));
    const axes = triangleAxes(flat, 0, 1, 2, n);
    if (n.lengthSq() < 1e-12) n.setFromMatrix3Column(axes, 2);
    return { place, normal: n.normalize(), axes, corners };
  }

  /** Bones that move a point of the surface, the four strongest */
  bones(p: Tie): { index: number[]; weight: number[] } | null {
    const { skinIndex, skinWeight } = this.part.geometry.attributes;
    if (!skinIndex || !skinWeight || !(this.part.mesh as THREE.SkinnedMesh).isSkinnedMesh) return null;
    const sums = new Map<number, number>();
    strandCorners(this.model, p.triangle).forEach((corner, c) => {
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(corner - this.part.vertexStart, k) * p.shares[c];
        const bone = skinIndex.getComponent(corner - this.part.vertexStart, k);
        if (w > 0) sums.set(bone, (sums.get(bone) ?? 0) + w);
      }
    });
    const top = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = top.reduce((sum, [, w]) => sum + w, 0) || 1;
    while (top.length < 4) top.push([0, 0]);
    return { index: top.map(([b]) => b), weight: top.map(([, w]) => w / total) };
  }
}

interface MeshData {
  position: number[];
  normal: number[];
  color: number[];
  skinIndex: number[];
  skinWeight: number[];
  index: number[];
}

interface Node {
  at: THREE.Vector3;
  normal: THREE.Vector3;
  width: number;
  bones: { index: number[]; weight: number[] } | null;
}

/** Adds the geometry of one stroke, in the space of the mesh it is tied to. */
function buildStrand(surface: BindSurface, strand: Strand, out: MeshData): void {
  const { style, range } = strand;
  const byRoot = style.attach === 'root';
  const rootSurface = surface.at(strand.root);
  const rootBones = surface.bones(strand.root);
  const radius = strand.radius * surface.unit;
  const nodes: Node[] = strand.points.map((p) => {
    const { place, axes } = byRoot ? rootSurface : surface.at(p);
    const at = new THREE.Vector3(...(byRoot ? p.fromRoot : p.offset)).multiplyScalar(surface.unit).applyMatrix3(axes).add(place);
    return { at, normal: surface.at(p).normal, width: p.width, bones: byRoot ? rootBones : surface.bones(p) };
  });
  if (nodes.length === 1) {
    // A dot: a very short stroke
    const along = new THREE.Vector3().setFromMatrix3Column(rootSurface.axes, 0).multiplyScalar(radius * 0.05);
    nodes.push({ ...nodes[0], at: nodes[0].at.clone().add(along) });
    nodes[0].at.sub(along);
  }

  // Strokes shake a little, and so do the normals of a coarse surface
  for (let pass = 0; pass < 2; pass++) {
    const before = nodes.map((n) => ({ at: n.at.clone(), normal: n.normal.clone(), width: n.width }));
    for (let i = 1; i + 1 < nodes.length; i++) {
      const [a, b, c] = [before[i - 1], before[i], before[i + 1]];
      nodes[i].at.copy(b.at).multiplyScalar(2).add(a.at).add(c.at).multiplyScalar(0.25);
      nodes[i].normal.copy(b.normal).multiplyScalar(2).add(a.normal).add(c.normal).normalize();
      nodes[i].width = (a.width + 2 * b.width + c.width) / 4;
    }
  }

  const curve = new THREE.CatmullRomCurve3(nodes.map((n) => n.at), false, 'centripetal');
  const lengths = [0];
  for (let i = 1; i < nodes.length; i++) lengths.push(lengths[i - 1] + nodes[i].at.distanceTo(nodes[i - 1].at));
  const total = lengths[lengths.length - 1];
  const rings = Math.min(MAX_RINGS, Math.max(6, Math.ceil(total / Math.max(radius * 0.45, total / MAX_RINGS)) + 1, nodes.length));

  interface Ring {
    at: THREE.Vector3;
    up: THREE.Vector3;
    side: THREE.Vector3;
    along: THREE.Vector3;
    width: number;
    t: number;
    bones: Node['bones'];
  }
  const path: Ring[] = [];
  let node = 0;
  for (let r = 0; r < rings; r++) {
    const target = (total * r) / (rings - 1);
    while (node < nodes.length - 2 && lengths[node + 1] < target) node++;
    const [low, high] = [nodes[node], nodes[node + 1]];
    const f = Math.min(1, Math.max(0, (target - lengths[node]) / (lengths[node + 1] - lengths[node] || 1)));
    const u = (node + f) / (nodes.length - 1);
    const along = curve.getTangent(u);
    if (!(along.lengthSq() > 0.5)) along.copy(high.at).sub(low.at).normalize();
    const up = low.normal.clone().lerp(high.normal, f);
    up.addScaledVector(along, -up.dot(along));
    const last = path[path.length - 1];
    if (up.lengthSq() < 0.02) {
      // It runs straight out of the surface: keep the way the ribbon was turned
      if (last) up.copy(last.up).addScaledVector(along, -last.up.dot(along));
      else up.set(along.y, along.z, along.x).addScaledVector(along, -(along.y * along.x + along.z * along.y + along.x * along.z));
    }
    up.normalize();
    // A ribbon never turns over from one ring to the next
    if (last && up.dot(last.up) < 0 && Math.abs(up.dot(last.up)) > 0.5) up.negate();
    path.push({
      at: curve.getPoint(u),
      up,
      side: new THREE.Vector3().crossVectors(up, along).normalize(),
      along,
      width: low.width + (high.width - low.width) * f,
      t: range[0] + (range[1] - range[0]) * (r / (rings - 1)),
      bones: mixBones(low.bones, high.bones, f),
    });
  }

  const color = new THREE.Color().setRGB(...strand.color, THREE.SRGBColorSpace);
  const rand = random(strand.seed);
  const thickness = 1 - 0.86 * style.flatness;
  const count = Math.max(1, Math.round(style.count));
  for (let s = 0; s < count; s++) {
    // Strands of a lock come together at both ends and lie apart in between
    const place = count === 1 ? 0 : (s / (count - 1)) * 2 - 1;
    const [sway, rise, thin, shade] = [rand() - 0.5, rand() - 0.5, rand(), rand()];
    const size = count === 1 ? 1 : (0.55 + 0.35 * thin) * Math.max(0.35, 1.25 / Math.sqrt(count));
    const tone = color.clone().multiplyScalar(count === 1 ? 1 : 0.9 + 0.1 * shade);
    const centers = path.map(({ at, up, side, width, t }) => {
      const apart = count === 1 ? 0 : Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 0.7 * style.spread;
      const lifted = style.lift * (byRoot ? Math.min(1, t * 2) : 1);
      return at
        .clone()
        .addScaledVector(side, radius * width * 2 * apart * (place + sway * 0.4))
        .addScaledVector(up, radius * width * (2 * lifted + 1.2 * apart * rise * thickness));
    });
    const first = out.position.length / 3;
    const push = (p: THREE.Vector3, n: THREE.Vector3, bones: Node['bones']) => {
      out.position.push(p.x, p.y, p.z);
      out.normal.push(n.x, n.y, n.z);
      out.color.push(tone.r, tone.g, tone.b);
      if (bones) {
        out.skinIndex.push(...bones.index);
        out.skinWeight.push(...bones.weight);
      }
    };
    const half = path.map(({ width, t }) => Math.max(radius * 0.004, radius * size * width * taperAt(t, style)));
    // Round ends, for strokes that don't get thin there
    const cap = (r: number, way: -1 | 1) => {
      const steps = half[r] > radius * 0.06 ? 3 : 0;
      const rows: Array<{ shift: number; scale: number; lean: number }> = [];
      for (let k = steps; k >= 1; k--) {
        const angle = (k / (steps + 1)) * (Math.PI / 2);
        rows.push({ shift: Math.sin(angle) * way, scale: Math.cos(angle), lean: Math.sin(angle) * way });
      }
      return way < 0 ? rows : rows.reverse();
    };
    const rows = [
      ...cap(0, -1).map((c) => ({ r: 0, ...c })),
      ...path.map((_, r) => ({ r, shift: 0, scale: 1, lean: 0 })),
      ...cap(path.length - 1, 1).map((c) => ({ r: path.length - 1, ...c })),
    ];
    for (const { r, shift, scale, lean } of rows) {
      const ring = path[r];
      const [a, b] = [half[r] * scale, half[r] * scale * thickness];
      const center = centers[r].clone().addScaledVector(ring.along, shift * half[r] * thickness);
      const next = Math.min(path.length - 1, r + 1);
      const prev = Math.max(0, r - 1);
      const run = centers[next].distanceTo(centers[prev]) || 1;
      const slope = lean || -(half[next] - half[prev]) / run;
      for (let k = 0; k < SIDES; k++) {
        const angle = (k / SIDES) * Math.PI * 2;
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        const p = center.clone().addScaledVector(ring.side, cos * a).addScaledVector(ring.up, sin * b);
        const n = new THREE.Vector3()
          .addScaledVector(ring.side, cos * thickness)
          .addScaledVector(ring.up, sin)
          .normalize()
          .multiplyScalar(lean ? scale : 1)
          .addScaledVector(ring.along, slope)
          .normalize();
        push(p, n, ring.bones);
      }
    }
    for (let row = 0; row + 1 < rows.length; row++) {
      for (let k = 0; k < SIDES; k++) {
        const [a, b] = [first + row * SIDES + k, first + row * SIDES + ((k + 1) % SIDES)];
        out.index.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
      }
    }
    // Close both ends
    for (const [row, way] of [[0, -1], [rows.length - 1, 1]] as const) {
      const { r, shift } = rows[row];
      const tip = centers[r].clone().addScaledVector(path[r].along, (shift ? way : 0.3 * way) * half[r] * thickness);
      const at = out.position.length / 3;
      push(tip, path[r].along.clone().multiplyScalar(way), path[r].bones);
      for (let k = 0; k < SIDES; k++) {
        const [a, b] = [first + row * SIDES + k, first + row * SIDES + ((k + 1) % SIDES)];
        if (way < 0) out.index.push(at, b, a);
        else out.index.push(at, a, b);
      }
    }
  }
}

function mixBones(a: Node['bones'], b: Node['bones'], t: number): Node['bones'] {
  if (!a || !b || a === b) return a;
  const sums = new Map<number, number>();
  a.index.forEach((bone, k) => sums.set(bone, (sums.get(bone) ?? 0) + a.weight[k] * (1 - t)));
  b.index.forEach((bone, k) => sums.set(bone, (sums.get(bone) ?? 0) + b.weight[k] * t));
  const top = [...sums].sort((x, y) => y[1] - x[1]).slice(0, 4);
  const total = top.reduce((sum, [, w]) => sum + w, 0) || 1;
  while (top.length < 4) top.push([0, 0]);
  return { index: top.map(([bone]) => bone), weight: top.map(([, w]) => w / total) };
}

/** Geometry of all given strokes that are tied to one mesh of the model, or null if there are none. */
export function buildStrandGeometry(model: PosedModel, part: ModelPart, strands: readonly Strand[], scale: number): THREE.BufferGeometry | null {
  const own = strands.filter((s) => model.partOf(s.root.triangle) === part);
  if (!own.length) return null;
  const surface = new BindSurface(model, part, scale);
  const data: MeshData = { position: [], normal: [], color: [], skinIndex: [], skinWeight: [], index: [] };
  for (const strand of own) buildStrand(surface, strand, data);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normal, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(data.color, 3));
  if (data.skinIndex.length) {
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(data.skinIndex, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(data.skinWeight, 4));
  }
  geometry.setIndex(data.index);
  return geometry;
}

/** A mesh for strokes that moves with the mesh they are drawn on. */
export function createStrandMesh(host: THREE.Mesh, geometry: THREE.BufferGeometry): THREE.Mesh {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0, side: THREE.DoubleSide });
  const source = host as THREE.SkinnedMesh;
  let mesh: THREE.Mesh;
  if (source.isSkinnedMesh && geometry.attributes.skinIndex) {
    const skinned = new THREE.SkinnedMesh(geometry, material);
    skinned.bindMode = source.bindMode;
    skinned.bind(source.skeleton, source.bindMatrix);
    // Bounds and clicks go by the model itself
    skinned.boundingBox = new THREE.Box3();
    mesh = skinned;
  } else mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Strands';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  mesh.userData = { origGeometry: geometry, origMaterial: material, hasCustomMaterial: true, isStrands: true };
  host.add(mesh);
  mesh.updateMatrixWorld(true);
  return mesh;
}
