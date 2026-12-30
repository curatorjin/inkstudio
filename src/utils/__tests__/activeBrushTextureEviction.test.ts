import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (command: string, ..._rest: unknown[]): Promise<unknown> =>
  command === 'native_engine_is_active' ? true : null
);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: [string]) => invoke(...args) }));

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const uploads = () => invoke.mock.calls.filter(([c]) => c === 'native_engine_upload_brush_texture').length;
const syncs = () => invoke.mock.calls.filter(([c]) => c === 'native_engine_set_full_brush').length;

describe('textures of the brush in use', () => {
  beforeEach(() => {
    vi.resetModules();
    invoke.mockClear();
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('are uploaded again when the engine drops them, and only then', async () => {
    const bridge = await import('../nativeEngineBridge');
    expect(await bridge.initNativeEngineBridge()).toBe(true);
    await bridge.syncNativeFullBrushConfig('brush', { size: 20, customTipDataUrl: PNG }, '#000000', '#ffffff');
    expect([uploads(), syncs()]).toEqual([1, 1]);

    bridge.resyncActiveBrushAfterEviction(['tip:another']);
    await new Promise((r) => setTimeout(r, 20));
    expect([uploads(), syncs()]).toEqual([1, 1]);

    bridge.clearUploadedBrushTextureCache();
    bridge.resyncActiveBrushAfterEviction([`tip:${bridge.fnv1aHashHex(PNG)}`]);
    await vi.waitFor(() => expect([uploads(), syncs()]).toEqual([2, 2]));
  });
});
