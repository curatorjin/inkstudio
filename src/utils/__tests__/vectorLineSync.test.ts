import { beforeEach, expect, it, vi } from 'vitest';
import type { VectorStroke } from '../../types/editor';

const brushId = `vbrush:${'a'.repeat(64)}`;
const tipId = `vbrush:${'b'.repeat(64)}`;

/** Files on this computer; the test plays both sides one after the other. */
const native = vi.hoisted(() => ({ files: new Map<string, Uint8Array>(), redraw: vi.fn(async () => null) }));
vi.mock('../nativeEngineBridge', () => ({
  nativeVectorBrushFiles: async (id: string) => (native.files.has(id) ? [...native.files.keys()] : []),
  getNativeVectorBrushFile: async (id: string) => native.files.get(id) ?? new Uint8Array(),
  putNativeVectorBrushFile: async (id: string, bytes: Uint8Array) => void native.files.set(id, bytes),
  nativeMissingVectorBrushFiles: async (ids: string[]) =>
    ids.length === 0 ? [] : [brushId, tipId].filter((id) => !native.files.has(id)),
  nativeRedrawVectorLayer: native.redraw,
}));

const wire = vi.hoisted(() => ({
  sent: [] as { hash: string; bytes: Uint8Array }[],
  requests: [] as string[],
  log: [] as string[],
}));
vi.mock('../../services/multiplayerService', () => ({
  multiplayerService: {
    isConnected: () => true,
    hasSentAssetToRoom: (hash: string) => wire.sent.some((s) => s.hash === hash),
    sendBrushAssetData: (hash: string, _mime: string, bytes: Uint8Array) => {
      wire.sent.push({ hash, bytes });
      wire.log.push('file');
    },
    sendBrushAssetRequest: (hash: string) => wire.requests.push(hash),
    sendStrokeFinish: () => wire.log.push('line'),
  },
}));

const line = { id: 'l', brushId, knots: [{ x: 1, y: 1 }] } as unknown as VectorStroke;
const brush = new Uint8Array([1, 2, 3]);
const tip = new Uint8Array(4_500_000).map((_, i) => i % 251);

let sync: typeof import('../vectorLineSync');
beforeEach(async () => {
  vi.resetModules();
  sync = await import('../vectorLineSync');
  Object.assign(wire, { sent: [], requests: [], log: [] });
  native.files = new Map([
    [brushId, brush],
    [tipId, tip],
  ]);
  native.redraw.mockClear();
});

const publish = () =>
  sync.publishLineChange('v', { removed: [], added: [{ index: 0, key: ['l', 0], stroke: line }] }, [line], 's');

it('sends the brush files once, before the line, in parts that relays accept', async () => {
  publish();
  publish();
  await vi.waitFor(() => expect(wire.log.filter((e) => e === 'line')).toHaveLength(2));
  expect(wire.log).toEqual(['file', 'file', 'file', 'file', 'line', 'line']);
  expect(wire.sent.every((s) => /^[0-9a-f]{32}$/.test(s.hash) && s.bytes.length < 2 * 1024 * 1024)).toBe(true);
  expect(new Set(wire.sent.map((s) => s.hash)).size).toBe(4);
});

it('stores files that arrive in any order and paints the lines again', async () => {
  publish();
  await vi.waitFor(() => expect(wire.log).toContain('line'));
  native.files = new Map();
  sync.fetchMissingLineBrushes('doc', 'v', [line]);
  await vi.waitFor(() => expect(wire.requests).toHaveLength(2));
  for (const { bytes } of [...wire.sent].reverse()) expect(sync.receiveLineBrushFile(bytes)).toBe(true);
  await vi.waitFor(() => expect(native.redraw).toHaveBeenCalledWith('doc', 'v'));
  expect(native.redraw).toHaveBeenCalledTimes(1);
  expect(native.files.get(brushId)).toEqual(brush);
  expect(native.files.get(tipId)!.length).toBe(tip.length);
  expect(native.files.get(tipId)!.every((byte, i) => byte === tip[i])).toBe(true);
});

it('answers a request for one part, and leaves pictures of normal brushes alone', async () => {
  sync.registerLineSyncHost({ markSynced: () => {}, getBrushIds: () => [brushId] });
  await sync.answerLineBrushRequest(`${'b'.repeat(28)}0001`, 'peer');
  expect(wire.sent.map((s) => s.hash)).toEqual([`${'b'.repeat(28)}0001`]);
  await sync.answerLineBrushRequest('c'.repeat(32), 'peer');
  expect(wire.sent).toHaveLength(1);
  expect(sync.receiveLineBrushFile(new Uint8Array(200))).toBe(false);
});
