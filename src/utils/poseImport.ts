/**
 * Poses from other programs: motion capture (`.bvh`) and JustSketchMe (`.jsmp`).
 *
 * Every rig rests in a pose of its own: arms out, arms down, elbows bent. So bones are compared by
 * where they point at rest, and only the turn away from there goes over to the figure.
 */
import * as THREE from 'three';
import { resetJoint } from './jointHandles3D';
import { findHumanoidBones, readBoneName } from './mannequin3D';
import { createDefaultMannequinState } from './mannequinBody';
import type { StageObject } from './stageObjects3D';

type Side = 'l' | 'r';

const FINGERS: Array<[string, RegExp]> = [
  ['thumb', /thumb/],
  ['index', /index/],
  ['middle', /middle|^(hand|finger)?mid/],
  ['ring', /ring/],
  ['pinky', /pinky|little/],
];

/** Joints of a person by the names the built-in figure uses, like `upperarm_l` or `index_02_r` */
export type Joints = Map<string, THREE.Object3D>;

export interface PoseSource {
  frameCount: number;
  /** Moves the skeleton. Only its turned joints matter, not where it stands. */
  setFrame(frame: number): void;
  root: THREE.Object3D;
  /** A recorded person can face anywhere, the figure should keep looking at the viewer. */
  isRecording: boolean;
}

export function findPoseJoints(root: THREE.Object3D): Joints {
  const joints: Joints = new Map();
  const found = findHumanoidBones(root);
  const put = (name: string, bone: THREE.Object3D | null | undefined) => {
    if (bone && !joints.has(name)) joints.set(name, bone);
  };
  const parentBone = (bone: THREE.Object3D | undefined) => ((bone?.parent as THREE.Bone | null)?.isBone ? bone!.parent! : undefined);

  put('hips', found.hips);
  put('neck', found.neck);
  put('head', found.head);
  for (const [long, side] of [['left', 'l'], ['right', 'r']] as const) {
    const forearm = found[`${long}LowerArm`];
    // Some rigs name the joints and not the bones, so what comes before the elbow is the upper arm
    const upperarm = parentBone(forearm) ?? found[`${long}UpperArm`];
    put(`forearm_${side}`, forearm);
    put(`upperarm_${side}`, upperarm);
    put(`hand_${side}`, found[`${long}Hand`]);
    const clavicle = parentBone(upperarm);
    if (clavicle && readBoneName(clavicle.name).side === long) put(`clavicle_${side}`, clavicle);
    const shin = found[`${long}LowerLeg`];
    put(`shin_${side}`, shin);
    put(`thigh_${side}`, parentBone(shin) ?? found[`${long}UpperLeg`]);
    put(`foot_${side}`, found[`${long}Foot`]);
  }

  // The chest is the last joint of the back, the one both arms hang on
  const above = (bone: THREE.Object3D | undefined) => {
    const chain: THREE.Object3D[] = [];
    for (let b = parentBone(bone); b && b !== found.hips; b = parentBone(b)) chain.push(b);
    return chain;
  };
  const right = new Set(above(joints.get('upperarm_r')));
  const back = above(joints.get('upperarm_l')).filter((b) => right.has(b));
  put('chest', back[0] ?? found.chest);
  if (back.length > 1) put('spine', back[back.length > 2 ? 1 : back.length - 1]);
  else if (found.spine !== joints.get('chest')) put('spine', found.spine);

  const fingers = new Map<string, Array<{ bone: THREE.Object3D; number: number }>>();
  root.traverse((obj) => {
    if (!(obj as THREE.Bone).isBone) return;
    const { side, part, words } = readBoneName(obj.name);
    if (!side || words.some((w) => /^(ik|end|nub|metacarpal|meta|in)$/.test(w))) return;
    if (/^toe/.test(part)) {
      put(`toe_${side[0]}`, obj);
      return;
    }
    const finger = FINGERS.find(([, pattern]) => pattern.test(part))?.[0];
    if (!finger || /toe/.test(part)) return;
    const key = `${finger}:${side[0]}`;
    const number = Number(words.find((w) => /^\d+$/.test(w)) ?? NaN);
    fingers.set(key, [...(fingers.get(key) ?? []), { bone: obj, number }]);
  });
  for (const [key, bones] of fingers) {
    const [finger, side] = key.split(':');
    const numbered = bones.every((b) => Number.isFinite(b.number));
    const start = numbered ? Math.max(1, Math.min(...bones.map((b) => b.number))) : 0;
    bones.forEach(({ bone, number }, i) => {
      const index = numbered ? number - start : i;
      if (index >= 0 && index < 3) put(`${finger}_0${index + 1}_${side}`, bone);
    });
  }
  return joints;
}

