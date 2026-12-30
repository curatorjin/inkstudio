import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';

export type Model3DFormat = 'glb' | 'gltf' | 'obj' | 'fbx';

/** For file inputs */
export const MODEL_3D_ACCEPT = '.glb,.gltf,.obj,.fbx';

export function model3DFormat(fileName: string): Model3DFormat | null {
  return (/\.(glb|gltf|obj|fbx)$/i.exec(fileName.trim())?.[1].toLowerCase() as Model3DFormat | undefined) ?? null;
}

/** Textures that never loaded would paint the model black. */
function dropMissingTextures(model: THREE.Object3D): void {
  model.traverse((child) => {
    const { material } = child as THREE.Mesh;
    if (!material) return;
    for (const mat of Array.isArray(material) ? material : [material]) {
      const slots = mat as unknown as Record<string, unknown>;
      for (const [slot, value] of Object.entries(slots)) {
        const texture = value as THREE.Texture | null;
        if (texture?.isTexture && !texture.image) {
          slots[slot] = null;
          mat.needsUpdate = true;
        }
      }
    }
  });
}

async function parseFbx(data: ArrayBuffer): Promise<THREE.Object3D> {
  const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
  const manager = new THREE.LoadingManager();
  const blobs = new Set<string>();
  let loading = false;
  const texturesDone = new Promise<void>((resolve) => {
    manager.onStart = () => (loading = true);
    manager.onLoad = resolve;
  });
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:')) blobs.add(url);
    // Only textures packed into the file can be read, others are paths on the author's computer
    return /^(blob|data):/.test(url) ? url : 'data:,';
  });

  const model = new FBXLoader(manager).parse(data, '');
  if (loading) await texturesDone;
  blobs.forEach((url) => URL.revokeObjectURL(url));
  dropMissingTextures(model);

  let hasMesh = false;
  model.traverse((child) => (hasMesh ||= Boolean((child as THREE.Mesh).isMesh)));
  if (!hasMesh) throw new Error('The FBX file has no mesh, only a skeleton or an animation.');
  // The loader turns Z-up files on the model itself, and the stage resets the rotation of what it gets
  return new THREE.Group().add(model);
}

/** Reads a model from the contents of its file, without any network requests. */
export async function parseModel3D(data: ArrayBuffer, format: Model3DFormat): Promise<THREE.Object3D> {
  if (format === 'fbx') return parseFbx(data);
  if (format === 'obj') return new OBJLoader().parse(new TextDecoder().decode(data));
  const source = format === 'gltf' ? new TextDecoder().decode(data) : data;
  return (await new GLTFLoader().parseAsync(source, '')).scene;
}
