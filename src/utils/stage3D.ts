import {
  isPaintingOnModels,
  scene3DBridge,
  store3DActions,
  toolStoreActions,
  uiStoreActions,
  useToolStore,
} from '../stores';

/** Opens the 3D stage if needed and runs `place` as soon as it can take models. */
export function whenStageReady(place: () => void): void {
  toolStoreActions.selectTool('3d');
  if (scene3DBridge.loadFile) {
    place();
    return;
  }
  (scene3DBridge.onReady ??= []).push(place);
  uiStoreActions.set3DLayerOpen(true);
}

/** Switches between painting on the models and posing them. */
export function togglePaintOnModel(): void {
  const { tool } = useToolStore.getState();
  if (isPaintingOnModels(tool)) {
    store3DActions.setPainting3D(false);
    toolStoreActions.selectTool('3d');
    return;
  }
  store3DActions.setPainting3D(true);
  store3DActions.setReferenceVisible(true);
  if (!isPaintingOnModels(tool)) toolStoreActions.selectTool('brush');
}
