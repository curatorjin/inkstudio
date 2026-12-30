import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyCameraView,
  CAMERA_3D_ANGLES,
  DEFAULT_CAMERA_VIEW,
  frameBox,
  orbitView,
  panView,
  parseCameraView,
  wrapDegrees,
  type Camera3DView,
} from '../camera3D';
import { calculatePerspectiveFromCamera } from '../perspectiveMath';

const look = (patch: Partial<Camera3DView> = {}, aspect = 1) => {
  const camera = new THREE.PerspectiveCamera(45, aspect);
  applyCameraView(camera, { ...DEFAULT_CAMERA_VIEW, ...patch });
  return camera;
};
const at = (camera: THREE.Camera, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).project(camera);

describe('3D camera', () => {
  it('starts where the stage camera always was', () => {
    const { x, y, z } = look().position;
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(1.35, 1);
    expect(z).toBeCloseTo(3.8, 1);
  });

  it('keeps the model the same size with any lens and in parallel view', () => {
    for (const patch of [{ fov: 10 }, { fov: 45 }, { fov: 110 }, { parallel: true }]) {
      const camera = look({ elevation: 0, ...patch });
      expect(at(camera, 0, 0.85 + DEFAULT_CAMERA_VIEW.size, 0).y).toBeCloseTo(1, 4);
    }
  });

  it('shows near and far things equally big in parallel view only', () => {
    const ratio = (camera: THREE.Camera) => at(camera, 0.5, 0.85, 1).x / at(camera, 0.5, 0.85, -1).x;
    expect(ratio(look({ elevation: 0 }))).toBeGreaterThan(1.4);
    expect(ratio(look({ elevation: 0, parallel: true }))).toBeCloseTo(1, 1);
    expect(Math.abs(at(look({ parallel: true }), 0, 1, 3).z)).toBeLessThan(1);
  });

  it('tilts the picture clockwise and orbits along it', () => {
    const up = at(look({ elevation: 0, roll: 90 }), 0, 1.85, 0);
    expect(up.x).toBeGreaterThan(0.3);
    expect(up.y).toBeCloseTo(0);

    const level = orbitView({ ...DEFAULT_CAMERA_VIEW, elevation: 0 }, 10, 0);
    expect([level.azimuth, level.elevation]).toEqual([-10, 0]);
    // Whatever the tilt, the near side of the model follows the drag
    for (const roll of [0, 35, 90, -120]) {
      const view = { ...DEFAULT_CAMERA_VIEW, elevation: 0, roll };
      const before = at(look(view), 0, 0.85, 0.5);
      const after = at(look(orbitView(view, 5, 0)), 0, 0.85, 0.5);
      expect(after.x - before.x).toBeGreaterThan(0.01);
      expect(after.y - before.y).toBeCloseTo(0, 2);
    }
  });

  it('pans in the plane of the picture', () => {
    const view = { ...DEFAULT_CAMERA_VIEW, azimuth: 90, elevation: 0 };
    const [x, y, z] = panView(view, look(view), 1, 2).target;
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(2.85);
    expect(z).toBeCloseTo(-1);
  });

  it('frames a whole model from every angle, lens, and page shape', () => {
    const box = new THREE.Box3(new THREE.Vector3(2, 0, -1), new THREE.Vector3(3, 1.8, 1));
    for (const angle of Object.values(CAMERA_3D_ANGLES)) {
      for (const patch of [{ fov: 20 }, { fov: 90, roll: 30 }, { parallel: true }]) {
        for (const aspect of [0.5, 2]) {
          const framed = frameBox({ ...DEFAULT_CAMERA_VIEW, ...angle, ...patch }, box, aspect);
          const camera = look(framed, aspect);
          let widest = 0;
          for (const x of [2, 3])
            for (const y of [0, 1.8])
              for (const z of [-1, 1]) {
                const p = at(camera, x, y, z);
                expect(Math.abs(p.z)).toBeLessThan(1);
                widest = Math.max(widest, Math.abs(p.x), Math.abs(p.y));
              }
          expect(widest).toBeLessThan(1);
          expect(widest).toBeGreaterThan(0.6);
        }
      }
    }
  });

  it('wraps angles and rejects damaged saved cameras', () => {
    expect([wrapDegrees(190), wrapDegrees(-190), wrapDegrees(180), wrapDegrees(360)]).toEqual([-170, 170, 180, 0]);
    expect(parseCameraView(JSON.parse(JSON.stringify(DEFAULT_CAMERA_VIEW)))).toEqual(DEFAULT_CAMERA_VIEW);
    expect(parseCameraView({ ...DEFAULT_CAMERA_VIEW, target: [0, null, 0] })).toBeNull();
    expect(parseCameraView({ ...DEFAULT_CAMERA_VIEW, fov: 'wide' })).toBeNull();
    expect(parseCameraView(null)).toBeNull();
  });
});

describe('perspective ruler from the 3D camera', () => {
  /** Angle between a ruler ray through a point and the edge the camera shows there */
  const error = (camera: THREE.PerspectiveCamera, vpId: string, dir: [number, number, number]) => {
    const toDoc = (p: THREE.Vector3) => ({ x: (p.x + 1) * 1000, y: (1 - p.y) * 1000 });
    const a = toDoc(at(camera, 0.3, 0.6, 0.2));
    const b = toDoc(at(camera, 0.3 + dir[0], 0.6 + dir[1], 0.2 + dir[2]));
    const vp = calculatePerspectiveFromCamera(camera, 2000, 2000).vps.find((v) => v.id === vpId)!;
    const cross = (b.x - a.x) * (vp.y - a.y) - (b.y - a.y) * (vp.x - a.x);
    return Math.abs(cross) / (Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(vp.x - a.x, vp.y - a.y));
  };

  it('follows the edges with any lens, tilt, and in parallel view', () => {
    const views: Partial<Camera3DView>[] = [
      { azimuth: 0, elevation: 0 },
      { azimuth: 35, elevation: 20 },
      { azimuth: 35, elevation: 20, roll: 25 },
      { azimuth: 35, elevation: 20, parallel: true },
      { azimuth: 0, elevation: 30, roll: 10 },
    ];
    for (const view of views) {
      expect(error(look(view), 'vp1', [0.1, 0, 0])).toBeLessThan(0.02);
      if (view.azimuth) expect(error(look(view), 'vp2', [0, 0, 0.1])).toBeLessThan(0.02);
    }
  });
});
