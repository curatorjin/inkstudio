import { buildMirrorMap } from './mirrorMap';
import { unwrapMesh } from './unwrap';

/** Work on whole models that takes too long to do between two frames */
export const geometryJobs = { unwrap: unwrapMesh, mirror: buildMirrorMap };

export type GeometryJob = keyof typeof geometryJobs;
