import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { use3DStore } from '../../stores/use3DStore';
import { addOutline, addOutlineNormals, closeHoles } from '../outline3D';

describe('3D outline', () => {
  it('is off by default', () => {
    expect(use3DStore.getState().toonOutline).toBe(false);
  });

  it('gives all faces at a hard edge the same normal, so the line has no gaps', () => {
    const box = new THREE.BoxGeometry(2, 2, 2);
    addOutlineNormals(box);
    const { position, outlineNormal } = box.attributes;
    for (let v = 0; v < position.count; v++) {
      const corner = new THREE.Vector3().fromBufferAttribute(position, v).normalize();
      expect(new THREE.Vector3().fromBufferAttribute(outlineNormal, v).distanceTo(corner)).toBeLessThan(1e-5);
    }
  });

  it('closes the holes of a cut model and keeps following its vertices', () => {
    // A box welded into 8 vertices, without its last side
    const open = new THREE.BufferGeometry();
    open.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1], 3)
    );
    open.setIndex([0, 2, 1, 0, 3, 2, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
    const whole = closeHoles(open);
    expect(whole.index!.count).toBe(36);
    expect(whole.attributes).toBe(open.attributes);
    expect(closeHoles(open)).toBe(whole);
    // Nothing left to close, and the new side faces out like the others
    expect(closeHoles(whole)).toBe(whole);
  });

  it('follows the bones of a posed model and stays out of clicks', () => {
    const geometry = new THREE.BoxGeometry();
    const count = geometry.attributes.position.count;
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
    const bone = new THREE.Bone();
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    const outline = addOutline(mesh, false) as THREE.SkinnedMesh;
    expect(outline.isSkinnedMesh).toBe(true);
    expect(outline.skeleton).toBe(mesh.skeleton);
    expect(outline.parent).toBe(mesh);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));
    expect(ray.intersectObject(outline)).toHaveLength(0);
  });

  it('skips glass', () => {
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.3 });
    expect(addOutline(new THREE.Mesh(new THREE.BoxGeometry(), glass), false)).toBeNull();
  });
});
