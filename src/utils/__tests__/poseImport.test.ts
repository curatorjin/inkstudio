// @ts-expect-error node built-in available in vitest runtime without @types/node
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { rememberRestPose } from '../jointHandles3D';
import { createDefaultMannequinState, mannequinJointBones, setupMannequinBody } from '../mannequinBody';
import { findPoseJoints, parsePoseFile } from '../poseImport';
import type { StageObject } from '../stageObjects3D';

async function figure(): Promise<StageObject> {
  const file = fs.readFileSync('public/models/mannequin.glb');
  const root = await new Promise<THREE.Group>((resolve, reject) =>
    new GLTFLoader().parse(
      file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
      '',
      (g) => resolve(g.scene),
      reject
    )
  );
  const body = setupMannequinBody(root)!;
  const bones = mannequinJointBones(body);
  rememberRestPose(bones);
  root.updateMatrixWorld(true);
  return {
    id: 'figure', name: 'figure', visible: true, kind: 'imported', primitiveType: null, file: null, root, bones, body,
    mannequin: createDefaultMannequinState(), joints: null, ikHandles: null, ikContainer: null,
  };
}

/** Direction from one joint of the figure to another */
function toward(obj: StageObject, from: string, to: string): THREE.Vector3 {
  obj.root.updateMatrixWorld(true);
  const joints = findPoseJoints(obj.root);
  const at = (name: string) => joints.get(name)!.getWorldPosition(new THREE.Vector3());
  return at(to).sub(at(from)).normalize();
}

const joint = (name: string, offset: string, inner: string) =>
  `JOINT ${name}\n{\nOFFSET ${offset}\nCHANNELS 3 Zrotation Xrotation Yrotation\n${inner}\n}`;
const end = 'End Site\n{\nOFFSET 0 5 0\n}';
const limbs = (side: string, x: number) => ({
  arm: joint(`${side}Arm`, `${x * 15} 10 0`, joint(`${side}ForeArm`, `${x * 25} 0 0`, joint(`${side}Hand`, `${x * 25} 0 0`, end))),
  leg: joint(`${side}UpLeg`, `${x * 9} -5 0`, joint(`${side}Leg`, '0 -42 0', joint(`${side}Foot`, '0 -42 0', end))),
});
const [left, right] = [limbs('Left', 1), limbs('Right', -1)];
const spine = joint('Spine', '0 10 0', `${joint('Neck', '0 35 0', joint('Head', '0 10 0', end))}\n${left.arm}\n${right.arm}`);
const hierarchy = `HIERARCHY\nROOT Hips\n{\nOFFSET 0 0 0\nCHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n${spine}\n${left.leg}\n${right.leg}\n}`;
const order = [...hierarchy.matchAll(/(?:ROOT|JOINT) (\w+)/g)].map((m) => m[1]);
/** A frame with one joint turned around Z */
const frame = (name: string, z: number) => ['0 90 0', ...order.map((n) => `${n === name ? z : 0} 0 0`)].join(' ');
const bvh = `${hierarchy}\nMOTION\nFrames: 2\nFrame Time: 0.033\n${frame('', 0)}\n${frame('LeftArm', 90)}\n`;

describe('poses of other programs', () => {
  it('takes a frame of a .bvh recording', async () => {
    const pose = parsePoseFile('walk.bvh', bvh);
    expect(pose.frameCount).toBe(2);
    expect(pose.isHuman).toBe(true);
    const obj = await figure();
    expect(pose.applyTo(obj, 0)).toBe(true);
    expect(Math.abs(toward(obj, 'upperarm_l', 'forearm_l').x)).toBeGreaterThan(0.95);
    expect(toward(obj, 'thigh_l', 'shin_l').y).toBeLessThan(-0.95);
    pose.applyTo(obj, 1);
    expect(toward(obj, 'upperarm_l', 'forearm_l').y).toBeGreaterThan(0.95);
    expect(Math.abs(toward(obj, 'upperarm_r', 'forearm_r').x)).toBeGreaterThan(0.95);
  });

  it('takes a JustSketchMe pose', async () => {
    const zero = { x: 0, y: 0, z: 0 };
    const pose = parsePoseFile('a.jsmp', JSON.stringify({
      pose: { mixamorigHips: zero, mixamorigSpine: zero, mixamorigHead: zero, mixamorigLeftArm: { x: 0, y: 0, z: -Math.PI / 2 }, mixamorigRightArm: zero },
    }));
    const obj = await figure();
    expect(pose.applyTo(obj)).toBe(true);
    expect(toward(obj, 'upperarm_l', 'forearm_l').y).toBeLessThan(-0.95);
  });

  it('explains what is not a pose', () => {
    expect(() => parsePoseFile('a.bvh', 'hello')).toThrow('not a pose');
    expect(() => parsePoseFile('a.bvh', bvh.slice(0, bvh.indexOf('MOTION')))).toThrow('not a pose');
    expect(() => parsePoseFile('a.jsmp', '{"characters":[]}')).toThrow('whole JustSketchMe scene');
  });
});
