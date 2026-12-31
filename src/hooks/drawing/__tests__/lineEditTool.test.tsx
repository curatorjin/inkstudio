import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LayerItem, VectorStroke } from '../../../types/editor';

const native = vi.hoisted(() => ({
  edit: vi.fn(async (_: unknown) => null),
  preview: vi.fn(async (..._: unknown[]) => {}),
  publish: vi.fn(),
}));
vi.mock('../../../utils/nativeEngineBridge', async (original) => ({
  ...(await original<object>()),
  nativeEditVectorLayer: native.edit,
  nativePreviewVectorEdit: native.preview,
}));
vi.mock('../../../utils/vectorLineSync', async (original) => ({
  ...(await original<object>()),
  publishLineChange: native.publish,
}));
vi.mock('../../../utils/documentStore', () => ({ documentStore: { getActiveDocumentId: () => 'doc' } }));

import { interactiveToolBridge, toolStoreActions, useToolStore } from '../../../stores';
import { useLineSelectionStore } from '../../../stores/useLineSelectionStore';
import { useLineEditTool } from '../useLineEditTool';

/** The few parts of a DOM that React needs to run a hook. */
class Node extends EventTarget {
  nodeType = 1;
  nodeName = 'DIV';
  tagName = 'DIV';
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  ownerDocument: unknown = null;
  firstChild = null;
  lastChild = null;
}

class Key extends Event {
  key = '';
  ctrlKey = false;
  metaKey = false;
  constructor(init: Partial<Pick<Key, 'key' | 'ctrlKey'>>) {
    super('keydown', { cancelable: true });
    Object.assign(this, init);
  }
}

let root: Root;

const makeLine = (id: string, y: number): VectorStroke => ({
  id,
  layerId: 'l',
  tool: 'brush',
  knots: [0, 100, 200].map((x) => ({ x, y, pressure: 1, width: 6, timestamp: x })),
  color: '#000000',
  baseWidth: 6,
  opacity: 1,
  bounds: { minX: -3, minY: y - 3, maxX: 203, maxY: y + 3 },
});

const pointer = (x: number, y: number, more: object = {}) =>
  ({
    x,
    y,
    pointerId: 1,
    pointerType: 'mouse',
    altKey: false,
    shiftKey: false,
    preventDefault() {},
    target: { setPointerCapture() {}, releasePointerCapture() {} },
    ...more,
  }) as unknown as React.PointerEvent<HTMLElement>;

function setup() {
  const layer = { id: 'l', name: 'Lines', type: 'vector', visible: true, vectorStrokes: [makeLine('a', 50), makeLine('b', 120)] } as unknown as LayerItem;
  toolStoreActions.selectTool('edit-lines');
  const result = { current: null as unknown as ReturnType<typeof useLineEditTool> };
  const Host = () => {
    result.current = useLineEditTool({
      docId: 'doc',
      layers: [layer],
      activeLayer: layer,
      activeLayerId: 'l',
      zoomRef: { current: 1 },
      isLayerEffectivelyVisible: () => true,
      getCanvasCoords: (e) => e as unknown as { x: number; y: number },
      updateLayerThumbnail: () => {},
    });
    return null;
  };
  act(() => root.render(<Host />));
  const drag = (points: [number, number][], more?: object) =>
    act(() => {
      const [[x, y], ...rest] = points;
      result.current.handleLineEditPointerDown(pointer(x, y, more), { x, y });
      for (const [px, py] of rest) result.current.handleLineEditPointerMove(pointer(px, py, more));
      result.current.handleLineEditPointerUp(pointer(...points[points.length - 1], more));
    });
  return { layer, drag, tool: result };
}

const state = () => useLineSelectionStore.getState();
const press = (key: string) => {
  const event = new Key({ key });
  act(() => void window.dispatchEvent(event));
  return event;
};

