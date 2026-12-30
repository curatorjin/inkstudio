import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasSelection, LayerItem } from '../../types/editor';

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const overrides = {
    useCallback: <T>(fn: T) => fn,
    useEffect: () => {},
    useRef: <T>(v: T) => ({ current: v }),
  };
  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
});

const engine = vi.hoisted(() => ({ calls: [] as unknown[][], isEmpty: false }));
const drawnText = vi.hoisted(() => ({ bounds: null as unknown }));

vi.mock('../nativeEngineBridge', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const bounds = { x: 10, y: 20, width: 30, height: 40 };
  const log =
    (name: string, answer: (...args: never[]) => unknown = () => null) =>
    async (...args: unknown[]) => {
      engine.calls.push([name, ...args]);
      await Promise.resolve();
      return answer(...(args as never[]));
    };
  return {
    ...actual,
    whenNativeVectorRasterIdle: async () => {},
    nativeTransformBegin: log('begin', () =>
      engine.isEmpty ? null : { active: true, sourceBounds: bounds, affine: { ...bounds, rotation: 0 } }
    ),
    nativeTransformUpdate: log('update'),
    nativeTransformCommit: log('commit', () => ({ modified: true, layerIds: ['ink'] })),
    nativeTransformCancel: log('cancel'),
    nativeSelectionLiftFloating: log('lift', () => ({
      active: true,
      bounds,
      floating: { layerId: 'ink', ...bounds },
    })),
    nativeSelectionMoveFloating: log('float'),
  };
});

vi.mock('../selectionUtils', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  selectionMetaToCanvasSelection: (meta: unknown) => meta,
}));

vi.mock('../vectorLayerRenderer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  measureDrawnText: () => drawnText.bounds,
}));

import { computeMoveOffset, useMoveTool } from '../../hooks/drawing/useMoveTool';
import { startLayerMoveDrag, whenLayerMoveIsDone } from '../layerMoveDrag';

const layer = (over: Partial<LayerItem> = {}) =>
  ({ id: 'ink', name: 'ink', type: 'raster', visible: true, locked: false, parentId: null, ...over }) as LayerItem;

function setup(active: LayerItem, selection: CanvasSelection | null = null) {
  const upsertTextLayer = vi.fn();
  const showToast = vi.fn();
  const tool = useMoveTool({
    dimensions: { width: 512, height: 512, dpi: 72 },
    layers: [active],
    activeLayer: active,
    activeLayerId: active.id,
    selectedLayerIds: [active.id],
    selection,
    setSelection: vi.fn(),
    updateLayerThumbnail: vi.fn(),
    upsertTextLayer,
    showToast,
  });
  const at = (x: number, y: number, shiftKey = false) =>
    ({ clientX: x, clientY: y, shiftKey, preventDefault: () => {} }) as never;
  const drag = async (x: number, y: number, shiftKey = false) => {
    tool.handleMovePointerDown(at(0, 0), { x: 0, y: 0 });
    tool.handleMovePointerMove(at(x, y, shiftKey), { x, y });
    tool.handleMovePointerUp();
    await whenLayerMoveIsDone();
  };
  return { drag, upsertTextLayer, showToast };
}

const names = () => engine.calls.map((c) => c[0]);

describe('Move tool', () => {
  beforeEach(() => {
    engine.calls = [];
    engine.isEmpty = false;
    drawnText.bounds = null;
  });

  it('moves the whole layer by whole pixels in one step', async () => {
    await setup(layer()).drag(50.4, -7.6);
    expect(names()).toEqual(['begin', 'update', 'commit']);
    expect(engine.calls[0]).toEqual(['begin', 'affine', ['ink'], true]);
    expect(engine.calls[1][1]).toMatchObject({ affine: { x: 60, y: 12, width: 30, height: 40 } });
  });

  it('keeps to the longer axis with Shift', () => {
    expect(computeMoveOffset({ x: 0, y: 0 }, { x: 9, y: -4 }, true)).toEqual({ x: 9, y: 0 });
    expect(computeMoveOffset({ x: 0, y: 0 }, { x: 3, y: -4 }, true)).toEqual({ x: 0, y: -4 });
  });

  it('does nothing on a click', async () => {
    await setup(layer()).drag(1, 1);
    expect(engine.calls).toEqual([]);
  });

  it('refuses a locked layer and tells about an empty one', async () => {
    const locked = setup(layer({ locked: true }));
    await locked.drag(50, 0);
    expect(engine.calls).toEqual([]);
    expect(locked.showToast).toHaveBeenCalledOnce();

    engine.isEmpty = true;
    const empty = setup(layer());
    await empty.drag(50, 0);
    expect(names()).toEqual(['begin']);
    expect(empty.showToast).toHaveBeenCalledWith('Nothing to move on this layer');
  });

  it('moves only the selected pixels, which keep floating', async () => {
    const selection = { type: 'rect', bounds: { x: 10, y: 20, width: 30, height: 40 } } as CanvasSelection;
    await setup(layer(), selection).drag(5, 6);
    expect(names()).toEqual(['lift', 'float']);
    expect(engine.calls[1].slice(1, 3)).toEqual([15, 26]);
  });

  it('draws text again at the new place, but only text that looks as its data says', async () => {
    const text = layer({ id: 't', name: 'My title', type: 'text', textData: { text: 'Hi', x: 1, y: 2 } as never });
    drawnText.bounds = { x: 10, y: 20, width: 30, height: 40 };
    const plain = setup(text);
    await plain.drag(5, 6);
    expect(names()).toEqual(['begin', 'update', 'cancel', 'update']);
    expect(plain.upsertTextLayer).toHaveBeenCalledWith({ text: 'Hi', x: 6, y: 8 }, 't', 'My title');

    engine.calls = [];
    drawnText.bounds = { x: 10, y: 20, width: 60, height: 80 };
    const scaled = setup(text);
    await scaled.drag(5, 6);
    expect(names()).toEqual(['begin', 'update', 'commit']);
    expect(scaled.upsertTextLayer).not.toHaveBeenCalled();
  });
});

describe('drag of a layer', () => {
  const recorder = () => {
    const log: string[] = [];
    const step = (name: string) => async (...a: number[]) => {
      log.push([name, ...a].join(' '));
      await new Promise((r) => setTimeout(r, 0));
    };
    return {
      log,
      steps: {
        begin: async () => {
          await step('begin')();
          return true;
        },
        moveTo: step('move'),
        finish: step('finish'),
        cancel: step('cancel'),
      },
    };
  };

  it('sends only the newest offset, and starts after the drag before it', async () => {
    const { log, steps } = recorder();
    const first = startLayerMoveDrag(steps);
    for (let x = 1; x <= 5; x++) first.setOffset(x, 0);
    first.finish();
    const second = startLayerMoveDrag(steps);
    second.setOffset(0, 2);
    second.finish();
    await whenLayerMoveIsDone();
    expect(log).toEqual(['begin', 'move 5 0', 'finish 5 0', 'begin', 'move 0 2', 'finish 0 2']);
    expect(whenLayerMoveIsDone()).toBeNull();
  });

  it('records nothing when cancelled or back at the start', async () => {
    const { log, steps } = recorder();
    const cancelled = startLayerMoveDrag(steps);
    cancelled.setOffset(5, 5);
    cancelled.cancel();
    const back = startLayerMoveDrag(steps);
    back.finish();
    await whenLayerMoveIsDone();
    expect(log).toEqual(['begin', 'cancel', 'begin', 'cancel']);
  });
});
