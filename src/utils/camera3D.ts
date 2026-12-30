import * as THREE from 'three';
import type { Camera3DPreset } from './tool3DRules';

/** Everything the camera controls show. The camera looks at `target` from `distance`. */
export interface Camera3DView {
  target: [number, number, number];
  /** Degrees around the target: 0 is the front, 90 the right side of the picture */
  azimuth: number;
  /** Degrees above the target, negative looks up from below */
  elevation: number;
  /** Degrees the picture is tilted clockwise */
  roll: number;
  /** Vertical field of view in degrees. In parallel view, the lens to go back to. */
  fov: number;
  parallel: boolean;
  /** Half the height of what fits in the picture at the target. Unlike the distance, the same for every lens. */
  size: number;
}

export const MIN_FOV = 10;
export const MAX_FOV = 110;
export const DEFAULT_FOV = 45;
/** Parallel view is a lens so long that its perspective can't be seen, so everything else works as usual */
const PARALLEL_FOV = 0.5;
const MIN_SIZE = 0.18;
const MAX_SIZE = 19;
const MAX_ELEVATION = 89;
/** How far in front of the target models are still drawn */
const DEPTH_RANGE = 60;

export const DEFAULT_CAMERA_VIEW: Camera3DView = {
  target: [0, 0.85, 0],
  azimuth: 0,
  elevation: 7.5,
  roll: 0,
  fov: DEFAULT_FOV,
  parallel: false,
  size: 1.588,
};

export const CAMERA_3D_ANGLES: Record<Camera3DPreset, { azimuth: number; elevation: number }> = {
  front: { azimuth: 0, elevation: 0 },
  threeQuarterLeft: { azimuth: -45, elevation: 10 },
  threeQuarterRight: { azimuth: 45, elevation: 10 },
  highAngle: { azimuth: 30, elevation: 40 },
  top: { azimuth: 0, elevation: MAX_ELEVATION },
  back: { azimuth: 180, elevation: 0 },
  left: { azimuth: -90, elevation: 0 },
  right: { azimuth: 90, elevation: 0 },
  lowAngle: { azimuth: 30, elevation: -30 },
  bottom: { azimuth: 0, elevation: -MAX_ELEVATION },
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const tanHalf = (fov: number) => Math.tan(THREE.MathUtils.degToRad(fov) / 2);

/** Brings an angle into -180..180 */
export function wrapDegrees(deg: number): number {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && deg > 0 ? 180 : wrapped;
}

export function normalizeCameraView(view: Camera3DView): Camera3DView {
  return {
    ...view,
    azimuth: wrapDegrees(view.azimuth),
    elevation: clamp(view.elevation, -MAX_ELEVATION, MAX_ELEVATION),
    roll: wrapDegrees(view.roll),
    fov: clamp(view.fov, MIN_FOV, MAX_FOV),
    size: clamp(view.size, MIN_SIZE, MAX_SIZE),
  };
}

/** Points a camera the way `view` says. */
export function applyCameraView(camera: THREE.PerspectiveCamera, view: Camera3DView): void {
  const fov = view.parallel ? PARALLEL_FOV : view.fov;
  const distance = view.size / tanHalf(fov);
  const azimuth = THREE.MathUtils.degToRad(view.azimuth);
  const elevation = THREE.MathUtils.degToRad(view.elevation);
  const target = new THREE.Vector3(...view.target);
  camera.position
    .set(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation))
    .multiplyScalar(distance)
    .add(target);
  camera.fov = fov;
  // Parallel view stands far back, and depth would be too coarse if it were measured from there
  camera.near = Math.max(0.05, distance - DEPTH_RANGE);
  camera.far = Math.max(500, distance + DEPTH_RANGE);
  camera.lookAt(target);
  camera.rotateZ(THREE.MathUtils.degToRad(view.roll));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

/** Turns the camera around its target by a drag, in degrees. The drag follows the tilted picture. */
export function orbitView(view: Camera3DView, dx: number, dy: number): Camera3DView {
  const roll = THREE.MathUtils.degToRad(view.roll);
  const x = dx * Math.cos(roll) + dy * Math.sin(roll);
  const y = -dx * Math.sin(roll) + dy * Math.cos(roll);
  return normalizeCameraView({ ...view, azimuth: view.azimuth - x, elevation: view.elevation + y });
}

/** Moves the camera and its target together, in the plane of the picture. */
export function panView(view: Camera3DView, camera: THREE.PerspectiveCamera, right: number, up: number): Camera3DView {
  const offset = new THREE.Vector3(right, up, 0).applyQuaternion(camera.quaternion);
  const [x, y, z] = view.target;
  return { ...view, target: [x + offset.x, y + offset.y, z + offset.z] };
}

/** Same angle and lens, moved so that the whole box is in the picture. */
export function frameBox(view: Camera3DView, box: THREE.Box3, aspect: number): Camera3DView {
  if (box.isEmpty()) return view;
  const center = box.getCenter(new THREE.Vector3());
  const probe = new THREE.PerspectiveCamera();
  applyCameraView(probe, { ...view, target: [center.x, center.y, center.z] });
  const toCamera = probe.quaternion.clone().invert();
  const tan = tanHalf(view.parallel ? PARALLEL_FOV : view.fov);

  // The distance at which the corner that sticks out most just fits
  let distance = 0;
  for (let i = 0; i < 8; i++) {
    const corner = new THREE.Vector3(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z
    )
      .sub(center)
      .applyQuaternion(toCamera);
    const half = Math.max(Math.abs(corner.y), Math.abs(corner.x) / Math.max(0.05, aspect));
    distance = Math.max(distance, corner.z + half / tan);
  }
  return normalizeCameraView({
    ...view,
    target: [center.x, center.y, center.z],
    size: distance * tan * 1.15,
  });
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A view read from storage, or null if it is damaged. */
export function parseCameraView(raw: unknown): Camera3DView | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Partial<Camera3DView>;
  if (!Array.isArray(v.target) || v.target.length !== 3 || !v.target.every(isNumber)) return null;
  const { azimuth, elevation, roll, fov, size } = v;
  if (!isNumber(azimuth) || !isNumber(elevation) || !isNumber(roll) || !isNumber(fov) || !isNumber(size)) return null;
  return normalizeCameraView({
    target: [v.target[0], v.target[1], v.target[2]],
    azimuth,
    elevation,
    roll,
    fov,
    size,
    parallel: v.parallel === true,
  });
}
