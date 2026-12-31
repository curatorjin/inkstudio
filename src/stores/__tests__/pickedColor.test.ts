import { beforeEach, describe, expect, it } from 'vitest';
import { documentStoreActions, useDocumentStore } from '../useDocumentStore';
import { toolStoreActions, useToolStore } from '../useToolStore';

const GRAY = '#b3b3b3';
const RED = '#c02020';
const drawn = () => {
  const { primaryColor, secondaryColor, brushSettings } = useToolStore.getState();
  expect(brushSettings.color).toBe(primaryColor);
  return [primaryColor, secondaryColor];
};
const picked = () => {
  const { pickedPrimaryColor, pickedSecondaryColor } = useToolStore.getState();
  return [pickedPrimaryColor, pickedSecondaryColor];
};

describe('picked and drawn color', () => {
  beforeEach(() => {
    useDocumentStore.reset();
    useToolStore.reset();
  });

  it('keeps a gray on a 1-bit canvas and draws the closest color', () => {
    documentStoreActions.setColorMode('monochrome');
    toolStoreActions.setPrimaryColor(GRAY);
    expect(picked()[0]).toBe(GRAY);
    expect(drawn()[0]).toBe('#ffffff');
    toolStoreActions.setPrimaryColor('#4d4d4d');
    expect(drawn()[0]).toBe('#000000');
    expect(useToolStore.getState().recentColors.slice(0, 2)).toEqual(['#4d4d4d', GRAY]);
  });

  it('draws a color as its gray on a grayscale canvas', () => {
    documentStoreActions.setColorMode('grayscale');
    toolStoreActions.setPrimaryColor(RED);
    expect(picked()[0]).toBe(RED);
    expect(drawn()[0]).toMatch(/^#(..)\1\1$/);
  });

  it('follows the color mode when another canvas comes to the front', () => {
    toolStoreActions.setPrimaryColor(RED);
    toolStoreActions.setSecondaryColor(GRAY);
    documentStoreActions.setColorMode('monochrome');
    expect(drawn()).toEqual(['#000000', '#ffffff']);
    documentStoreActions.setColorMode('color');
    expect(drawn()).toEqual([RED, GRAY]);
    expect(picked()).toEqual([RED, GRAY]);
  });

  it('swaps the picked colors without losing them', () => {
    documentStoreActions.setColorMode('monochrome');
    toolStoreActions.setPrimaryColor(GRAY);
    toolStoreActions.setSecondaryColor(RED);
    toolStoreActions.swapColors();
    expect(picked()).toEqual([RED, GRAY]);
    expect(drawn()).toEqual(['#000000', '#ffffff']);
    toolStoreActions.swapColors();
    expect(picked()).toEqual([GRAY, RED]);
  });
});
