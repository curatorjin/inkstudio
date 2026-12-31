import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { originalGeometry, paintableMeshes } from './paintLayout';

export interface FinishedTexture {
  size: number;
  /** First row at the bottom */
  pixels: Uint8Array<ArrayBuffer>;
}

export function textureCanvas({ size, pixels }: FinishedTexture): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const image = new ImageData(size, size);
  const row = size * 4;
  for (let y = 0; y < size; y++) image.data.set(pixels.subarray((size - 1 - y) * row, (size - y) * row), y * row);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  canvas.getContext('2d')!.putImageData(image, 0, 0);
  return canvas;
}

export async function texturePng(texture: FinishedTexture): Promise<Blob> {
  const canvas = textureCanvas(texture);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('The texture could not be written.');
  return blob;
}

/** The model in its pose with the paint as its texture and the strands as meshes, for other 3D programs. */
export async function modelGlb(root: THREE.Object3D, texture: FinishedTexture): Promise<Blob> {
  const originals: THREE.Object3D[] = [];
  root.traverse((o) => originals.push(o));
  const painted = new Set<THREE.Object3D>(paintableMeshes(root));
  // Copying a node writes its user data to text, and the stage keeps whole materials in there
  const notes = originals.map((o) => o.userData);
  let copy: THREE.Object3D;
  try {
    originals.forEach((o) => (o.userData = {}));
    copy = SkeletonUtils.clone(root);
  } finally {
    originals.forEach((o, i) => (o.userData = notes[i]));
  }
  const copies: THREE.Object3D[] = [];
  copy.traverse((o) => copies.push(o));

  const canvas = textureCanvas(texture);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const trash: Array<{ dispose(): void }> = [map];
  const extra: THREE.Object3D[] = [];
  copies.forEach((node, i) => {
    const original = originals[i] as THREE.Mesh;
    if (!original.isMesh) return;
    const isStrands = Boolean(notes[i].isStrands);
    if ((!isStrands && !painted.has(original)) || !original.visible) {
      extra.push(node);
      return;
    }
    const from = originalGeometry(original);
    const geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) {
      if (from.attributes[name]) geometry.setAttribute(name, from.attributes[name]);
    }
    if (isStrands) geometry.setAttribute('color', from.attributes.color);
    else {
      geometry.setAttribute('uv', from.attributes.paintUv);
      geometry.morphAttributes = from.morphAttributes;
      geometry.morphTargetsRelative = from.morphTargetsRelative;
    }
    geometry.setIndex(from.index);
    from.groups.forEach((g) => geometry.addGroup(g.start, g.count, g.materialIndex));
    const looks = [notes[i].origMaterial ?? original.material].flat() as THREE.MeshStandardMaterial[];
    const materials = looks.map(
      (m) =>
        new THREE.MeshStandardMaterial({
          name: m.name,
          map: isStrands ? null : map,
          vertexColors: isStrands,
          roughness: m.roughness ?? 0.6,
          metalness: m.metalness ?? 0,
          opacity: m.opacity,
          transparent: m.transparent,
          side: isStrands ? THREE.FrontSide : THREE.DoubleSide,
        })
    );
    const mesh = node as THREE.Mesh;
    mesh.geometry = geometry;
    mesh.material = materials.length > 1 ? materials : materials[0];
    trash.push(geometry, ...materials);
  });
  extra.forEach((node) => {
    // Something else may hang on it
    if (node.children.length) (node as THREE.Mesh).geometry = new THREE.BufferGeometry();
    else node.removeFromParent();
  });
  try {
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
    const data = await new GLTFExporter().parseAsync(copy, { binary: true, onlyVisible: true, maxTextureSize: 4096 });
    return new Blob([data as ArrayBuffer], { type: 'model/gltf-binary' });
  } finally {
    // The attributes belong to the stage, only what was made here goes
    trash.forEach((t) => t.dispose());
    canvas.width = canvas.height = 0;
  }
}
