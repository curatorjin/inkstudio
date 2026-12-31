// @ts-expect-error node built-in available in vitest runtime without @types/node
import fs from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { parseModel3D } from '../../loadModel3D';
import { applyBodyShape, setupMannequinBody } from '../../mannequinBody';
import { closeHoles } from '../../outline3D';
import { createFrameView } from '../frameView';
import { applyPaintLayout, createPaintLayoutNow, layoutFits, paintableMeshes, splitOf } from '../paintLayout';
import { PosedModel, ProjectedModel } from '../posedModel';

async function load(file: string) {
  const data = fs.readFileSync(`public/models/${file}`);
  const root = await parseModel3D(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), 'glb');
  root.updateMatrixWorld(true);
  return root;
}

const shape = { gender: 0.5, age: 0.5, muscle: 0.5, weight: 0.5 };

describe('painted model in its pose', () => {
  it('keeps the shape, the shading, and the skeleton of the mannequin', async () => {
    const [plain, cut] = [await load('mannequin.glb'), await load('mannequin.glb')];
    const [a, b] = [setupMannequinBody(plain)!, setupMannequinBody(cut)!];
    const meshes = paintableMeshes(cut);
    const layout = createPaintLayoutNow(meshes);
    applyPaintLayout(meshes, layout);
    expect(layoutFits(meshes, layout)).toBe(true);
    for (const body of [a, b]) applyBodyShape(body, { ...shape, weight: 0.9, gender: 0.1 });
    for (const name of ['position', 'normal']) {
      const [x, y] = [a.mesh.geometry.attributes[name].array, b.mesh.geometry.attributes[name].array];
      expect(y.length).toBeGreaterThan(x.length);
      expect(Array.from(y.slice(0, x.length))).toEqual(Array.from(x));
      const split = splitOf(b.mesh.geometry)!;
      split.from.forEach((from, i) => expect(y[(split.count + i) * 3 + 1]).toBe(x[from * 3 + 1]));
    }
    expect(b.restPositions.length).toBe(a.restPositions.length);
    // No lids over the cuts
    expect(closeHoles(b.mesh.geometry).index!.count).toBe(closeHoles(a.mesh.geometry).index!.count);
  });

  it('poses vertices like three does', async () => {
    const root = await load('mannequin.glb');
    const body = setupMannequinBody(root)!;
    const wrap = new THREE.Group();
    wrap.add(root);
    wrap.rotation.set(0.3, 1, -0.2);
    wrap.scale.setScalar(1.4);
    applyPaintLayout([body.mesh], createPaintLayoutNow([body.mesh]));
    body.bones[5].rotation.z = 0.7;
    body.bones[20].rotation.x = 0.9;
    wrap.updateMatrixWorld(true);
    body.mesh.skeleton.update();
    const model = new PosedModel([body.mesh], () => body.restPositions);
    model.update();
    const p = new THREE.Vector3();
    for (let v = 0; v < model.position.length / 3; v += 97) {
      body.mesh.getVertexPosition(v, p).applyMatrix4(body.mesh.matrixWorld);
      expect(p.distanceTo(new THREE.Vector3().fromArray(model.position, v * 3))).toBeLessThan(1e-4);
      expect(Math.hypot(...model.normal.slice(v * 3, v * 3 + 3))).toBeCloseTo(1, 4);
    }
  });

  it('finds the other side in any pose', async () => {
    const root = await load('mannequin.glb');
    const body = setupMannequinBody(root)!;
    applyBodyShape(body, shape);
    applyPaintLayout([body.mesh], createPaintLayoutNow([body.mesh]));
    const model = new PosedModel([body.mesh], () => body.restPositions);
    root.updateMatrixWorld(true);
    model.update();
    const restPose = model.position.slice();
    body.bones[body.extras.joints.findIndex((n) => /upperarm_l|upper_arm_l|arm.*_l/i.test(n))].rotation.z = 1.1;
    root.updateMatrixWorld(true);
    model.update();
    model.buildMirrorNow();
    const other = model.mirrored()!;
    let found = 0;
    const count = model.position.length / 3;
    const nearest = (x: number, y: number, z: number) => {
      let best = [Infinity, 0];
      for (let v = 0; v < count; v++) {
        const d = Math.hypot(restPose[v * 3] - x, restPose[v * 3 + 1] - y, restPose[v * 3 + 2] - z);
        if (d < best[0]) best = [d, v];
      }
      return best;
    };
    for (let v = 0; v < count; v += 501) {
      if (other.position[v * 4 + 3] < 0.99) continue;
      found++;
      const [d, twin] = nearest(-restPose[v * 3], restPose[v * 3 + 1], restPose[v * 3 + 2]);
      if (d > 1e-3) continue;
      const at = new THREE.Vector3().fromArray(other.position, v * 4);
      expect(at.distanceTo(new THREE.Vector3().fromArray(model.position, twin * 3))).toBeLessThan(0.01);
    }
    expect(found).toBeGreaterThan((count / 501) * 0.95);
  });

  it('picks the front of the surface', () => {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24));
    mesh.position.x = 0.4;
    mesh.updateMatrixWorld(true);
    applyPaintLayout([mesh], createPaintLayoutNow([mesh]));
    const model = new PosedModel([mesh], () => null);
    model.update();
    const camera = new THREE.PerspectiveCamera(45, 2, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.updateMatrixWorld(true);
    const frame = createFrameView(camera, { width: 1000, height: 500 }, { left: 400, top: 100, width: 300, height: 250 });
    const projected = new ProjectedModel(model, frame);
    const ray = new THREE.Raycaster();
    for (const [x, y] of [[560, 250], [500, 200], [640, 330]]) {
      const hit = projected.pick(x - 400, y - 100)!;
      ray.setFromCamera(new THREE.Vector2((x / 1000) * 2 - 1, 1 - (y / 500) * 2), camera);
      const expected = ray.intersectObject(mesh)[0].point;
      expect(model.at(hit).position.distanceTo(expected)).toBeLessThan(2e-3);
      expect(hit.depth).toBeCloseTo(5 - expected.z, 2);
      const seen = new Set<number>();
      projected.eachIn([x - 402, y - 102, x - 398, y - 98], (t) => seen.add(t));
      expect(seen.has(hit.triangle)).toBe(true);
      expect(seen.size).toBeLessThan(60);
    }
    expect(projected.pick(5, 5)).toBeNull();
  });
});
