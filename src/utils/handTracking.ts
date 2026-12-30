import * as THREE from 'three';
import { FINGER_NAMES, type HandCurls, type HandSide, type MannequinBody } from './mannequinBody';

/** A hand the camera sees */
export interface TrackedHand {
  /** 21 points in meters as MediaPipe orders them: x to the right of the picture, y down, z away from the camera */
  points: ReadonlyArray<{ x: number; y: number; z: number }>;
  side: HandSide;
}

export interface HandPose {
  /** Rotation of every finger joint, by bone name */
  joints: Map<string, THREE.Quaternion>;
  /** What the finger sliders show for this pose */
  curls: HandCurls;
}

const { degToRad, clamp } = THREE.MathUtils;
const WRIST = 0;
/** First of the four points of a finger, in FINGER_NAMES order */
const FIRST_POINT = [1, 5, 9, 13, 17];

/** How far joints bend toward the palm and sideways, degrees: [back, in, sideways] */
type Limits = [number, number, number];
const FINGER_LIMITS: Limits[] = [
  [-25, 95, 22],
  [-8, 112, 0],
  [-10, 85, 0],
];
const THUMB_LIMITS: Limits[] = [
  [-75, 75, 75], // see `turnThumbBase`
  [-20, 65, 12],
  [-25, 85, 0],
];
const THUMB_BASE_MAX = degToRad(75);
/** How far a finger rolls around its first bone, degrees, and how much it resists that */
const FINGER_ROLL = { max: 36, stiffness: 0.06, limits: FINGER_LIMITS };
const THUMB_ROLL = { max: 40, stiffness: 0.03, limits: THUMB_LIMITS };
/** Bend of all joints of a finger at the end of its slider, see `applyHandCurls` */
const FULL_CURL = degToRad(78 + 92 + 42);
const FULL_THUMB_CURL = degToRad(34 + 48);

const boneOf = (body: MannequinBody, name: string) => body.bones[body.extras.joints.indexOf(name)];

const tipCache = new WeakMap<MannequinBody, Map<string, THREE.Vector3>>();

/** Where the last bone of a finger points at rest. There is no joint at the tip, so it is taken from the skin. */
export function tipDirection(body: MannequinBody, name: string): THREE.Vector3 {
  let tips = tipCache.get(body);
  if (!tips) tipCache.set(body, (tips = new Map()));
  const known = tips.get(name);
  if (known) return known;

  const { mesh, extras, restPositions } = body;
  const joint = new THREE.Vector3(...extras.restJoints[extras.joints.indexOf(name)]);
  const bone = mesh.skeleton.bones.indexOf(boneOf(body, name));
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const skin: THREE.Vector3[] = [];
  for (let v = 0; v < skinIndex.count; v++) {
    for (let k = 0; k < 4; k++) {
      if (skinIndex.getComponent(v, k) === bone && skinWeight.getComponent(v, k) > 0.5) {
        skin.push(new THREE.Vector3().fromArray(restPositions, v * 3).sub(joint));
      }
    }
  }
  const reach = Math.max(...skin.map((p) => p.length()));
  const tip = new THREE.Vector3();
  for (const p of skin) if (p.length() > reach * 0.85) tip.add(p);
  tip.normalize();
  tips.set(name, tip);
  return tip;
}

/** How much the direction from the wrist counts against the line of knuckles, which is short and shaky */
const WRIST_SHARE = 0.75;

/** Axes of a palm in columns: across toward the index finger, along the fingers, and out of it */
function palmAxes(wrist: THREE.Vector3, index: THREE.Vector3, middle: THREE.Vector3, pinky: THREE.Vector3): THREE.Matrix4 {
  const across = index.clone().sub(pinky).normalize();
  const along = middle.clone().sub(wrist);
  along.addScaledVector(across, -along.dot(across)).normalize();
  return new THREE.Matrix4().makeBasis(across, along, new THREE.Vector3().crossVectors(across, along));
}

/** Turns directions of the seen palm into directions of the model's palm */
function matchPalms(seen: THREE.Vector3[], own: THREE.Vector3[]): THREE.Matrix4 {
  const [from, to] = [seen, own].map((p) => {
    const axes = palmAxes(p[0], p[1], p[2], p[3]);
    const reach = p[1].clone().add(p[2]).add(p[3]).divideScalar(3).sub(p[0]).applyMatrix4(axes.clone().transpose());
    return { axes, lean: Math.atan2(reach.x, reach.y) };
  });
  const lean = new THREE.Matrix4().makeRotationZ((from.lean - to.lean) * WRIST_SHARE);
  return to.axes.clone().multiply(lean).multiply(from.axes.transpose());
}

