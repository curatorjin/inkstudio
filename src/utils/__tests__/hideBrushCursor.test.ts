import { beforeEach, describe, expect, it } from 'vitest';
import {
  getEffectiveBrushSettings,
  resetBrushSettingsCache,
  resetBrushSettingsToDefault,
  saveBrushSettingsImmediately,
} from '../brushPresetManager';
import { buildExportableBrush } from '../inkbBrushFormat';
import { activateSubToolPreset } from '../subToolNavigation';
import { toolStoreActions, useToolStore } from '../../stores';

describe('hidden cursor of a brush', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    };
    resetBrushSettingsCache();
    toolStoreActions.selectTool('brush');
  });

  it('belongs to one brush and does not follow to other brushes or the eraser', () => {
    activateSubToolPreset('g-pen', []);
    toolStoreActions.updateBrushSettings({ hideCursor: true });
    expect(useToolStore.getState().brushSettings.hideCursor).toBe(true);

    toolStoreActions.selectTool('eraser');
    expect(useToolStore.getState().brushSettings.hideCursor).toBeFalsy();
    toolStoreActions.selectTool('brush');
    expect(useToolStore.getState().brushSettings.hideCursor).toBe(true);

    activateSubToolPreset('calligraphy', []);
    expect(useToolStore.getState().brushSettings.preset).toBe('calligraphy');
    expect(useToolStore.getState().brushSettings.hideCursor).toBeFalsy();
  });

  it('is saved, can be turned off again, and is reset with the brush', () => {
    saveBrushSettingsImmediately('g-pen', { hideCursor: true });
    expect(getEffectiveBrushSettings('g-pen').hideCursor).toBe(true);
    saveBrushSettingsImmediately('g-pen', { hideCursor: false });
    expect(getEffectiveBrushSettings('g-pen').hideCursor).toBe(false);
    saveBrushSettingsImmediately('g-pen', { hideCursor: true });
    expect(resetBrushSettingsToDefault('g-pen')?.hideCursor).toBeFalsy();
    expect(getEffectiveBrushSettings('g-pen').hideCursor).toBeFalsy();
  });

  it('is not exported with the brush', () => {
    const live = { ...useToolStore.getState().brushSettings, hideCursor: true };
    expect('hideCursor' in buildExportableBrush('g-pen', [], live)).toBe(false);
  });
});
