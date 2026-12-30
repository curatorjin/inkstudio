import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Run the hook as a plain function: effects run immediately.
const cleanups = vi.hoisted(() => [] as Array<() => void>);
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (fn: () => void | (() => void)) => {
    const c = fn();
    if (typeof c === 'function') cleanups.push(c);
  },
}));

const bridge = vi.hoisted(() => ({
  emit: (_ev: unknown) => {},
  apply: vi.fn(async () => {}),
  enable: vi.fn(async () => {}),
  flush: vi.fn(async () => {}),
}));
vi.mock('../nativeEngineBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../nativeEngineBridge')>()),
  subscribeNativeQuickShape: (cb: (ev: unknown) => void) => {
    bridge.emit = cb;
    return () => {};
  },
  applyNativeQuickShape: bridge.apply,
  setNativeQuickShapeEnabled: bridge.enable,
  flushNativeActiveStroke: bridge.flush,
}));

import { useNativeQuickShape } from '../../hooks/drawing/useNativeQuickShape';

const pen = (x: number, y: number) => ({ x, y, shift: false, alt: false });
const line = Array.from({ length: 30 }, (_, i) => [i * 5, 50 + Math.sin(i) * 0.8]);
const lastPoints = () =>
  (bridge.apply.mock.calls as unknown as [number, { x: number; y: number }[]][]).slice(-1)[0][1];

describe('QuickShape of native strokes', () => {
  const onPreview = vi.fn();
  let keys: Record<string, (ev: unknown) => void>;
  beforeEach(() => {
    vi.clearAllMocks();
    keys = {};
    vi.stubGlobal('window', {
      addEventListener: (type: string, cb: (ev: unknown) => void) => (keys[type] = cb),
      removeEventListener: (type: string) => delete keys[type],
    });
    useNativeQuickShape({
      zoomRef: { current: 1 },
      getBrushSettings: () => ({ size: 12 }) as never,
      onPreviewChangeRef: { current: onPreview },
    });
  });
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
    vi.unstubAllGlobals();
  });

  it('sends the recognized shape, follows the pen and ends with the stroke', () => {
    expect(bridge.enable).toHaveBeenCalledWith(false);
    bridge.emit({ id: 3, phase: 'hold', points: line, ...pen(145, 50) });
    expect(bridge.apply).toHaveBeenCalledTimes(1);
    expect(onPreview.mock.lastCall![0].shape.kind).toBe('line');

    bridge.emit({ id: 3, phase: 'drag', ...pen(145, 120) });
    expect(lastPoints().slice(-1)[0].y).toBeGreaterThan(110);

    // Another stroke's events are ignored
    bridge.emit({ id: 4, phase: 'drag', ...pen(0, 0) });
    expect(bridge.apply).toHaveBeenCalledTimes(2);

    bridge.emit({ id: 3, phase: 'end', ...pen(145, 120) });
    expect(onPreview).toHaveBeenLastCalledWith(null);
    expect(keys.keydown).toBeUndefined();
  });

  it('snaps with Shift while the pen rests and cancels with Escape', () => {
    bridge.emit({ id: 1, phase: 'hold', points: line, ...pen(145, 50) });
    bridge.emit({ id: 1, phase: 'drag', ...pen(145, 58) });
    keys.keydown({ type: 'keydown', key: 'Shift', shiftKey: true, altKey: false });
    const pts = lastPoints();
    expect(pts[pts.length - 1].y).toBeCloseTo(pts[0].y, 3);

    keys.keydown({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
    expect(bridge.flush).toHaveBeenCalledWith(false);
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it('leaves a scribble as it was drawn', () => {
    const scribble = Array.from({ length: 80 }, (_, i) => [
      100 + Math.sin(i * 0.9) * 60,
      100 + Math.cos(i * 1.7) * 60,
    ]);
    bridge.emit({ id: 1, phase: 'hold', points: scribble, ...pen(100, 100) });
    expect(bridge.apply).not.toHaveBeenCalled();
    expect(onPreview).not.toHaveBeenCalled();
  });
});