describe('Edit Lines tool', () => {
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    const win = Object.assign(new EventTarget(), {
      HTMLIFrameElement: class {},
      setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a),
      clearTimeout: (id: number) => clearTimeout(id),
    });
    const container = new Node();
    const doc = Object.assign(new Node(), { nodeType: 9, defaultView: win, documentElement: container });
    container.ownerDocument = doc;
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    root = createRoot(container as unknown as Element);
    useToolStore.reset();
    useLineSelectionStore.reset();
    toolStoreActions.updateLineToolSettings({ mode: 'points', size: 60, strength: 100, isLess: false });
  });

  it('selects a line with a click and moves it as one step', () => {
    const { layer, drag } = setup();
    drag([[150, 50]]);
    expect(state().selected).toEqual(['a']);
    expect(native.edit).not.toHaveBeenCalled();
    // Elsewhere on the line: a second click at the same place would add a point.
    drag([[50, 50], [50, 60], [50, 80]]);
    expect(native.edit).toHaveBeenCalledTimes(1);
    expect(layer.vectorStrokes?.map((l) => l.knots[0].y)).toEqual([80, 120]);
    expect(native.publish.mock.calls[0][1].added).toHaveLength(1);
  });

  it('drags one point of a selected line', () => {
    const { layer, drag } = setup();
    drag([[150, 50]]);
    drag([[100, 50], [100, 70]]);
    expect(layer.vectorStrokes?.[0].knots.map((k) => k.y)).toEqual([50, 70, 50]);
    expect(state().knots).toEqual({ a: [1] });
  });

  it('adds a point with a double click', () => {
    const { layer, drag } = setup();
    drag([[150, 50]]);
    drag([[150, 50]]);
    expect(layer.vectorStrokes?.[0].knots).toHaveLength(4);
  });

  it('paints thickness on every touched line, or only on the selected', () => {
    const { layer, drag } = setup();
    toolStoreActions.updateLineToolSettings({ mode: 'thickness' });
    drag([[100, 20], [100, 150]]);
    const widest = () => layer.vectorStrokes!.map((l) => Math.max(...l.knots.map((k) => k.width)));
    expect(Math.min(...widest())).toBeGreaterThan(6.5);
    const before = widest();
    act(() => useLineSelectionStore.setState({ selected: ['b'] }));
    drag([[100, 20], [100, 150]], { altKey: true });
    expect(widest()[0]).toBe(before[0]);
    expect(widest()[1]).toBeLessThan(before[1]);
    expect(native.edit).toHaveBeenCalledTimes(2);
  });

  it('takes a drag back with Escape', () => {
    const { layer, tool } = setup();
    const before = layer.vectorStrokes;
    toolStoreActions.updateLineToolSettings({ mode: 'bend' });
    act(() => {
      tool.current.handleLineEditPointerDown(pointer(100, 45), { x: 100, y: 45 });
      tool.current.handleLineEditPointerMove(pointer(100, 60));
    });
    expect(state().lines).not.toBe(before);
    press('Escape');
    act(() => void tool.current.handleLineEditPointerUp(pointer(100, 60)));
    expect([layer.vectorStrokes, state().lines]).toEqual([before, before]);
    expect(native.edit).not.toHaveBeenCalled();
  });

  it('deletes points, then lines, and never the whole layer', () => {
    const { layer, drag } = setup();
    drag([[150, 50]]);
    drag([[100, 50]]);
    press('Delete');
    expect(layer.vectorStrokes?.[0].knots).toHaveLength(2);
    press('Delete');
    expect(layer.vectorStrokes?.map((l) => l.id)).toEqual(['b']);
    expect(press('Delete').defaultPrevented).toBe(true);
    expect(layer.vectorStrokes).toHaveLength(1);
  });

  it('turns slider changes into one step', () => {
    vi.useFakeTimers();
    const { layer, drag } = setup();
    drag([[150, 50]]);
    act(() => {
      for (const opacity of [0.9, 0.7, 0.4]) {
        interactiveToolBridge.lineEdit?.apply((l) => ({ ...l, opacity }), 'Line Opacity', true);
      }
    });
    expect(native.edit).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(500));
    expect(native.edit).toHaveBeenCalledTimes(1);
    expect(layer.vectorStrokes?.map((l) => l.opacity)).toEqual([0.4, 1]);
  });

  it('selects lines with a box', () => {
    const { drag } = setup();
    drag([[20, 20], [80, 140]]);
    expect(state().selected).toEqual(['a', 'b']);
  });
});
