import { afterEach, describe, expect, it } from 'vitest';
import { MultiTouchGestureRecognizer } from '../../hooks/useCanvasNavigation';
import { installWebKitTouchPointers } from '../webkitTouchPointers';

class FakePointerEvent {
  constructor(type: string, init: Record<string, unknown>) {
    Object.assign(this, init, { type });
  }
}

type Sent = {
  type: string;
  pointerId: number;
  isPrimary: boolean;
  pointerType: string;
  clientX: number;
  clientY: number;
};

function setup() {
  const sent: Sent[] = [];
  const listeners = new Map<string, (e: unknown) => void>();
  const dispatchEvent = (e: Sent) => sent.push(e);
  const win = {
    PointerEvent: FakePointerEvent,
    document: { dispatchEvent },
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const element = (...matches: string[]) => ({
    isConnected: true,
    dispatchEvent,
    closest: (selector: string) =>
      selector.split(', ').some((part) => matches.includes(part)) ? {} : null,
  });
  const canvas = element('.canvas-viewport');
  const button = element('.canvas-viewport', 'button');
  const held = new Map<number, Record<string, unknown>>();
  let prevented = 0;
  const fire = (type: string, id: number, x: number, y: number, target: unknown = canvas) => {
    const touch = { identifier: id, clientX: x, clientY: y, screenX: x, screenY: y, target };
    if (type === 'touchstart' || type === 'touchmove') held.set(id, touch);
    else held.delete(id);
    listeners.get(type)?.({
      type,
      cancelable: true,
      touches: Array.from(held.values()),
      changedTouches: [touch],
      preventDefault: () => prevented++,
    });
  };
  const remove = installWebKitTouchPointers(win as unknown as Window & typeof globalThis);
  return { sent, listeners, held, fire, canvas, button, remove, prevented: () => prevented };
}

/** What the canvas navigation makes of the events that were sent. */
function tapFingers(sent: Sent[]): number {
  const recognizer = new MultiTouchGestureRecognizer();
  let fingers = 0;
  for (const e of sent) {
    if (e.type === 'pointerdown') recognizer.onPointerDown({ ...e, timestampMs: 100 });
    if (e.type === 'pointerup') {
      fingers = recognizer.onPointerUp(e.pointerId, 200).tapFingerCount || fingers;
    }
  }
  return fingers;
}

describe('touches on the canvas in WebKitGTK', () => {
  let remove: (() => void) | null = null;
  afterEach(() => remove?.());

  it('two and three finger taps reach the gestures, every time', () => {
    const s = setup();
    remove = s.remove;
    for (const count of [2, 3, 2]) {
      s.sent.length = 0;
      for (let id = 0; id < count; id++) s.fire('touchstart', id, 100 + id * 60, 100);
      for (let id = 0; id < count; id++) s.fire('touchend', id, 100 + id * 60, 100);
      const downs = s.sent.filter((e) => e.type === 'pointerdown');
      expect(downs.map((e) => e.isPrimary)).toEqual(Array.from({ length: count }, (_, i) => i === 0));
      expect(new Set(downs.map((e) => e.pointerId)).size).toBe(count);
      expect(tapFingers(s.sent)).toBe(count);
    }
  });

  it('keeps WebKit from zooming with the same fingers', () => {
    const s = setup();
    remove = s.remove;
    s.fire('touchstart', 0, 100, 100);
    s.fire('touchmove', 0, 120, 100);
    s.fire('touchcancel', 0, 120, 100);
    expect(s.prevented()).toBe(3);
    expect(s.sent.map((e) => e.type)).toEqual([
      'pointerover',
      'pointerdown',
      'pointermove',
      'pointercancel',
      'pointerout',
    ]);
  });

  it('leaves buttons and panels to WebKit', () => {
    const s = setup();
    remove = s.remove;
    s.fire('touchstart', 0, 10, 10, s.button);
    s.fire('touchend', 0, 10, 10, s.button);
    s.fire('touchstart', 1, 10, 10, { closest: () => null });
    expect(s.sent).toEqual([]);
    expect(s.prevented()).toBe(0);
  });

  it('a touch whose end got lost does not spoil the next gesture', () => {
    const s = setup();
    remove = s.remove;
    s.fire('touchstart', 7, 10, 10);
    s.held.clear();
    s.fire('touchstart', 8, 10, 10);
    expect(s.sent.filter((e) => e.type === 'pointerdown').map((e) => e.isPrimary)).toEqual([true, true]);
  });

  it("drops WebKit's own touch pointers on the canvas and nothing else", () => {
    const s = setup();
    remove = s.remove;
    const dropped = (init: Record<string, unknown>) => {
      let stopped = false;
      s.listeners.get('pointerdown')?.({
        isTrusted: true,
        pointerType: 'touch',
        target: s.canvas,
        stopImmediatePropagation: () => (stopped = true),
        ...init,
      });
      return stopped;
    };
    expect(dropped({})).toBe(true);
    expect(dropped({ isTrusted: false })).toBe(false);
    expect(dropped({ pointerType: 'mouse' })).toBe(false);
    expect(dropped({ target: s.button })).toBe(false);
  });
});
