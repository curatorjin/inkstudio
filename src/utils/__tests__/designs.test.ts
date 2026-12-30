import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APPEARANCE_CONFIG,
  sanitizeAppearanceConfig,
  switchLookPreset,
} from '../../types/appearance';
import { switchDesign } from '../designs';
import { parseThemePreset, resolveAppearanceTokens, serializeThemePreset } from '../themeEngine';

describe('designs', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    });
  });

  it('comes back to the look each design had', () => {
    const mine = sanitizeAppearanceConfig({
      ...DEFAULT_APPEARANCE_CONFIG,
      accent: 'plum',
      density: 'compact',
    });
    const old = switchDesign(mine, 'old');
    expect(old).toMatchObject({
      design: 'old',
      iconPack: 'old',
      lookPreset: 'old-beige',
      density: 'compact',
    });

    const silver = switchLookPreset(old, 'old-silver');
    expect(silver).toMatchObject({ design: 'old', iconPack: 'old', lookPreset: 'old-silver' });
    expect(switchDesign(silver, 'modern')).toEqual(mine);
    expect(switchDesign(mine, 'old')).toEqual(silver);
  });

  it('keeps the simplified look apart from the others', () => {
    const mine = sanitizeAppearanceConfig({
      ...DEFAULT_APPEARANCE_CONFIG,
      accent: 'plum',
      density: 'compact',
    });
    const simplified = switchDesign(mine, 'simplified');
    expect(simplified).toMatchObject({
      design: 'simplified',
      iconPack: 'solid',
      lookPreset: 'simple-dark',
      accent: 'neutral',
      density: 'compact',
    });
    expect(sanitizeAppearanceConfig(simplified)).toEqual(simplified);

    const light = switchLookPreset(simplified, 'simple-light');
    expect(light).toMatchObject({ design: 'simplified', lookPreset: 'simple-light' });
    const old = switchDesign(light, 'old');
    expect(old.design).toBe('old');
    expect(switchDesign(old, 'simplified')).toEqual(light);
    expect(switchDesign(light, 'modern')).toEqual(mine);
  });

  it('draws the simplified looks in their own colors and one font', () => {
    const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const looks = [
      ['simple-dark', '#1a1a1b', '#262627', '#303032'],
      ['simple-gray', '#4a4a4a', '#5b5b5b', '#4d4d4d'],
      ['simple-light', '#c6c6c7', '#f1f1f2', '#e3e3e5'],
    ] as const;
    const base = switchDesign({ ...DEFAULT_APPEARANCE_CONFIG }, 'simplified');
    for (const [preset, matte, panel, field] of looks) {
      const { tokens, contrast } = resolveAppearanceTokens(switchLookPreset(base, preset));
      const pairs = [
        [tokens['--ui-canvas-matte'], matte],
        [tokens['--ui-bg-panel'], panel],
        [tokens['--ui-bg-input'], field],
      ];
      for (const [actual, wanted] of pairs) {
        const a = channels(actual);
        channels(wanted).forEach((v, i) =>
          expect(Math.abs(a[i] - v), `${preset}: ${actual} for ${wanted}`).toBeLessThanOrEqual(5)
        );
      }
      expect(tokens['--ui-font-mono']).toBe(tokens['--ui-font-sans']);
      expect(contrast.primaryOnPanel).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('has a readable accent on dark looks and leaves a picked one alone', () => {
    const old = switchDesign(DEFAULT_APPEARANCE_CONFIG, 'old');
    const dark = switchLookPreset(old, 'graphite-atelier');
    expect(dark.customAccentHex).not.toBe(old.customAccentHex);
    expect(switchLookPreset(dark, 'old-beige').customAccentHex).toBe(old.customAccentHex);
    const picked = { ...old, customAccentHex: '#aa3377' };
    expect(switchLookPreset(picked, 'graphite-atelier').customAccentHex).toBe('#aa3377');
  });

  it('keeps looks saved before there were designs', () => {
    const { design, iconPack, ...saved } = DEFAULT_APPEARANCE_CONFIG;
    expect(sanitizeAppearanceConfig(saved)).toMatchObject({ design, iconPack });
  });

  it('is part of a shared theme and rejects unknown values', () => {
    const old = switchDesign(DEFAULT_APPEARANCE_CONFIG, 'old');
    const parsed = parseThemePreset(serializeThemePreset(old));
    expect(parsed.ok && parsed.preset.appearance).toEqual(old);

    for (const field of ['design', 'iconPack']) {
      const file = JSON.parse(serializeThemePreset(old));
      file.appearance[field] = 'nope';
      expect(parseThemePreset(JSON.stringify(file)).ok).toBe(false);
    }
  });
});
