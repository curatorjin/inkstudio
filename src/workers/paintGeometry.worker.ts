import { geometryJobs, type GeometryJob } from '../utils/paint3D/geometryJobs';

self.onmessage = ({ data }: MessageEvent<{ id: number; job: GeometryJob; input: never }>) => {
  try {
    self.postMessage({ id: data.id, result: geometryJobs[data.job](data.input) });
  } catch (err) {
    self.postMessage({ id: data.id, error: err instanceof Error ? err.message : String(err) });
  }
};