/** Enough of a person to pose: something in both arms or both legs */
export function isPosable(joints: Joints): boolean {
  const has = (...names: string[]) => names.every((n) => joints.has(n));
  return has('hips') && (has('upperarm_l', 'upperarm_r', 'forearm_l') || has('thigh_l', 'thigh_r', 'shin_l'));
}

interface RestPose {
  joints: Joints;
  /** Turns the rig so that it stands up along Y, faces Z, and has its left side at X */
  upright: THREE.Quaternion;
  /** Rotation of every joint at rest, in the space of the root */
  rotations: Map<string, THREE.Quaternion>;
  /** From a bone that points the standard way to how it points in this rig, once upright */
  frames: Map<string, THREE.Quaternion>;
}

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);

const basis = (along: THREE.Vector3, across: THREE.Vector3): THREE.Quaternion | null => {
  const a = along.clone().normalize();
  const b = across.clone().addScaledVector(a, -across.dot(a));
  if (a.lengthSq() < 0.5 || b.lengthSq() < 1e-8) return null;
  b.normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, a.clone().cross(b)));
};

/** Like `basis`, but from a standard pair of directions */
function turn(from: [THREE.Vector3, THREE.Vector3], along: THREE.Vector3, across: THREE.Vector3): THREE.Quaternion | null {
  const a = basis(...from);
  const b = basis(along, across);
  return a && b && b.multiply(a.invert());
}

function rotationIn(root: THREE.Object3D, bone: THREE.Object3D): THREE.Quaternion {
  const inRoot = root.getWorldQuaternion(new THREE.Quaternion()).invert();
  return inRoot.multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
}

/** Measures a rig that stands in its rest pose. */
function readRest(root: THREE.Object3D, joints: Joints): RestPose {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const upright = new THREE.Quaternion();
  const at = (name: string) =>
    joints.get(name)?.getWorldPosition(new THREE.Vector3()).applyMatrix4(toRoot).applyQuaternion(upright);
  const between = (from: string, to: string) => {
    const [a, b] = [at(from), at(to)];
    const d = a && b && b.sub(a);
    return d && d.lengthSq() > 1e-10 ? d : null;
  };

  const top = ['head', 'neck', 'chest', 'spine'].find((n) => between('hips', n));
  const up = top && between('hips', top);
  const left = between('thigh_r', 'thigh_l') ?? between('upperarm_r', 'upperarm_l');
  if (up && left) {
    // A slightly bent back doesn't mean that the whole rig leans
    const axis = [X, Y, new THREE.Vector3(0, 0, 1)].reduce((a, b) => (Math.abs(b.dot(up)) > Math.abs(a.dot(up)) ? b : a));
    const snapped = axis.clone().multiplyScalar(Math.sign(axis.dot(up)) || 1);
    const straight = snapped.dot(up) / up.length() > 0.8 ? snapped : up;
    const q = basis(straight, left);
    const standard = basis(Y, X);
    if (q && standard) upright.copy(standard.multiply(q.invert()));
  }

  const rotations = new Map([...joints].map(([name, bone]) => [name, rotationIn(root, bone)]));
  const frames = new Map<string, THREE.Quaternion>();
  for (const s of ['l', 'r'] as Side[]) {
    const out = X.clone().multiplyScalar(s === 'l' ? 1 : -1);
    const hinge = Y.clone().multiplyScalar(s === 'l' ? -1 : 1);
    const swing = (dir: THREE.Vector3, from = out) => new THREE.Quaternion().setFromUnitVectors(from, dir.clone().normalize());
    const upper = between(`upperarm_${s}`, `forearm_${s}`);
    const fore = between(`forearm_${s}`, `hand_${s}`);
    if (upper) {
      const bend = fore && upper.angleTo(fore) > 0.14 ? upper.clone().cross(fore) : null;
      // An elbow bent backwards at rest is only noise in the measurements
      const usable = bend && bend.clone().normalize().dot(hinge.clone().applyQuaternion(swing(upper))) > 0.3 ? bend : null;
      frames.set(`upperarm_${s}`, (usable && turn([out, hinge], upper, usable)) || swing(upper));
      if (fore) frames.set(`forearm_${s}`, (usable && turn([out, hinge], fore, usable)) || swing(fore));
    }
    const arm = frames.get(`forearm_${s}`) ?? frames.get(`upperarm_${s}`);

    const knuckles = between(`hand_${s}`, `middle_01_${s}`) ?? between(`hand_${s}`, `index_01_${s}`);
    const across = between(`pinky_01_${s}`, `index_01_${s}`) ?? between(`ring_01_${s}`, `index_01_${s}`);
    const hand = (knuckles && across && turn([out, new THREE.Vector3(0, 0, 1)], knuckles, across)) || arm;
    if (hand) {
      frames.set(`hand_${s}`, hand);
      for (const [finger] of FINGERS) {
        for (let j = 1; j <= 3; j++) {
          const name = `${finger}_0${j}_${s}`;
          if (!joints.has(name)) continue;
          // Thumbs rest at an angle of their own in every hand, they only follow the turn
          const dir = finger === 'thumb' ? null : (between(name, `${finger}_0${j + 1}_${s}`) ?? between(`${finger}_0${j - 1}_${s}`, name));
          frames.set(name, (dir && across && turn([out, new THREE.Vector3(0, 0, 1)], dir, across)) || hand);
        }
      }
    }
    const down = Y.clone().negate();
    const thigh = between(`thigh_${s}`, `shin_${s}`);
    const shin = between(`shin_${s}`, `foot_${s}`);
    if (thigh) frames.set(`thigh_${s}`, swing(thigh, down));
    if (shin) frames.set(`shin_${s}`, swing(shin, down));
  }
  return { joints, upright, rotations, frames };
}

