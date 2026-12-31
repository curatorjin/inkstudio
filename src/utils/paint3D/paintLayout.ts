import * as THREE from 'three';
import { inBackground } from './geometryWorker';
import { areUvsPaintable, triangleArea, unwrapMesh, type PaintLayout, type UnwrapInput } from './unwrap';

/** Where every part of a model is in its paint textures. The parts are its meshes, in the order of `paintableMeshes`. */
export interface ModelPaintLayout {
  id: string;
  /** The model came with UVs that can be painted on, so exported textures fit the original file */
  ownUvs: boolean;
  parts: PaintLayout[];
}

/** Kept on a geometry whose vertices were doubled along cuts */
export interface VertexSplit {
  /** Vertices before the cuts. The copies come after them. */
  count: number;
  from: Uint32Array;
  /** Triangles before the cuts, null if the geometry had no index */
  index: THREE.BufferAttribute | null;
}

export const splitOf = (geometry: THREE.BufferGeometry): VertexSplit | undefined => geometry.userData.paintSplit;

/** Number a vertex had before the cuts. */
export const originalVertex = (geometry: THREE.BufferGeometry, v: number): number => {
  const split = splitOf(geometry);
  return split && v >= split.count ? split.from[v - split.count] : v;
};

/** The geometry a mesh came with. Shading modes may show another one. */
export const originalGeometry = (mesh: THREE.Mesh): THREE.BufferGeometry => mesh.userData.origGeometry ?? mesh.geometry;

export function paintableMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const { isSkeleton, is3DOutline, is3DHelper, isStrands } = o.userData;
    if (!mesh.isMesh || (o as THREE.InstancedMesh).isInstancedMesh || isSkeleton || is3DOutline || is3DHelper || isStrands) return;
    if (originalGeometry(mesh).attributes.position?.count >= 3) out.push(mesh);
  });
  return out;
}

/** Meshes that share one geometry get their own copies: each has its own place in the texture. */
function ownGeometries(meshes: readonly THREE.Mesh[]): void {
  const seen = new Set<THREE.BufferGeometry>();
  for (const mesh of meshes) {
    const geometry = originalGeometry(mesh);
    if (!seen.has(geometry)) {
      seen.add(geometry);
      continue;
    }
    const copy = geometry.clone();
    if (mesh.geometry === geometry) mesh.geometry = copy;
    mesh.userData.origGeometry = copy;
  }
}

const plainArray = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array => {
  const { count, itemSize } = attribute;
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) for (let k = 0; k < itemSize; k++) out[i * itemSize + k] = attribute.getComponent(i, k);
  return out;
};

/** All meshes of a model as one, sized the way they are on the stage, so they share the texture fairly. */
function joinMeshes(meshes: readonly THREE.Mesh[]): UnwrapInput & { uv: Float32Array | null; starts: number[] } {
  const starts: number[] = [];
  let vertices = 0;
  for (const mesh of meshes) {
    starts.push(vertices);
    vertices += originalGeometry(mesh).attributes.position.count;
  }
  const position = new Float64Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  let hasUv = true;
  const index: number[][] = [];
  let shift = 0;
  meshes.forEach((mesh, m) => {
    const geometry = originalGeometry(mesh);
    const local = plainArray(geometry.attributes.position as THREE.BufferAttribute);
    const own = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: local.length / 3 }, (_, i) => i);
    const posed = posePositions(mesh, geometry);
    let [flat, real] = [0, 0];
    const step = Math.max(3, Math.floor(own.length / 3 / 4000) * 3);
    for (let i = 0; i + 2 < own.length; i += step) {
      flat += triangleArea(local, own[i], own[i + 1], own[i + 2]);
      real += triangleArea(posed, own[i], own[i + 1], own[i + 2]);
    }
    const scale = flat > 0 && real > 0 ? Math.sqrt(real / flat) : 1;
    let [min, max] = [Infinity, -Infinity];
    for (let i = 0; i < local.length; i += 3) {
      min = Math.min(min, local[i] * scale);
      max = Math.max(max, local[i] * scale);
    }
    // Side by side, so that parts lying in one another are not taken for one surface
    const dx = shift - min;
    shift += (max - min) * 1.01 + 0.01;
    for (let i = 0; i < local.length; i += 3) {
      const at = starts[m] * 3 + i;
      position[at] = local[i] * scale + dx;
      position[at + 1] = local[i + 1] * scale;
      position[at + 2] = local[i + 2] * scale;
    }
    if (geometry.attributes.uv) uv.set(plainArray(geometry.attributes.uv as THREE.BufferAttribute), starts[m] * 2);
    else hasUv = false;
    index.push(own.map((v) => v + starts[m]));
  });
  return { position, index: index.length === 1 ? index[0] : index.flat(), uv: hasUv ? uv : null, starts };
}

