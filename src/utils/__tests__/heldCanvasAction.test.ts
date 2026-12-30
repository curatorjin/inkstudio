import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_MODIFIER_KEY_SETTINGS } from '../../types/settings';
import { getHeldCanvasAction, holdCanvasAction, releaseCanvasAction } from '../heldCanvasAction';
import { clampIconScale } from '../iconScale';
import { resolveHeldKeyModifierAction, resolvePointerModifierAction } from '../shortcutManager';

const pointer = (button: number) => ({
  button,
  pointerType: 'mouse',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  isSpaceDown: false,
});
const noKeys = { ctrl: false, shift: false, alt: false, space: false };

describe('canvas drag on any key', () => {
  afterEach(() => releaseCanvasAction());

  it('turns a drag with the main button into the held action, for every tool', () => {
    expect(resolvePointerModifierAction(pointer(0))).toBeNull();
    holdCanvasAction('KeyR', 'rotate');
    expect(resolvePointerModifierAction(pointer(0))).toEqual({ slot: 'heldKey', action: 'rotate' });
    expect(
      resolvePointerModifierAction(pointer(0), DEFAULT_MODIFIER_KEY_SETTINGS, 'select-lasso')?.action
    ).toBe('rotate');
    expect(resolveHeldKeyModifierAction(noKeys)).toBe('rotate');
    releaseCanvasAction('KeyR');
    expect(resolvePointerModifierAction(pointer(0))).toBeNull();
    expect(resolveHeldKeyModifierAction(noKeys)).toBe('none');
  });

  it('leaves the other mouse buttons alone', () => {
    holdCanvasAction('KeyR', 'rotate');
    expect(resolvePointerModifierAction(pointer(1))?.action).toBe('pan');
  });

  it('follows the key pressed last and ignores the release of the earlier one', () => {
    holdCanvasAction('KeyR', 'rotate');
    holdCanvasAction('KeyZ', 'zoom-drag');
    releaseCanvasAction('KeyR');
    expect(getHeldCanvasAction()).toBe('zoom-drag');
    releaseCanvasAction('KeyZ');
    expect(getHeldCanvasAction()).toBe('none');
  });
});

describe('icon size', () => {
  it('falls back to 100% and stays within its limits', () => {
    expect([undefined, NaN, 40, 125, 900].map(clampIconScale)).toEqual([100, 100, 100, 125, 150]);
  });
});