const lowest = (joints: Joints, space: THREE.Object3D) =>
  Math.min(...[...joints.values()].map((b) => space.worldToLocal(b.getWorldPosition(new THREE.Vector3())).y));

/** Recordings of some programs stand along Z. */
function worldUp(source: PoseSource, joints: Joints): THREE.Quaternion {
  const sum = new THREE.Vector3();
  const hips = joints.get('hips');
  const head = joints.get('head') ?? joints.get('neck') ?? joints.get('chest');
  if (!hips || !head || !source.isRecording) return new THREE.Quaternion();
  const steps = Math.min(12, source.frameCount);
  for (let i = 0; i < steps; i++) {
    source.setFrame(Math.floor((i * source.frameCount) / steps));
    source.root.updateMatrixWorld(true);
    sum.add(head.getWorldPosition(new THREE.Vector3()).sub(hips.getWorldPosition(new THREE.Vector3())).normalize());
  }
  const isZ = Math.abs(sum.z) > Math.abs(sum.y) * 1.5;
  return new THREE.Quaternion().setFromUnitVectors(isZ ? new THREE.Vector3(0, 0, Math.sign(sum.z)) : Y, Y);
}

export class PoseImport {
  readonly frameCount: number;
  private readonly rest: RestPose;
  private readonly up: THREE.Quaternion;

  /** `source` has to stand in its rest pose. */
  constructor(private readonly source: PoseSource) {
    this.frameCount = source.frameCount;
    this.rest = readRest(source.root, findPoseJoints(source.root));
    this.up = worldUp(source, this.rest.joints);
  }

  get isHuman(): boolean {
    return isPosable(this.rest.joints);
  }

