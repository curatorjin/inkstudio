import { createHandDetector } from '../services/handDetector';

/** Sends the hands of every frame back. The first message says whether it works here at all. */
const detector = createHandDetector();
detector.then(
  () => self.postMessage({ ready: true }),
  (err) => self.postMessage({ ready: false, error: String(err) })
);

self.onmessage = async ({ data: { frame, count } }: MessageEvent<{ frame: ImageBitmap; count: 1 | 2 }>) => {
  try {
    const hands = await (await detector).detect(frame, frame.width, frame.height, count);
    self.postMessage({ hands });
  } catch (err) {
    self.postMessage({ error: String(err) });
  } finally {
    frame.close();
  }
};
