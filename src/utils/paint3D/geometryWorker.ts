import { geometryJobs, type GeometryJob } from './geometryJobs';

type Input<J extends GeometryJob> = Parameters<(typeof geometryJobs)[J]>[0];
type Result<J extends GeometryJob> = ReturnType<(typeof geometryJobs)[J]>;

interface Answer {
  id: number;
  result?: never;
  error?: string;
}

let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, { resolve: (result: never) => void; reject: (err: Error) => void }>();

/** Runs beside the interface where the browser can: models with over a million triangles take seconds. */
export function inBackground<J extends GeometryJob>(job: J, input: Input<J>): Promise<Result<J>> {
  if (typeof Worker === 'undefined') {
    return Promise.resolve().then(() => geometryJobs[job](input as never) as Result<J>);
  }
  if (!worker) {
    worker = new Worker(new URL('../../workers/paintGeometry.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      const call = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.result) call?.resolve(data.result);
      else call?.reject(new Error(data.error));
    };
    worker.onerror = (e) => {
      waiting.forEach((call) => call.reject(new Error(e.message || 'The geometry worker stopped.')));
      waiting.clear();
      worker?.terminate();
      worker = null;
    };
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ id, job, input });
  });
}