  /** Poses a figure or an imported model with a skeleton. False if it has none of a person. */
  applyTo(obj: StageObject, frame = 0): boolean {
    const joints = findPoseJoints(obj.root);
    if (!isPosable(joints)) return false;
    const bones: THREE.Object3D[] = [];
    obj.root.traverse((o) => (o as THREE.Bone).isBone && !o.name.startsWith('eye_') && bones.push(o));
    bones.forEach((b) => resetJoint(b as THREE.Bone));
    const hips = joints.get('hips')!;
    const home = hips.userData.restPosition as THREE.Vector3 | undefined;
    if (home) hips.position.copy(home);

    const target = readRest(obj.root, joints);
    const floor = lowest(joints, hips.parent!);
    const { source, rest } = this;
    source.setFrame(Math.min(Math.max(0, Math.round(frame)), this.frameCount - 1));
    source.root.updateMatrixWorld(true);

    // How far each joint turned away from rest, both rigs upright
    const fromUpright = rest.upright.clone().invert();
    const turns = new Map<string, THREE.Quaternion>();
    for (const [name, bone] of rest.joints) {
      const now = rotationIn(source.root, bone).multiply(rest.rotations.get(name)!.clone().invert());
      turns.set(name, this.up.clone().multiply(now).multiply(fromUpright));
    }
    if (source.isRecording) {
      const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(turns.get('hips')!);
      if (Math.hypot(facing.x, facing.z) > 0.3) {
        const back = new THREE.Quaternion().setFromAxisAngle(Y, -Math.atan2(facing.x, facing.z));
        turns.forEach((q) => q.premultiply(back));
      }
    }

    const names = new Map([...joints].map(([name, bone]) => [bone, name]));
    const toTarget = target.upright.clone().invert();
    // Parents come before their children
    for (const bone of bones) {
      const name = names.get(bone);
      const turned = name && turns.get(name);
      if (!turned) continue;
      const [theirs, ours] = [rest.frames.get(name), target.frames.get(name)];
      const world = toTarget.clone().multiply(turned);
      if (theirs && ours) world.multiply(theirs).multiply(ours.clone().invert());
      world.multiply(target.upright).multiply(target.rotations.get(name)!);
      bone.quaternion.copy(rotationIn(obj.root, bone.parent!).invert().multiply(world)).normalize();
      bone.updateMatrixWorld(true);
    }

    // Whatever is lowest now stands on the floor
    if (home) {
      hips.position.y += floor - lowest(joints, hips.parent!);
      hips.updateMatrixWorld(true);
    }
    if (obj.mannequin) obj.mannequin = { ...obj.mannequin, hands: createDefaultMannequinState().hands };
    if (obj.body) Object.assign(obj.body.mesh, { boundingBox: null, boundingSphere: null });
    obj.root.updateMatrixWorld(true);
    return true;
  }
}

const NOT_A_POSE = 'This file is damaged or is not a pose.';

const AXES: Record<string, THREE.Vector3> = { x: X, y: Y, z: new THREE.Vector3(0, 0, 1) };

/** Reads the skeleton and the frames of a BVH file. Only the first skeleton, if there are several. */
export function parseBvh(text: string): PoseSource {
  const start = text.search(/\bHIERARCHY\b/i);
  const motion = text.search(/^\s*MOTION\b/im);
  if (start < 0 || motion < 0) throw new Error(NOT_A_POSE);
  const words = text.slice(start, motion).split(/\r?\n/).flatMap((line) => {
    // Names can have spaces in them
    const named = /^\s*(ROOT|JOINT|End)\s+(.+?)\s*(\{)?\s*$/i.exec(line);
    return named ? [named[1].toUpperCase(), named[2], ...(named[3] ? ['{'] : [])] : line.trim().split(/\s+/).filter(Boolean);
  });

  const channels: Array<{ bone: THREE.Bone; kind: 'rotation' | 'position'; axis: string; use: boolean }> = [];
  let root: THREE.Bone | null = null;
  let isFirst = true;
  const stack: THREE.Bone[] = [];
  const number = (value: string | undefined) => {
    const n = Number(value);
    if (value === undefined || !Number.isFinite(n)) throw new Error(NOT_A_POSE);
    return n;
  };
  for (let i = 0; i < words.length; i++) {
    const word = words[i].toUpperCase();
    if (word === 'ROOT' || word === 'JOINT' || word === 'END') {
      const bone = new THREE.Bone();
      bone.name = word === 'END' ? `${stack[stack.length - 1]?.name ?? ''} end` : words[++i];
      if (word === 'END') i++;
      if (word === 'ROOT') {
        isFirst = !root;
        root ??= bone;
      } else {
        const parent = stack[stack.length - 1];
        if (!parent) throw new Error(NOT_A_POSE);
        parent.add(bone);
      }
      if (words[++i] !== '{' || stack.length > 500) throw new Error(NOT_A_POSE);
      stack.push(bone);
    } else if (word === '}') {
      stack.pop();
    } else if (word === 'OFFSET') {
      stack[stack.length - 1]?.position.set(number(words[++i]), number(words[++i]), number(words[++i]));
    } else if (word === 'CHANNELS') {
      const count = number(words[++i]);
      for (let c = 0; c < count; c++) {
        const match = /^([xyz])(rotation|position)$/i.exec(words[++i] ?? '');
        const bone = stack[stack.length - 1];
        if (!match || !bone) throw new Error(NOT_A_POSE);
        channels.push({ bone, axis: match[1].toLowerCase(), kind: match[2].toLowerCase() as 'rotation', use: isFirst });
      }
    }
  }
  if (!root || channels.length === 0) throw new Error(NOT_A_POSE);

  const body = text.slice(motion);
  const time = /Frame\s+Time\s*:?\s*\S+/i.exec(body);
  const values = time ? body.slice(time.index + time[0].length).trim().split(/\s+/) : [];
  const frameCount = Math.floor(values.length / channels.length);
  if (frameCount < 1) throw new Error(NOT_A_POSE);

  return {
    root,
    frameCount,
    isRecording: true,
    setFrame(frame) {
      const touched = new Set<THREE.Bone>();
      channels.forEach(({ bone, kind, axis, use }, i) => {
        if (!use || kind !== 'rotation') return;
        if (!touched.has(bone)) bone.quaternion.identity();
        touched.add(bone);
        const angle = number(values[frame * channels.length + i]);
        bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(AXES[axis], THREE.MathUtils.degToRad(angle)));
      });
    },
  };
}