/** Turns a joint so that its bone, pointing along `rest`, points along `goal` as far as the joint allows. */
function bendJoint(
  rest: THREE.Vector3,
  hinge: THREE.Vector3,
  goal: THREE.Vector3,
  [back, inward, sideways]: Limits
): { turn: THREE.Quaternion; bend: number } {
  const axis = hinge.clone().addScaledVector(rest, -hinge.dot(rest)).normalize();
  const toPalm = new THREE.Vector3().crossVectors(axis, rest);
  let bend = Math.atan2(goal.dot(toPalm), goal.dot(rest));
  // Bent past the half turn, not stretched backwards
  if (bend < -Math.PI / 2) bend += 2 * Math.PI;
  bend = clamp(bend, degToRad(back), degToRad(inward));
  const side = clamp(Math.asin(clamp(goal.dot(axis), -1, 1)), -degToRad(sideways), degToRad(sideways));
  const turn = new THREE.Quaternion()
    .setFromAxisAngle(axis, bend)
    .multiply(new THREE.Quaternion().setFromAxisAngle(toPalm, -side));
  return { turn, bend };
}

/**
 * Poses the fingers of one hand like the hand in the picture. Only directions are used, so the
 * proportions of the two hands don't matter. The wrist stays as it is. A left hand poses a right one
 * mirrored, and the other way around.
 */
export function solveHandPose(body: MannequinBody, side: HandSide, hand: TrackedHand): HandPose | null {
  if (!body.hands.includes(side) || hand.points.length < 21) return null;
  const flip = hand.side === side ? 1 : -1;
  const seen = hand.points.map((p) => new THREE.Vector3(p.x * flip, -p.y, -p.z));
  if (seen.some((p) => !Number.isFinite(p.x + p.y + p.z))) return null;

  const s = side === 'left' ? 'l' : 'r';
  const wrist = boneOf(body, `hand_${s}`);
  const knuckle = (finger: string) => {
    const at = new THREE.Vector3();
    for (let b: THREE.Object3D | null = boneOf(body, `${finger}_01_${s}`); b && b !== wrist; b = b.parent) at.add(b.position);
    return at;
  };
  const knuckles = [new THREE.Vector3(), knuckle('index'), knuckle('middle'), knuckle('pinky')];
  const own = palmAxes(knuckles[0], knuckles[1], knuckles[2], knuckles[3]);
  const toOwn = matchPalms([seen[WRIST], seen[5], seen[9], seen[17]], knuckles);

  const across = new THREE.Vector3().setFromMatrixColumn(own, 0);
  const along = new THREE.Vector3().setFromMatrixColumn(own, 1);
  const palm = new THREE.Vector3().setFromMatrixColumn(own, 2);
  // Palms face the thighs at rest
  if (palm.x * (side === 'left' ? -1 : 1) < 0) palm.negate();

  const joints = new Map<string, THREE.Quaternion>();
  const curls = FINGER_NAMES.map((finger, f) => {
    const names = [1, 2, 3].map((j) => `${finger}_0${j}_${s}`);
    const rest = [
      boneOf(body, names[1]).position.clone().normalize(),
      boneOf(body, names[2]).position.clone().normalize(),
      tipDirection(body, names[2]),
    ];
    const first = FIRST_POINT[f];
    const goal = [0, 1, 2].map((j) =>
      seen[first + j + 1].clone().sub(seen[first + j]).transformDirection(toOwn)
    );
    const isThumb = finger === 'thumb';
    // The thumb folds over the palm toward the pinky, the others roll straight in
    const inward = isThumb ? palm.clone().multiplyScalar(0.3).sub(across).addScaledVector(along, 0.45) : palm;
    const hinge = new THREE.Vector3().crossVectors(rest[0], inward).normalize();

    const total = new THREE.Quaternion();
    const { limits } = isThumb ? THUMB_ROLL : FINGER_ROLL;
    let curl = 0;
    names.forEach((name, j) => {
      const local = goal[j].clone().applyQuaternion(total.clone().invert());
      const joint = bendJoint(rest[j], hinge, local, limits[j]);
      let turn = joint.turn;
      if (j === 0) turn = rollBase(isThumb ? turnThumbBase(rest[0], goal[0]) : turn, rest, hinge, goal, isThumb ? THUMB_ROLL : FINGER_ROLL);
      if (j > 0 || !isThumb) curl += joint.bend;
      joints.set(name, turn);
      total.multiply(turn);
    });
    return clamp(curl / (isThumb ? FULL_THUMB_CURL : FULL_CURL), 0, 1);
  }) as HandCurls;
  return { joints, curls };
}

