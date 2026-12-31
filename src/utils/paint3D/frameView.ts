import * as THREE from 'three';

/** The part of the picture a stroke is drawn in: what of the canvas is on screen, seen by the stage camera. */
export interface FrameView {
  /** Position and size in canvas pixels */
  left: number;
  top: number;
  width: number;
  height: number;
  camera: THREE.PerspectiveCamera;
  /** World to clip space of this part of the picture */
  matrix: THREE.Matrix4;
}

export function createFrameView(
  stage: THREE.PerspectiveCamera,
  canvas: { width: number; height: number },
  rect: { left: number; top: number; width: number; height: number }
): FrameView {
  const camera = stage.clone();
  camera.setViewOffset(canvas.width, canvas.height, rect.left, rect.top, rect.width, rect.height);
  camera.aspect = canvas.width / canvas.height;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return {
    ...rect,
    camera,
    matrix: new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  };
}

/** What one pixel of the canvas covers at a distance from the camera, in world units */
export const worldPerPixel = ({ camera, height }: FrameView, depth: number): number => {
  // The projection of the frame is that of the picture scaled up to it
  return (2 * depth) / (camera.projectionMatrix.elements[5] * height);
};