/** The T-pose that JustSketchMe counts from: [joint, parent, x, y, z] of the left side and the middle */
const T_POSE: Array<[string, string | null, number, number, number]> = [
  ['Hips', null, 0, 100, 0],
  ['Spine', 'Hips', 0, 10, 0],
  ['Spine1', 'Spine', 0, 12, 0],
  ['Spine2', 'Spine1', 0, 13, 0],
  ['Neck', 'Spine2', 0, 15, 0],
  ['Head', 'Neck', 0, 10, 0],
  ['LeftShoulder', 'Spine2', 6, 9, 0],
  ['LeftArm', 'LeftShoulder', 12, 0, 0],
  ['LeftForeArm', 'LeftArm', 27, 0, 0],
  ['LeftHand', 'LeftForeArm', 27, 0, 0],
  ...(['Index', 'Middle', 'Ring', 'Pinky'] as const).flatMap((finger, i): Array<[string, string, number, number, number]> => [
    [`LeftHand${finger}1`, 'LeftHand', 12, 0, 3 - i * 2],
    [`LeftHand${finger}2`, `LeftHand${finger}1`, 4, 0, 0],
    [`LeftHand${finger}3`, `LeftHand${finger}2`, 3, 0, 0],
  ]),
  ['LeftHandThumb1', 'LeftHand', 3, -1, 3],
  ['LeftHandThumb2', 'LeftHandThumb1', 3, 0, 3],
  ['LeftHandThumb3', 'LeftHandThumb2', 3, 0, 2],
  ['LeftUpLeg', 'Hips', 9, -5, 0],
  ['LeftLeg', 'LeftUpLeg', 0, -42, 0],
  ['LeftFoot', 'LeftLeg', 0, -42, 0],
  ['LeftToeBase', 'LeftFoot', 0, -8, 13],
];

/** Reads a JustSketchMe pose: how far every joint is turned from the T-pose. */
export function parseJsmp(text: string): PoseSource {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(NOT_A_POSE);
  }
  const record = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : null);
  const top = record(data);
  if (Array.isArray(top?.characters)) {
    throw new Error('This is a whole JustSketchMe scene. Export the pose of one character instead, as a .jsmp file.');
  }
  const pose = record(top?.pose) ?? top;
  const turns = new Map(Object.entries(pose ?? {}).map(([name, turn]) => [name.replace(/^mixamorig\d*[:_]?/i, ''), record(turn)]));

  const bones = new Map<string, THREE.Bone>();
  let count = 0;
  const add = (name: string, parent: string | null, x: number, y: number, z: number) => {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.set(x, y, z);
    if (parent) bones.get(parent)!.add(bone);
    bones.set(name, bone);
    if (turns.get(name)) count++;
  };
  for (const [name, parent, x, y, z] of T_POSE) {
    add(name, parent, x, y, z);
    if (name.startsWith('Left')) add(name.replace('Left', 'Right'), parent!.replace('Left', 'Right'), -x, y, z);
  }
  if (count < 5) throw new Error(NOT_A_POSE);

  return {
    root: bones.get('Hips')!,
    frameCount: 1,
    isRecording: false,
    setFrame() {
      for (const [name, bone] of bones) {
        const turn = turns.get(name);
        const part = (key: string) => (Number.isFinite(Number(turn?.[key])) ? Number(turn?.[key]) : 0);
        bone.rotation.set(part('x'), part('y'), part('z'), 'XYZ');
      }
    },
  };
}

export function parsePoseFile(name: string, text: string): PoseImport {
  const pose = new PoseImport(/\.jsmp$/i.test(name) ? parseJsmp(text) : parseBvh(text));
  if (!pose.isHuman) throw new Error('No human skeleton was found in this file.');
  return pose;
}