/** The base of the thumb turns every way */
function turnThumbBase(rest: THREE.Vector3, goal: THREE.Vector3): THREE.Quaternion {
  const turn = new THREE.Quaternion().setFromUnitVectors(rest, goal);
  const angle = turn.angleTo(new THREE.Quaternion());
  if (angle > THUMB_BASE_MAX) turn.slerpQuaternions(new THREE.Quaternion(), turn.clone(), THUMB_BASE_MAX / angle);
  return turn;
}

/**
 * The direction of the first bone doesn't tell how far the finger rolled around it, as fingers do in a
 * fist. So that is the roll with which the next two joints, simple hinges, come closest to the picture.
 */
function rollBase(
  base: THREE.Quaternion,
  rest: THREE.Vector3[],
  hinge: THREE.Vector3,
  goal: THREE.Vector3[],
  { max, stiffness, limits }: { max: number; stiffness: number; limits: Limits[] }
): THREE.Quaternion {
  const dir = rest[0].clone().applyQuaternion(base);
  let best = base;
  let bestCost = Infinity;
  for (let deg = -max; deg <= max; deg += 4) {
    const roll = degToRad(deg);
    const turn = new THREE.Quaternion().setFromAxisAngle(dir, roll).multiply(base);
    const total = turn.clone();
    // A straight finger doesn't show its roll and keeps the natural one
    let cost = stiffness * roll * roll;
    for (const j of [1, 2]) {
      const local = goal[j].clone().applyQuaternion(total.clone().invert());
      const [back, inward] = limits[j];
      total.multiply(bendJoint(rest[j], hinge, local, [back, inward, 0]).turn);
      cost += rest[j].clone().applyQuaternion(total).distanceToSquared(goal[j]);
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = turn;
    }
  }
  return best;
}

/**
 * Which seen hand poses which hand of the model. A single one poses all of them. Once two were seen
 * (`apart`), each poses only its own side, so that one leaving the picture doesn't disturb the other.
 */
export function matchHands<T extends TrackedHand>(seen: T[], sides: HandSide[], apart: boolean): Array<[HandSide, T]> {
  if (!seen.length) return [];
  if (sides.length === 1 || !apart) return sides.map((side) => [side, seen[0]]);
  return sides.flatMap((side): Array<[HandSide, T]> => {
    const own = seen.find((hand) => hand.side === side);
    return own ? [[side, own]] : [];
  });
}

/** Holds a still hand still, and follows a moving one without a visible delay. */
export class HandPoseSmoother {
  private pose: HandPose | null = null;

  reset(): void {
    this.pose = null;
  }

  next(target: HandPose, elapsedMs: number): HandPose {
    const last = this.pose;
    if (!last) return (this.pose = target);
    const frames = clamp(elapsedMs / 33, 0.25, 8);
    const share = (change: number) => 1 - Math.pow(1 - THREE.MathUtils.lerp(0.18, 0.8, clamp(change, 0, 1)), frames);
    const joints = new Map<string, THREE.Quaternion>();
    for (const [name, q] of target.joints) {
      const from = last.joints.get(name) ?? q;
      joints.set(name, from.clone().slerp(q, share(from.angleTo(q) / degToRad(18))));
    }
    const curls = target.curls.map((c, i) =>
      THREE.MathUtils.lerp(last.curls[i], c, share(Math.abs(c - last.curls[i]) * 6))
    ) as HandCurls;
    return (this.pose = { joints, curls });
  }
}

export function applyHandPose(body: MannequinBody, pose: HandPose): void {
  for (const [name, q] of pose.joints) boneOf(body, name)?.quaternion.copy(q);
  // Bounds of the old pose would make clicks and drops miss the new one
  Object.assign(body.mesh, { boundingBox: null, boundingSphere: null });
  body.bones[0].updateMatrixWorld(true);
}