function divide(whole: PaintLayout, meshes: readonly THREE.Mesh[], starts: readonly number[]): PaintLayout[] {
  const total = whole.uv.length / 2 - whole.splitFrom.length;
  let at = 0;
  return meshes.map((mesh, m) => {
    const geometry = originalGeometry(mesh);
    const count = geometry.attributes.position.count;
    const corners = geometry.index?.count ?? count;
    const own = whole.index.subarray(at, at + corners);
    at += corners;
    const copies = new Map<number, number>();
    const splitFrom: number[] = [];
    const uv: number[] = Array.from(whole.uv.subarray(starts[m] * 2, (starts[m] + count) * 2));
    const index = Uint32Array.from(own, (v) => {
      if (v < total) return v - starts[m];
      let to = copies.get(v);
      if (to === undefined) {
        copies.set(v, (to = count + splitFrom.length));
        splitFrom.push(whole.splitFrom[v - total] - starts[m]);
        uv.push(whole.uv[v * 2], whole.uv[v * 2 + 1]);
      }
      return to;
    });
    return { uv: Float32Array.from(uv), index, splitFrom: Uint32Array.from(splitFrom) };
  });
}

function layoutOf(input: ReturnType<typeof joinMeshes>, meshes: readonly THREE.Mesh[], whole: PaintLayout | null): ModelPaintLayout {
  const id = crypto.randomUUID();
  if (whole) return { id, ownUvs: false, parts: divide(whole, meshes, input.starts) };
  const index = Uint32Array.from(input.index!);
  return { id, ownUvs: true, parts: divide({ uv: input.uv!, index, splitFrom: new Uint32Array(0) }, meshes, input.starts) };
}

/** Models that come with good UVs keep them, all others get new ones. */
export async function createPaintLayout(meshes: readonly THREE.Mesh[]): Promise<ModelPaintLayout> {
  const input = joinMeshes(meshes);
  return layoutOf(input, meshes, areUvsPaintable(input, input.uv) ? null : await inBackground('unwrap', { position: input.position, index: input.index }));
}

export function createPaintLayoutNow(meshes: readonly THREE.Mesh[]): ModelPaintLayout {
  const input = joinMeshes(meshes);
  return layoutOf(input, meshes, areUvsPaintable(input, input.uv) ? null : unwrapMesh(input));
}

export function layoutFits(meshes: readonly THREE.Mesh[], layout: ModelPaintLayout): boolean {
  return (
    meshes.length === layout.parts.length &&
    layout.parts.every((part, i) => {
      const geometry = originalGeometry(meshes[i]);
      const count = splitOf(geometry)?.count ?? geometry.attributes.position.count;
      const corners = geometry.index?.count ?? count;
      return part.uv.length / 2 - part.splitFrom.length === count && part.index.length === corners;
    })
  );
}

