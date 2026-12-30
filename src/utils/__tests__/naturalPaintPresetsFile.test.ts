import { describe, it, expect } from 'vitest';
import { BUILTIN_BRUSHES } from '../presetBrushes';

// The Rust engine tests paint with the real Natural Paint presets, read from this file.
// After changing a preset, refresh it with `npx vitest run naturalPaintPresetsFile -u`.
describe('Natural Paint presets for the engine tests', () => {
  it('match presetBrushes.ts', async () => {
    const presets = Object.fromEntries(
      BUILTIN_BRUSHES.filter((b) => b.category === 'natural-paint').map((b) => [
        b.id,
        { ...b.settings, presetKey: b.id },
      ])
    );
    await expect(`${JSON.stringify(presets, null, 2)}\n`).toMatchFileSnapshot(
      '../../../crates/ink-engine/src/phase5_tests/natural_paint_presets.json'
    );
  });
});
