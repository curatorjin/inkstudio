// @ts-expect-error node built-in available in vitest runtime without @types/node
import fs from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { rememberRestPose } from '../jointHandles3D';
import {
  applyHandCurls,
  FINGER_NAMES,
  type HandCurls,
  type HandSide,
  type MannequinBody,
  mannequinJointBones,
  resetMannequinPose,
  setupMannequinBody,
} from '../mannequinBody';
import { applyHandPose, HandPoseSmoother, matchHands, solveHandPose, tipDirection, type TrackedHand } from '../handTracking';

const load = async (name: string): Promise<MannequinBody> => {
  const data = fs.readFileSync(`public/models/${name}`);
  const scene = await new Promise<THREE.Group>((resolve, reject) =>
    new GLTFLoader().parse(
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      '',
      (g) => resolve(g.scene),
      reject
    )
  );
  const body = setupMannequinBody(scene)!;
  rememberRestPose(mannequinJointBones(body));
  scene.updateMatrixWorld(true);
  return body;
};

const bone = (body: MannequinBody, name: string) => body.bones[body.extras.joints.indexOf(name)];
const at = (body: MannequinBody, name: string) => bone(body, name).getWorldPosition(new THREE.Vector3());

/** What a perfect tracker reports for a posed model, seen from anywhere */
function look(body: MannequinBody, side: HandSide, view = new THREE.Quaternion()): TrackedHand {
  const s = side[0];
  const points = [at(body, `hand_${s}`)];
  for (const finger of FINGER_NAMES) {
    for (const j of [1, 2, 3]) points.push(at(body, `${finger}_0${j}_${s}`));
    const last = `${finger}_03_${s}`;
    points.push(bone(body, last).localToWorld(tipDirection(body, last).clone().multiplyScalar(0.02)));
  }
  const origin = points[0].clone();
  return {
    side,
    points: points.map((p) => {
      const q = p.sub(origin).applyQuaternion(view);
      return { x: q.x, y: -q.y, z: -q.z };
    }),
  };
}

const degrees = (a: THREE.Quaternion, b: THREE.Quaternion) => THREE.MathUtils.radToDeg(a.angleTo(b));

describe('hand scanner pose', () => {
  let left: MannequinBody;
  let right: MannequinBody;
  let figure: MannequinBody;

  beforeAll(async () => {
    [left, right, figure] = await Promise.all(['hand-left.glb', 'hand-right.glb', 'mannequin.glb'].map(load));
  });
  beforeEach(() => [left, right, figure].forEach(resetMannequinPose));

  const poses: Array<[string, HandCurls]> = [
    ['open', [0, 0, 0, 0, 0]],
    ['fist', [0.6, 1, 1, 1, 1]],
    ['pointing', [0.7, 0, 0.9, 0.95, 1]],
    ['half closed', [0.3, 0.3, 0.4, 0.5, 0.6]],
  ];

  /** Largest angle between the same finger bones of two hands, degrees */
  const worstBone = (a: TrackedHand, b: TrackedHand, mirrored = false) => {
    const dir = ({ points }: TrackedHand, i: number, flip: number) =>
      new THREE.Vector3(
        (points[i + 1].x - points[i].x) * flip,
        points[i + 1].y - points[i].y,
        points[i + 1].z - points[i].z
      );
    const starts = [1, 5, 9, 13, 17].flatMap((f) => [f, f + 1, f + 2]);
    return THREE.MathUtils.radToDeg(
      Math.max(...starts.map((i) => dir(a, i, 1).angleTo(dir(b, i, mirrored ? -1 : 1))))
    );
  };

  it.each(poses)('repeats a hand that is %s', (_, curls) => {
    for (const [body, side] of [[left, 'left'], [right, 'right'], [figure, 'left'], [figure, 'right']] as const) {
      applyHandCurls(body, side, curls);
      const wanted = look(body, side);
      const view = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.7, -1.9, 0.4));
      const pose = solveHandPose(body, side, look(body, side, view))!;
      resetMannequinPose(body);
      applyHandPose(body, pose);
      expect(worstBone(look(body, side), wanted), side).toBeLessThan(14);
      curls.slice(1).forEach((c, i) => expect(Math.abs(pose.curls[i + 1] - c)).toBeLessThan(0.12));
      resetMannequinPose(body);
    }
  });

  it('puts a left hand on the right one mirrored', () => {
    applyHandCurls(left, 'left', [0.5, 0, 0.8, 0.2, 1]);
    applyHandPose(right, solveHandPose(right, 'right', look(left, 'left'))!);
    expect(worstBone(look(right, 'right'), look(left, 'left'), true)).toBeLessThan(14);
  });

  it('never bends a finger the wrong way', () => {
    const hand = look(left, 'left');
    const points = hand.points.map((p) => ({ ...p }));
    // The index finger folded flat onto the back of the hand
    points[8] = { x: points[5].x, y: points[5].y, z: points[5].z + 0.05 };
    points[7] = { x: points[6].x, y: points[6].y, z: points[6].z + 0.03 };
    const { joints } = solveHandPose(left, 'left', { ...hand, points })!;
    expect(degrees(joints.get('index_02_l')!, new THREE.Quaternion())).toBeLessThan(113);
    expect(solveHandPose(left, 'left', { ...hand, points: points.slice(0, 5) })).toBeNull();
    expect(solveHandPose(left, 'right', hand)).toBeNull();
  });

  it('leaves the wrist and the other hand alone', () => {
    const wrist = bone(figure, 'hand_l');
    wrist.rotation.z = 0.4;
    const before = wrist.quaternion.clone();
    applyHandCurls(left, 'left', [0.6, 1, 1, 1, 1]);
    applyHandPose(figure, solveHandPose(figure, 'left', look(left, 'left'))!);
    expect(degrees(wrist.quaternion, before)).toBeCloseTo(0);
    expect(degrees(bone(figure, 'index_02_r').quaternion, new THREE.Quaternion())).toBeCloseTo(0);
    expect(degrees(bone(figure, 'index_02_l').quaternion, new THREE.Quaternion())).toBeGreaterThan(60);
  });

  it('poses both hands with one, and each with its own once two were seen', () => {
    const [l, r]: TrackedHand[] = [{ side: 'left', points: [] }, { side: 'right', points: [] }];
    expect(matchHands([r], ['right', 'left'], false)).toEqual([['right', r], ['left', r]]);
    expect(matchHands([l, r], ['right', 'left'], true)).toEqual([['right', r], ['left', l]]);
    expect(matchHands([l], ['right', 'left'], true)).toEqual([['left', l]]);
    expect(matchHands([l], ['right'], true)).toEqual([['right', l]]);
    expect(matchHands([], ['right', 'left'], false)).toEqual([]);
  });

  it('calms small shakes and follows big moves', () => {
    const turn = (deg: number) => ({
      joints: new Map([['index_02_l', new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(deg))]]),
      curls: [0, 0, 0, 0, 0] as HandCurls,
    });
    const angle = (pose: ReturnType<typeof turn>) => degrees(pose.joints.get('index_02_l')!, new THREE.Quaternion());
    const smoother = new HandPoseSmoother();
    smoother.next(turn(0), 33);
    expect(angle(smoother.next(turn(2), 33))).toBeLessThan(0.8);
    smoother.reset();
    smoother.next(turn(0), 33);
    expect(angle(smoother.next(turn(60), 33))).toBeGreaterThan(40);
  });
});
