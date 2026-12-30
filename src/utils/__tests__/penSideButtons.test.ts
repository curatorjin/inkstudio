import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODIFIER_KEY_SETTINGS, type ModifierKeySettings } from '../../types/settings';
import { getPenActivity, notePenActivity, notePenHover, resetPenActivity } from '../penActivity';
import { resolvePointerModifierAction } from '../shortcutManager';

const click = (button: number, settings: Partial<ModifierKeySettings>, pointerType = 'mouse') =>
  resolvePointerModifierAction(
    {
      button,
      pointerType,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      isSpaceDown: false,
    },
    { ...DEFAULT_MODIFIER_KEY_SETTINGS, ...settings }
  );

describe('side buttons of the pen that the driver sends as mouse clicks', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetPenActivity();
  });

  it('follow the pen settings while the pen is nearby', () => {
    const settings = { stylusButton1: 'brush-size', stylusButton2: 'rotate' } as const;
    expect(click(2, settings)?.action).toBe('eyedropper');
    expect(click(1, settings)?.action).toBe('pan');
    notePenHover();
    expect(click(2, settings)).toEqual({ slot: 'stylusButton1', action: 'brush-size' });
    expect(click(1, settings)).toEqual({ slot: 'stylusButton2', action: 'rotate' });
  });

  it('can be turned off', () => {
    notePenHover();
    expect(click(2, { stylusButton1: 'none' })).toBeNull();
  });

  it('keep the mouse settings until the pen settings are changed', () => {
    notePenHover();
    expect(click(2, { rightClick: 'quick-palette' })).toEqual({
      slot: 'rightClick',
      action: 'quick-palette',
    });
  });

  it('are mouse buttons again once the pen is away', () => {
    vi.useFakeTimers();
    notePenActivity('hover');
    vi.advanceTimersByTime(1000);
    expect(click(2, { stylusButton1: 'rotate' })?.slot).toBe('stylusButton1');
    vi.advanceTimersByTime(1000);
    expect(click(2, { stylusButton1: 'rotate' })?.slot).toBe('rightClick');
  });

  it('a WinTab hover has no say in palm rejection', () => {
    notePenHover();
    expect(getPenActivity().lastActivityMs).toBe(-Infinity);
  });

  it('are numbered the other way round by GDK', () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15',
      platform: 'Linux x86_64',
    });
    notePenHover();
    const settings = { stylusButton1: 'brush-size', stylusButton2: 'rotate' } as const;
    expect(click(1, settings)?.slot).toBe('stylusButton1');
    expect(click(2, settings)?.slot).toBe('stylusButton2');
  });
});
