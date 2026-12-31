import { scene3DBridge, uiStoreActions, useDocumentStore } from '../stores';
import { t, td } from '../i18n';
import { markLibraryFile } from '../services/model3DLibrary';
import { modelAssetUrl } from './materials3D';
import { whenStageReady } from './stage3D';

const MAX_POSE_BYTES = 200 * 1024 * 1024;

/** Gives the pose of a `.bvh` or `.jsmp` file to the figure on the 3D stage, or brings a figure in for it. */
export async function importPoseFile(file: File): Promise<void> {
  if (useDocumentStore.getState().documents.length === 0) {
    uiStoreActions.showToast(t('Open or create a canvas document to use the 3D reference stage.'));
    return;
  }
  const name = file.name.replace(/\.[^/.]+$/, '');
  try {
    if (file.size > MAX_POSE_BYTES) throw new Error('This file is too large.');
    const { parsePoseFile } = await import('./poseImport');
    const source = parsePoseFile(file.name, await file.text());
    let frame = 0;
    if (source.frameCount > 1) {
      const chosen = await uiStoreActions.promptNumber({
        title: t('Import Pose'),
        message: t('"{name}" is a recorded movement of {count} frames. Which one should the figure take?', {
          name,
          count: source.frameCount,
        }),
        confirmLabel: t('Import'),
        numberInput: { label: 'Frame', min: 1, max: source.frameCount, value: Math.ceil(source.frameCount / 2) },
      });
      if (chosen === null) return;
      frame = Math.round(chosen) - 1;
    }
    if (!scene3DBridge.applyPoseImport?.(source, frame)) {
      const res = await fetch(modelAssetUrl('mannequin.glb'));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const figure = markLibraryFile(new File([await res.blob()], 'mannequin.glb'));
      await new Promise<void>((resolve) =>
        whenStageReady(() => {
          // The stage may have been closed with a figure on it
          if (!scene3DBridge.applyPoseImport?.(source, frame)) {
            scene3DBridge.loadFile?.(figure, { displayName: td('Female Body'), shape: { gender: 0 }, pose: { source, frame } });
          }
          resolve();
        })
      );
    }
    uiStoreActions.showToast(t('Imported pose "{name}"', { name }));
  } catch (err) {
    console.warn('[3D] Pose import failed:', err);
    void uiStoreActions.alertDialogInTurn({
      title: t('Could Not Open File'),
      message: t('Could not open "{name}".', { name: file.name }),
      detail: err instanceof Error ? td(err.message) : t('Unsupported or corrupted file.'),
    });
  }
}
