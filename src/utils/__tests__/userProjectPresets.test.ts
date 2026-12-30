import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addUserProjectPreset,
  loadUserProjectPresets,
  parseProjectPresetFile,
  pixelsToPaperMm,
  PROJECT_PRESETS,
  ProjectPresetSettings,
  saveUserProjectPresets,
  serializeProjectPresetFile,
} from '../projectPresets';

const settings: ProjectPresetSettings = {
  paperWidthMm: 200.5,
  paperHeightMm: 300,
  dpi: 350,
  colorMode: 'grayscale',
  toneFrequency: 55,
  guides: { trimWidthMm: 180, trimHeightMm: 280, bleedMm: 4, innerWidthMm: 150, innerHeightMm: 240 },
  frameFolder: false,
  layout: { facing: true, binding: 'right', startSide: 'left' },
};

const fileWith = (patch: object) =>
  serializeProjectPresetFile('P', { ...settings, ...patch } as ProjectPresetSettings);

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('shows the paper size of a page as it was entered', () => {
  const sizes = [[6071, 600, 257], [8598, 600, 364], [2250, 300, 190.5], [6072, 600, 257.05]];
  for (const [px, dpi, mm] of sizes) expect(pixelsToPaperMm(px, dpi)).toBe(mm);
});

describe('user project presets', () => {
  it('come back from an exported file unchanged', () => {
    expect(parseProjectPresetFile(serializeProjectPresetFile('My Book', settings), 'x.json')).toEqual({
      name: 'My Book',
      settings,
    });
    expect(parseProjectPresetFile(serializeProjectPresetFile('', settings), 'Shared.json')?.name).toBe('Shared');
  });

  it('can be exported from every built-in preset', () => {
    for (const { id: _id, name, ...rest } of PROJECT_PRESETS) {
      expect(parseProjectPresetFile(serializeProjectPresetFile(name, rest), 'x.json'), name).not.toBeNull();
    }
  });

  it('keep their safety margins, and margins larger than the trim size are refused', () => {
    const safety = { topMm: 17.49, bottomMm: 17.49, insideMm: 20.9, outsideMm: 17.23 };
    const guides = { ...settings.guides, safety };
    expect(parseProjectPresetFile(fileWith({ guides }), 'x.json')?.settings.guides).toEqual(guides);
    for (const patch of [{ topMm: 300 }, { insideMm: 170 }, { outsideMm: -1 }, { bottomMm: '5' }]) {
      const bad = fileWith({ guides: { ...guides, safety: { ...safety, ...patch } } });
      expect(parseProjectPresetFile(bad, 'x.json'), bad).toBeNull();
    }
  });

  it('are refused when a project could not be created with them', () => {
    const bad = [
      'not json',
      '[]',
      '{"shortcuts":{}}',
      fileWith({ dpi: 0 }),
      fileWith({ paperWidthMm: 1e6 }),
      fileWith({ paperWidthMm: '200' }),
      fileWith({ colorMode: 'cmyk' }),
      fileWith({ toneFrequency: 500 }),
      fileWith({ guides: { ...settings.guides, trimWidthMm: 400 } }),
      fileWith({ layout: { facing: true, binding: 'top', startSide: 'left' } }),
      serializeProjectPresetFile('P', settings).replace('"version": 1', '"version": 2'),
    ];
    for (const raw of bad) expect(parseProjectPresetFile(raw, 'x.json'), raw).toBeNull();
  });

  it('are stored, and a name in use gets a number', () => {
    const first = addUserProjectPreset([], '  My   Book ', settings);
    const second = addUserProjectPreset(first.presets, 'my book', { ...settings, guides: null });
    expect(second.presets.map((p) => p.name)).toEqual(['My Book', 'my book (2)']);
    expect(saveUserProjectPresets(second.presets)).toBe(true);
    expect(loadUserProjectPresets()).toEqual(second.presets);
  });

  it('survive a damaged entry in storage', () => {
    const { presets } = addUserProjectPreset([], 'Good', settings);
    localStorage.setItem('ink-studio-project-presets', JSON.stringify([null, { id: 'x' }, ...presets]));
    expect(loadUserProjectPresets()).toEqual(presets);
    localStorage.setItem('ink-studio-project-presets', '{');
    expect(loadUserProjectPresets()).toEqual([]);
  });
});
