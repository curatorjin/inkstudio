import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VectorStroke } from '../../types/editor';
import { applyStrokeListChange, strokeListChange, type StrokeListChange } from '../vectorEngine';

const native = vi.hoisted(() => ({
  log: [] as string[],
  changes: [] as unknown[],
  undone: [] as unknown[],
  finish: [] as Array<{ ok: () => void; fail: () => void }>,
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args: { edit?: { strokes?: unknown[]; change?: unknown } }) => {
    if (cmd !== 'native_vector_edit') {
      native.log.push(cmd.replace('native_engine_', ''));
      if (cmd.endsWith('_undo')) return Promise.resolve({ strokeChanges: native.undone });
      return Promise.resolve(cmd.endsWith('is_active') ? true : null);
    }
    native.log.push(`start ${args.edit!.strokes?.length}`);
    native.changes.push(args.edit!.change);
    return new Promise((resolve, reject) => {
      native.finish.push({ ok: () => resolve(null), fail: () => reject(new Error('locked')) });
    });
  },
}));

import {
  clearNativeLayer,
  deleteNativeLayer,
  duplicateNativeLayer,
  ensureNativeStrokeFlushedBeforeHistory,
  initNativeEngineBridge,
  nativeEditVectorLayer,
  nativeRedrawVectorLayer,
  nativeSelectionFillColor,
  nativeUndo,
  resizeNativeCanvas,
  saveNativeInkDocument,
  setNativeActiveLayer,
  syncNativeLayers,
  updateNativeLayer,
} from '../nativeEngineBridge';

const stroke = (id: string, baseWidth = 1) => ({ id, baseWidth, knots: [] }) as unknown as VectorStroke;
const redraw = (strokes: number) =>
  nativeRedrawVectorLayer('doc', 'v', Array.from({ length: strokes }, (_, i) => stroke(`s${i}`)));
const edit = (layerId: string, before: VectorStroke[], after: VectorStroke[]) =>
  nativeEditVectorLayer({ docId: 'doc', layerId, before, after });

beforeEach(() => {
  native.log = [];
  native.changes = [];
  native.finish = [];
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
});
afterEach(() => vi.unstubAllGlobals());

it('draws vector strokes in order and lets undo and saving wait for them', async () => {
  const first = redraw(1).catch(() => native.log.push('failed'));
  void redraw(2);
  const flushed = ensureNativeStrokeFlushedBeforeHistory().then(() => native.log.push('undo'));
  const saved = saveNativeInkDocument('doc', '/a.ink');

  await vi.waitFor(() => expect(native.log).toEqual(['start 1']));
  // A failed stroke does not hold up the next one
  native.finish[0].fail();
  await first;
  await vi.waitFor(() => expect(native.log).toEqual(['start 1', 'failed', 'start 2']));
  native.finish[1].ok();
  await Promise.all([flushed, saved]);
  expect(native.log.slice(3).sort()).toEqual(['save_ink', 'undo']);
});

it('sends the change of a failed stroke with the next one', async () => {
  const [a, b, c] = [stroke('a'), stroke('b'), stroke('c')];
  const failed = edit('v', [a], [a, b]);
  await vi.waitFor(() => expect(native.finish).toHaveLength(1));
  native.finish[0].fail();
  await expect(failed).rejects.toThrow('locked');

  for (const [before, after] of [[[a, b], [a, b, c]], [[a, b, c], [a, b]]]) {
    const n = native.finish.length;
    const drawn = edit('v', before, after);
    await vi.waitFor(() => expect(native.finish).toHaveLength(n + 1));
    native.finish[n].ok();
    await drawn;
  }
  const ids = (list: { stroke: VectorStroke }[]) => list.map((s) => s.stroke.id);
  const [, second, third] = native.changes as StrokeListChange[];
  expect([ids(second.removed), ids(second.added)]).toEqual([[], ['b', 'c']]);
  expect([ids(third.removed), ids(third.added)]).toEqual([['c'], []]);
});

