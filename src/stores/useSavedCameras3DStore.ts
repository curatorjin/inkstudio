import { createStore } from './createStore';
import { safeLocalStorageGetItem, safeLocalStorageSetItem } from '../utils/safeStorage';
import { parseCameraView, type Camera3DView } from '../utils/camera3D';

const STORAGE_KEY = 'ink_studio_3d_cameras_v1';

export interface SavedCamera3D {
  id: string;
  name: string;
  view: Camera3DView;
}

function load(): SavedCamera3D[] {
  try {
    const raw: unknown = JSON.parse(safeLocalStorageGetItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry) => {
      const view = parseCameraView(entry?.view);
      return view && typeof entry.id === 'string' && typeof entry.name === 'string'
        ? [{ id: entry.id, name: entry.name, view }]
        : [];
    });
  } catch {
    return [];
  }
}

/** Cameras the user saved, shared by all documents */
export const useSavedCameras3DStore = createStore<{ cameras: SavedCamera3D[] }>(() => ({ cameras: load() }));

function update(cameras: SavedCamera3D[]): void {
  useSavedCameras3DStore.setState({ cameras });
  safeLocalStorageSetItem(STORAGE_KEY, JSON.stringify(cameras));
}

export const savedCameras3DActions = {
  add(name: string, view: Camera3DView): void {
    update([...useSavedCameras3DStore.getState().cameras, { id: crypto.randomUUID(), name, view }]);
  },
  remove(id: string): void {
    update(useSavedCameras3DStore.getState().cameras.filter((c) => c.id !== id));
  },
};
