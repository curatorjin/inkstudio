import * as THREE from 'three';
import { splitOf } from './paint3D/paintLayout';

/** Line thickness as a share of the picture's shorter side, so the preview and the baked layer match */
const LINE_WIDTH = 0.0019;
const LINE_COLOR = 0x14161a;
/** Models are about 2 units tall. Farther away than where a line is this thick, it gets thinner, down to half */
const LINE_MAX_SIZE = 0.006;

const vertexShader = /* glsl */ `
  uniform float lineWidth;
  uniform float lineMaxSize;
  #ifdef USE_OUTLINE_NORMAL
    attribute vec3 outlineNormal;
  #endif
  #include <common>
  #include <morphtarget_pars_vertex>
  #include <skinning_pars_vertex>

  void main() {
    #ifdef USE_OUTLINE_NORMAL
      vec3 objectNormal = outlineNormal;
    #else
      vec3 objectNormal = normal;
    #endif
    #include <morphnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <begin_vertex>
    #include <morphtarget_vertex>
    #include <skinning_vertex>

    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    // A little farther along the line of sight: same place on screen, but no specks on flat sheets
    mvPosition.xyz *= 1.001;
    gl_Position = projectionMatrix * mvPosition;

    vec2 side = normalize(normalMatrix * objectNormal + vec3(0.0, 0.0, 1e-6)).xy;
    side /= max(length(side), 0.35);
    float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
    float width = 2.0 * lineWidth * min(aspect, 1.0);
    width = clamp(lineMaxSize * projectionMatrix[1][1] / gl_Position.w, width * 0.5, width);
    gl_Position.xy += side * vec2(1.0 / aspect, 1.0) * width * gl_Position.w;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 lineColor;
  void main() {
    gl_FragColor = vec4(lineColor, 1.0);
    #include <colorspace_fragment>
  }
`;

/**
 * One normal per point in space, shared by all faces that meet there. The usual normals are split at hard
 * edges and texture seams, and the outline would tear open there.
 */
export function addOutlineNormals(geometry: THREE.BufferGeometry): void {
  if (geometry.attributes.outlineNormal) return;
  const { position } = geometry.attributes;
  const { index } = geometry;
  geometry.computeBoundingSphere();
  const step = Math.max(1e-9, (geometry.boundingSphere?.radius || 1) * 1e-5);

  const ids = new Map<string, number>();
  const pointOf = new Uint32Array(position.count);
  for (let v = 0; v < position.count; v++) {
    const key = `${Math.round(position.getX(v) / step)},${Math.round(position.getY(v) / step)},${Math.round(position.getZ(v) / step)}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    pointOf[v] = id;
  }

  const sums = new Float32Array(ids.size * 3);
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const [ab, ac, face] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const corners = index ? index.count : position.count;
  for (let i = 0; i + 2 < corners; i += 3) {
    const v = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
    v.forEach((at, k) => p[k].fromBufferAttribute(position, at));
    face.crossVectors(ab.subVectors(p[1], p[0]), ac.subVectors(p[2], p[0])).normalize();
    if (face.lengthSq() === 0) continue;
    for (let k = 0; k < 3; k++) {
      // By angle, so it doesn't matter how a flat side is cut into triangles
      const angle = ab.subVectors(p[(k + 1) % 3], p[k]).angleTo(ac.subVectors(p[(k + 2) % 3], p[k]));
      const at = pointOf[v[k]] * 3;
      sums[at] += face.x * angle;
      sums[at + 1] += face.y * angle;
      sums[at + 2] += face.z * angle;
    }
  }

  const out = new Float32Array(position.count * 3);
  for (let v = 0; v < position.count; v++) {
    face.fromArray(sums, pointOf[v] * 3).normalize().toArray(out, v * 3);
  }
  geometry.setAttribute('outlineNormal', new THREE.BufferAttribute(out, 3));
}

const closed = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/**
 * The same geometry with its holes closed. The neck of a head and the wrist of a hand are cut open, and
 * without a far side there would be no line along the cut. Shares the vertices, so it changes shape too.
 */
export function closeHoles(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const known = closed.get(geometry);
  if (known) return known;
  // Cuts made for painting are not holes
  const index = splitOf(geometry)?.index ?? geometry.index;
  if (!index) return geometry;

  const count = geometry.attributes.position.count;
  const edges = new Set<number>();
  const eachEdge = (visit: (a: number, b: number) => void) => {
    for (let i = 0; i < index.count; i++) visit(index.getX(i), index.getX(i % 3 === 2 ? i - 2 : i + 1));
  };
  eachEdge((a, b) => edges.add(a * count + b));
  const next = new Map<number, number>();
  eachEdge((a, b) => {
    if (!edges.has(b * count + a)) next.set(a, b);
  });
  if (next.size === 0) return geometry;

  const triangles = Array.from(index.array);
  while (next.size > 0) {
    const [start] = next.keys();
    const loop: number[] = [];
    let at: number | undefined = start;
    while (at !== undefined && next.has(at)) {
      loop.push(at);
      const to: number = next.get(at)!;
      next.delete(at);
      at = to;
    }
    if (at !== start) continue;
    for (let i = 1; i + 1 < loop.length; i++) triangles.push(start, loop[i + 1], loop[i]);
  }

  const out = new THREE.BufferGeometry();
  out.attributes = geometry.attributes;
  out.setIndex(triangles);
  closed.set(geometry, out);
  geometry.addEventListener('dispose', () => {
    closed.delete(geometry);
    out.dispose();
  });
  return out;
}

const seeThrough = (material: THREE.Material): boolean =>
  (material.transparent && material.opacity < 1) || ((material as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0;

/**
 * Adds an ink line around a mesh and where one part of it covers another: a black copy, slightly larger on
 * screen, of which only the far side is drawn. It follows bones and morphs. `reshaped` is for figures, whose
 * geometry changes with the sliders: they are smooth, so their own up-to-date normals do.
 */
export function addOutline(mesh: THREE.Mesh, reshaped: boolean): THREE.Mesh | null {
  let { geometry } = mesh;
  if ((mesh as THREE.InstancedMesh).isInstancedMesh || !geometry.attributes.position) return null;
  // The black far side would show through glass
  if ([mesh.material].flat().every(seeThrough)) return null;
  if (reshaped) geometry = closeHoles(geometry);
  else addOutlineNormals(geometry);

  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      lineWidth: { value: LINE_WIDTH },
      lineMaxSize: { value: LINE_MAX_SIZE },
      lineColor: { value: new THREE.Color(LINE_COLOR) },
    },
    defines: reshaped ? {} : { USE_OUTLINE_NORMAL: '' },
    side: THREE.BackSide,
  });

  let outline: THREE.Mesh;
  const source = mesh as THREE.SkinnedMesh;
  if (source.isSkinnedMesh) {
    const skinned = new THREE.SkinnedMesh(geometry, material);
    skinned.bindMode = source.bindMode;
    skinned.bind(source.skeleton, source.bindMatrix);
    // Bounds go by the mesh itself
    skinned.boundingBox = new THREE.Box3();
    outline = skinned;
  } else {
    outline = new THREE.Mesh(geometry, material);
  }
  outline.morphTargetInfluences = mesh.morphTargetInfluences;
  outline.morphTargetDictionary = mesh.morphTargetDictionary;
  outline.name = 'Outline';
  outline.userData.is3DOutline = true;
  outline.raycast = () => {};
  outline.frustumCulled = false;
  mesh.add(outline);
  outline.updateMatrixWorld(true);
  return outline;
}