/** Gives the meshes their paint UVs and doubles the vertices on the cuts. Vertices they had keep their numbers. */
export function applyPaintLayout(meshes: readonly THREE.Mesh[], layout: ModelPaintLayout): void {
  ownGeometries(meshes);
  meshes.forEach((mesh, m) => {
    const geometry = originalGeometry(mesh);
    const { uv, index, splitFrom } = layout.parts[m];
    if (geometry.userData.paintLayoutId === layout.id) return;
    if (geometry.userData.paintLayoutId) throw new Error('This model already has another paint layout.');
    const count = geometry.attributes.position.count;
    // Buffers on the graphics card have the old size
    geometry.dispose();
    if (splitFrom.length) {
      const extend = (from: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute => {
        const { itemSize, normalized } = from;
        const Type = from.array.constructor as new (length: number) => Float32Array;
        const values = new Type((count + splitFrom.length) * itemSize);
        const stride = (from as THREE.InterleavedBufferAttribute).data?.stride ?? itemSize;
        const offset = (from as THREE.InterleavedBufferAttribute).offset ?? 0;
        for (let v = 0; v < count + splitFrom.length; v++) {
          const at = (v < count ? v : splitFrom[v - count]) * stride + offset;
          for (let k = 0; k < itemSize; k++) values[v * itemSize + k] = from.array[at + k];
        }
        const out = new THREE.BufferAttribute(values, itemSize, normalized);
        out.gpuType = (from as THREE.BufferAttribute).gpuType ?? THREE.FloatType;
        return out;
      };
      for (const [name, attribute] of Object.entries(geometry.attributes)) geometry.setAttribute(name, extend(attribute));
      for (const list of Object.values(geometry.morphAttributes)) {
        list?.forEach((attribute, i) => (list[i] = extend(attribute)));
      }
      const split: VertexSplit = { count, from: splitFrom, index: geometry.index };
      geometry.userData.paintSplit = split;
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
    }
    geometry.setAttribute('paintUv', new THREE.BufferAttribute(uv, 2));
    geometry.userData.paintLayoutId = layout.id;
    if (mesh.userData.smoothGeometry) {
      // Made from the geometry without the cuts
      const shown = mesh.geometry === mesh.userData.smoothGeometry;
      mesh.userData.smoothGeometry.dispose();
      mesh.userData.smoothGeometry = null;
      if (shown) mesh.geometry = geometry;
    }
  });
}

/** Copies on the cuts follow the vertices they came from. */
export function followSplits(geometry: THREE.BufferGeometry, attribute: string): void {
  const split = splitOf(geometry);
  if (!split) return;
  const { array, itemSize } = geometry.attributes[attribute];
  split.from.forEach((from, i) => {
    for (let k = 0; k < itemSize; k++) array[(split.count + i) * itemSize + k] = array[from * itemSize + k];
  });
}

/** `computeVertexNormals` that doesn't see the cuts, so shading has no seams along them. */
export function computeNormalsAcrossSplits(geometry: THREE.BufferGeometry): void {
  const split = splitOf(geometry);
  if (!split) {
    geometry.computeVertexNormals();
    return;
  }
  const { index } = geometry;
  geometry.index = split.index;
  if (!split.index) {
    // Three corners per triangle, copies have no triangles of their own
    geometry.index = new THREE.BufferAttribute(Uint32Array.from({ length: split.count }, (_, i) => i), 1);
  }
  geometry.computeVertexNormals();
  geometry.index = index;
  followSplits(geometry, 'normal');
}

/** What takes a vertex to its place on the stage, one matrix per bone. */
function skinMatrices(mesh: THREE.Mesh): Float32Array | null {
  const skinned = mesh as THREE.SkinnedMesh;
  if (!skinned.isSkinnedMesh || !skinned.skeleton) return null;
  const { bones, boneInverses } = skinned.skeleton;
  const out = new Float32Array(bones.length * 16);
  const inverse = skinned.bindMode === 'attached' ? mesh.matrixWorld.clone().invert() : skinned.bindMatrixInverse;
  const toWorld = new THREE.Matrix4().multiplyMatrices(mesh.matrixWorld, inverse);
  const m = new THREE.Matrix4();
  bones.forEach((bone, b) => {
    if (bone) m.multiplyMatrices(bone.matrixWorld, boneInverses[b]);
    else m.identity();
    m.premultiply(toWorld).multiply(skinned.bindMatrix).toArray(out, b * 16);
  });
  return out;
}

/** World positions of all vertices, and normals if asked for, with morphs, bones, and everything above them. */
export function posePositions(
  mesh: THREE.Mesh,
  geometry: THREE.BufferGeometry,
  normals?: Float32Array,
  out: Float32Array = new Float32Array(geometry.attributes.position.count * 3)
): Float32Array {
  const { position, normal, skinIndex, skinWeight } = geometry.attributes;
  const count = position.count;
  const split = splitOf(geometry);
  const own = split?.count ?? count;
  const morphs = geometry.morphAttributes.position;
  const morphNormals = geometry.morphAttributes.normal;
  const weights = mesh.morphTargetInfluences;
  const bones = skinIndex && skinWeight ? skinMatrices(mesh) : null;
  const world = mesh.matrixWorld.elements;
  const flip = mesh.matrixWorld.determinant() < 0 ? -1 : 1;
  const m = new Float32Array(16);
  for (let v = 0; v < own; v++) {
    let [x, y, z] = [position.getX(v), position.getY(v), position.getZ(v)];
    let [nx, ny, nz] = normals && normal ? [normal.getX(v), normal.getY(v), normal.getZ(v)] : [0, 0, 0];
    if (morphs && weights) {
      const [bx, by, bz] = [x, y, z];
      const relative = geometry.morphTargetsRelative;
      for (let k = 0; k < morphs.length; k++) {
        const w = weights[k];
        if (!w) continue;
        x += w * (morphs[k].getX(v) - (relative ? 0 : bx));
        y += w * (morphs[k].getY(v) - (relative ? 0 : by));
        z += w * (morphs[k].getZ(v) - (relative ? 0 : bz));
        if (normals && relative && morphNormals?.[k]) {
          nx += w * morphNormals[k].getX(v);
          ny += w * morphNormals[k].getY(v);
          nz += w * morphNormals[k].getZ(v);
        }
      }
    }
    let e: ArrayLike<number> = world;
    if (bones) {
      m.fill(0);
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(v, k);
        if (!w) continue;
        const at = skinIndex.getComponent(v, k) * 16;
        for (let i = 0; i < 16; i++) m[i] += w * bones[at + i];
      }
      e = m;
    }
    out[v * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
    out[v * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    out[v * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    if (normals) {
      // By the cofactors, so a stretched model keeps its normals upright
      const [c0, c1, c2] = [e[5] * e[10] - e[6] * e[9], e[6] * e[8] - e[4] * e[10], e[4] * e[9] - e[5] * e[8]];
      const [c3, c4, c5] = [e[2] * e[9] - e[1] * e[10], e[0] * e[10] - e[2] * e[8], e[1] * e[8] - e[0] * e[9]];
      const [c6, c7, c8] = [e[1] * e[6] - e[2] * e[5], e[2] * e[4] - e[0] * e[6], e[0] * e[5] - e[1] * e[4]];
      const wx = (c0 * nx + c1 * ny + c2 * nz) * flip;
      const wy = (c3 * nx + c4 * ny + c5 * nz) * flip;
      const wz = (c6 * nx + c7 * ny + c8 * nz) * flip;
      const l = Math.hypot(wx, wy, wz) || 1;
      normals[v * 3] = wx / l;
      normals[v * 3 + 1] = wy / l;
      normals[v * 3 + 2] = wz / l;
    }
  }
  split?.from.forEach((from, i) => {
    for (let k = 0; k < 3; k++) {
      out[(own + i) * 3 + k] = out[from * 3 + k];
      if (normals) normals[(own + i) * 3 + k] = normals[from * 3 + k];
    }
  });
  return out;
}
