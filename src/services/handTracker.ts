import type { HandSighting } from './handDetector';

export type { HandSighting };

export interface HandTracker {
  /** Looks for up to `count` hands in the current picture. Call it again only once it is done. */
  detect(video: HTMLVideoElement, count: 1 | 2): Promise<HandSighting[]>;
  close(): void;
}

type Reply = { ready?: boolean; hands?: HandSighting[]; error?: string };

/** In a thread of its own, so that the interface stays smooth */
async function createWorkerTracker(): Promise<HandTracker> {
  const worker = new Worker(new URL('../workers/handTracker.worker.ts', import.meta.url), { type: 'module' });
  let settle: { resolve: (reply: Reply) => void; reject: (err: Error) => void } | null = null;
  const reply = () => new Promise<Reply>((resolve, reject) => (settle = { resolve, reject }));
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (data.error) settle?.reject(new Error(data.error));
    else settle?.resolve(data);
  };
  worker.onerror = (e) => settle?.reject(new Error(e.message || 'The hand tracking worker failed'));
  try {
    await reply();
  } catch (err) {
    worker.terminate();
    throw err;
  }
  return {
    async detect(video, count) {
      const frame = await createImageBitmap(video);
      const answer = reply();
      worker.postMessage({ frame, count }, [frame]);
      return (await answer).hands ?? [];
    },
    close: () => worker.terminate(),
  };
}

export async function createHandTracker(): Promise<HandTracker> {
  try {
    return await createWorkerTracker();
  } catch (err) {
    // Older systems can't draw in a worker, which MediaPipe needs to read the picture
    console.warn('[HandTracker] No worker, using the main thread:', err);
    const detector = await (await import('./handDetector')).createHandDetector();
    return {
      detect: (video, count) => detector.detect(video, video.videoWidth, video.videoHeight, count),
      close: () => detector.close(),
    };
  }
}
