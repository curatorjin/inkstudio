import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { HandLandmarker } from '@mediapipe/tasks-vision';
import type { TrackedHand } from '../utils/handTracking';

/** The hand in one camera frame, and where its points are in the picture (0..1) */
export interface HandSighting extends TrackedHand {
  outline: Array<{ x: number; y: number }>;
}

export interface HandDetector {
  /** Finds up to `count` hands, never two of the same side */
  detect(frame: HTMLVideoElement | ImageBitmap, width: number, height: number, count: 1 | 2): Promise<HandSighting[]>;
  close(): void;
}

type Point = { x: number; y: number; z: number };

/** The same points with the wrist at zero and a palm of length 1 */
function normalize(points: Point[], sx = 1, sy = 1, sz = 1): Point[] {
  const [wrist, middle] = [points[0], points[9]];
  const palm = Math.hypot((middle.x - wrist.x) * sx, (middle.y - wrist.y) * sy, (middle.z - wrist.z) * sz) || 1;
  return points.map((p) => ({
    x: ((p.x - wrist.x) * sx) / palm,
    y: ((p.y - wrist.y) * sy) / palm,
    z: ((p.z - wrist.z) * sz) / palm,
  }));
}

/**
 * Finds a hand in a picture with MediaPipe. Everything it needs is part of the app, and it runs on this
 * computer. Its usage reports to Google are cut out by the build, see `vite.config.ts`.
 */
export async function createHandDetector(): Promise<HandDetector> {
  // Loaded here and not by MediaPipe, which adds a classic script and so can't do it in every worker
  await import(/* @vite-ignore */ new URL(wasmLoaderUrl, self.location.href).href);
  const landmarker = await HandLandmarker.createFromOptions(
    { wasmLoaderPath: '', wasmBinaryPath: new URL(wasmBinaryPath, self.location.href).href },
    {
      baseOptions: {
        modelAssetPath: new URL(`${import.meta.env.BASE_URL}models/hand-tracking/hand_landmarker.task`, self.location.origin).href,
        // Fast enough for a camera, and works the same with every graphics card
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numHands: 1,
    }
  );

  let lastTime = 0;
  let limit = 1;
  /** Hands of the last frame. `rightness` is a smoothed chance: one wrong frame must not mirror the pose. */
  let known: Array<{ x: number; y: number; rightness: number; isRight: boolean }> = [];

  return {
    async detect(frame, width, height, count) {
      if (count !== limit) {
        await landmarker.setOptions({ numHands: count });
        limit = count;
      }
      // Times have to grow
      lastTime = Math.max(lastTime + 1, Math.round(performance.now()));
      const { landmarks, worldLandmarks, handedness } = landmarker.detectForVideo(frame, lastTime);

      const before = [...known];
      known = [];
      const hands = landmarks.flatMap((points, i): HandSighting[] => {
        const guess = handedness[i]?.[0];
        if (!worldLandmarks[i] || !guess) return [];
        const chance = guess.categoryName === 'Right' ? guess.score : 1 - guess.score;
        // The order of the hands changes from frame to frame, their places don't
        const { x, y } = points[9];
        const near = before.findIndex((h) => Math.hypot(h.x - x, h.y - y) < 0.2);
        const last = near < 0 ? null : before.splice(near, 1)[0];
        const rightness = last ? last.rightness + (chance - last.rightness) * 0.2 : chance;
        const isRight = last && Math.abs(rightness - 0.5) < 0.15 ? last.isRight : rightness > 0.5;
        known.push({ x, y, rightness, isRight });

        // Two guesses at the same hand with different mistakes: the average is closer than either
        const space = normalize(worldLandmarks[i]);
        const picture = normalize(points, width, height, width);
        return [
          {
            points: space.map((p, j) => ({
              x: (p.x + picture[j].x) / 2,
              y: (p.y + picture[j].y) / 2,
              z: (p.z + picture[j].z) / 2,
            })),
            outline: points.map((p) => ({ x: p.x, y: p.y })),
            side: isRight ? 'right' : 'left',
          },
        ];
      });
      if (hands.length === 2 && hands[0].side === hands[1].side) {
        // One of them is mistaken: the one that looks less like this side
        const isRight = hands[0].side === 'right';
        const wrong = known[0].rightness < known[1].rightness === isRight ? 0 : 1;
        hands[wrong].side = isRight ? 'left' : 'right';
        known[wrong].isRight = !isRight;
      }
      return hands;
    },
    close: () => landmarker.close(),
  };
}