it('undoes and redoes changes of strokes with missing and doubled ids', () => {
  const [x1, x2, n1, n2] = [stroke('x', 1), stroke('x', 2), stroke('', 3), stroke('', 4)];
  for (const [before, after] of [
    [[x1, x2], [x2]],
    [[n1, x1, n2, x2], [n2, x2, x1]],
    [[], [n1, n2]],
  ]) {
    expect(applyStrokeListChange(after, strokeListChange(after, before))).toEqual(before);
    expect(applyStrokeListChange(before, strokeListChange(before, after))).toEqual(after);
  }
});

it('keeps clearing, copying, resizing and locking between the strokes around them', async () => {
  await initNativeEngineBridge();
  native.log = [];
  void redraw(1);
  const ops = [
    clearNativeLayer('doc', 'v'),
    duplicateNativeLayer('doc', 'v', 'copy'),
    syncNativeLayers('doc', [], null, { duplicates: [['v', 'copy']] }),
    updateNativeLayer('doc', 'v', { locked: true }),
    resizeNativeCanvas({ docId: 'doc', dimensions: { width: 1, height: 1, dpi: 72 } }),
  ];
  await new Promise((done) => setTimeout(done, 20));
  expect(native.log).toEqual(['start 1']);
  void redraw(2);
  native.finish[0].ok();
  await Promise.all(ops);
  await vi.waitFor(() => expect(native.finish).toHaveLength(2));
  expect(native.log.slice(1, -1).sort()).toEqual(
    ['clear_layer', 'duplicate_layer', 'resize_canvas', 'sync_layers', 'update_layer']
  );
  expect(native.log[native.log.length - 1]).toBe('start 2');
  native.finish[1].ok();
});

it('keeps the remembered strokes of a failed drawing in step with an undo', async () => {
  await initNativeEngineBridge();
  const [a, b, c] = [stroke('a'), stroke('b'), stroke('c')];
  const failed = edit('w', [a], [a, b]);
  await vi.waitFor(() => expect(native.finish).toHaveLength(1));
  native.finish[0].fail();
  await expect(failed).rejects.toThrow();
  native.undone = [{ layerId: 'w', change: strokeListChange([a], []) }];
  await nativeUndo('doc');
  const drawn = edit('w', [b], [b, c]);
  await vi.waitFor(() => expect(native.finish).toHaveLength(2));
  native.finish[1].ok();
  await drawn;
  expect(native.changes[1]).toEqual(strokeListChange([], [b, c]));
});

it('keeps the order of steps that follow each other at once', async () => {
  await initNativeEngineBridge();
  native.log = [];
  // `setNativeActiveLayer` stands for the calls outside the order
  const steps = () => [
    clearNativeLayer('doc', 'r'),
    nativeSelectionFillColor({ color: '#000000', layerId: 'r', docId: 'doc' }),
    duplicateNativeLayer('doc', 'r', 'copy'),
    setNativeActiveLayer('doc', 'r'),
    deleteNativeLayer('doc', 'r'),
  ];
  await Promise.all(steps());
  const inOrder = ['clear_layer', 'native_selection_fill_color', 'duplicate_layer', 'delete_layer'];
  const sent = native.log.map((c) => (c === 'set_active_layer' ? '|' : c));
  expect(sent.filter((c) => c !== '|')).toEqual(inOrder);
  expect(sent.indexOf('|')).toBeGreaterThan(sent.indexOf('native_selection_fill_color'));

  // Behind a stroke they keep their order too
  native.log = [];
  void redraw(1);
  const behind = Promise.all(steps());
  await vi.waitFor(() => expect(native.finish).toHaveLength(1));
  native.finish[0].ok();
  await behind;
  expect(native.log.filter((c) => c !== 'set_active_layer')).toEqual(['start 1', ...inOrder]);
});
