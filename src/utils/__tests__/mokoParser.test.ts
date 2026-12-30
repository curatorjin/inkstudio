import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { CspBrush } from '../../types/editor';

const storage = vi.hoisted(() => ({ brushes: [] as Array<{ id: string; name: string }> }));
vi.mock('../brushStorage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../brushStorage')>()),
  loadCustomBrushes: async () => storage.brushes,
  getCachedCustomBrushes: () => storage.brushes,
  saveCustomBrush: async (b: CspBrush) => {
    storage.brushes = [...storage.brushes.filter((x) => x.id !== b.id), b];
  },
  deleteCustomBrush: async (id: string) => {
    storage.brushes = storage.brushes.filter((b) => b.id !== id);
  },
  prepareBrushSettingsForCsp: async () => ({}),
}));

import { subToolGroupStoreActions, useSubToolGroupStore } from '../../stores';
import {
  importBrushPack,
  isBrushPackFileName,
  isSupportedBrushFileName,
  parseInkbFile,
  serializeInkbBrush,
} from '../inkbBrushFormat';
import { buildNativeBrushConfigPayload } from '../nativeEngineBridge';
import { combineDualBrushAlpha } from '../dualBrushConfig';
import { parseMokoBrushes } from '../mokoParser';

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

const settings = {
  flow: 55,
  opacity: 100,
  spacing: 10,
  spacingBasis: 'shortSide',
  hardness: 100,
  roundness: 100,
  baseAngle: -90,
  scatter: 2.5,
  count: 3,
  tipColor: 'mask',
  pressureCurve: [0, 0.25, 0.5, 0.75, 1],
  colorDyn: { hueJitter: 3, satJitter: 3, briJitter: 3, perTip: true, jitterAngle: -85, streakDetail: 40 },
  texture: {
    source: 'moko-official-texture-carpet',
    name: 'Carpet',
    scale: 60,
    invert: false,
    brightness: -55,
    contrast: -40,
    blend: 'height',
    depth: 8,
    eachTip: true,
    followSize: true,
    referenceSize: 330,
    depthDynamics: { control: 'pressure', jitter: 3, minimum: 40 },
  },
  dual: { sizeRatio: 0.51, spacing: 14, blend: 'linearHeight', flip: true, scatter: 37, count: 2, baseAngle: 89 },
  dynamics: {
    size: { control: 'pressure', jitter: 5, minimum: 13 },
    angle: { control: 'tilt', jitter: 4, tiltAngleOffset: 270 },
    opacity: { control: 'pressure', jitter: 9, minimum: 59 },
    flow: { control: 'fade', fadeSteps: 20, jitter: 0, minimum: 9 },
  },
};

function pack(brushes: unknown[], format = 'mokobrush-brushes'): Uint8Array {
  return zipSync({
    'manifest.json': strToU8(JSON.stringify({ format, version: 1, brushes, patterns: [] })),
    'tips/0.png': png(200, 50),
    'tips/1.png': png(64, 64),
  });
}
const entry = (name: string, group: string, extra = {}) => ({
  id: name, name, group, tip: 'tips/0.png', dualTip: 'tips/1.png', settings: { ...settings, ...extra },
});
const first = (extra = {}) => parseMokoBrushes(pack([entry('Chalk', 'Pastels', extra)]))[0].brushes[0];

describe('.mokobrushes import', () => {
  beforeEach(() => {
    storage.brushes = [];
    subToolGroupStoreActions.resetAllGroups();
  });

  it('maps the Photoshop-style settings', () => {
    const b = first();
    expect([b.tipWidth, b.tipHeight]).toEqual([200, 50]);
    expect(b.flow).toBeCloseTo(0.55);
    expect(b.spacing).toBeCloseTo(0.05);
    // The tilt offset waits for a pen that leans: a mouse draws with the plain tip angle.
    expect(b.angle).toBe(270);
    expect(b.dynamics?.tiltAngleOffset).toBe(270);
    expect(b.angleDynamics).toBe('tilt');
    expect(b.sizeSensor).toEqual({ usePressure: true, pressureMin: 0.13 });
    expect(b.opacitySensor).toMatchObject({ usePressure: true, pressureMin: 0.59, useRandom: true });
    expect(b.densitySensor).toMatchObject({ useDistance: true, distanceMin: 0.09, invertDistance: true });
    expect(b.dynamics).toMatchObject({
      scatter: 0.025, count: 3, hueJitter: 0.03, colorStreakDetail: 40, colorStreakAngle: -85,
    });
    expect(b.dualBrushConfig).toMatchObject({
      compositeMode: 'height-photoshop', sizeRatio: 0.51, flipH: 'random', scatter: 0.37,
    });
  });

  it('subtracts the texture in height mode and replaces Moko’s own textures', () => {
    const b = first();
    expect(b.paperTextureMode).toBe('height-linear');
    expect(b.paperTextureInverted).toBe(true);
    expect(b.surfaceTextureId).toBeTruthy();
    const multiply = first({ texture: { ...settings.texture, blend: 'multiply' } });
    expect(multiply.paperTextureInverted).toBe(false);
  });

  it('imports oil paint with its relief and bristles', () => {
    const natural = {
      enabled: true, kind: 'oil', mode: 'paint-blend', contact: 'flat', mix: 35, load: 80, drag: 60,
      viscosity: 100, bristles: 50, length: 65, dryness: 30,
    };
    const b = first({ natural, followDir: true });
    expect(b.renderMode).toBe('oil-stamp');
    expect(b.impasto?.enabled).toBe(true);
    expect(b.naturalPaint?.dryBrush).toBeCloseTo(0.39);
    expect(b.mixingMode).toBe('blend');
    expect(b.dynamics?.tiltFollowsDirection).toBe(true);
    expect(first({ natural: { ...natural, bristles: 0 } }).bristle?.irregularity).toBe(0);
    const blender = first({ natural: { ...natural, mode: 'blend' } });
    expect([blender.mixingMode, blender.amountOfPaint]).toEqual(['smear', 0]);
    for (const other of [first(), first({ natural: { ...natural, enabled: false } }), first({ natural, eraser: true })]) {
      expect(other.renderMode).toBeUndefined();
    }
  });

  it('draws the tips Moko only names and keeps files’ own tips', () => {
    const named = (tip: string) =>
      parseMokoBrushes(
        pack([{ ...entry('Thorn', 'Pastels', { tip }), tip: null } as unknown as ReturnType<typeof entry>])
      )[0].brushes[0];
    for (const tip of ['chalk', 'dots']) {
      const b = named(tip);
      expect([b.tipWidth, b.tipHeight]).toEqual([256, 256]);
      const png = Uint8Array.from(atob(b.tipDataUrl!.split(',')[1]), (c) => c.charCodeAt(0));
      expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    }
    expect(named('chalk').tipDataUrl).not.toBe(named('dots').tipDataUrl);
    expect(named('round').tipDataUrl).toBeUndefined();
    expect(named('constructor').tipDataUrl).toBeUndefined();
    expect(first({ tip: 'chalk' }).tipWidth).toBe(200);
  });

  it('keeps solid paint under a color burn brush and lets a height brush through', () => {
    const dual = (extra: object) => first({ dual: { ...settings.dual, ...extra } }).dualBrushConfig;
    expect(dual({ blend: 'colorBurn', angleJitter: 100 })).toMatchObject({
      compositeMode: 'color-burn-photoshop', dynamics: { angleJitter: 1 },
    });
    expect(dual({ blend: 'height' })?.compositeMode).toBe('multiply');
    expect(combineDualBrushAlpha(1, 0, 'color-burn-photoshop')).toBe(1);
    expect(combineDualBrushAlpha(0.9, 0, 'color-burn-photoshop')).toBe(0);
    expect(combineDualBrushAlpha(1, 0, 'color-burn')).toBe(0);
  });

  it('lightens the paper that stands in for Snow', () => {
    const snow = { ...settings.texture, source: 'moko-official-texture-snow', name: 'Snow', brightness: -150, contrast: 100, blend: 'multiply' };
    const b = first({ texture: snow });
    expect(b.surfaceTextureId).toBe('stipple-grain');
    expect(b.paperTextureBrightness).toBeGreaterThan(0);
    expect(first().paperTextureBrightness).toBe(-55);
  });

  it('draws its own Impasto texture, which holds back more paint when inverted', () => {
    const impasto = { ...settings.texture, source: 'moko-official-texture-impasto', name: 'Impasto', depth: 20 };
    const b = first({ texture: impasto });
    expect(b.surfaceTextureId).toBeUndefined();
    expect(b.paperTexture).toMatch(/^data:image\/png/);
    expect(b.paperTextureScale).toBeCloseTo(0.6);
    expect(b.textureDensity).toBeCloseTo(0.24);
    expect(first({ texture: { ...impasto, invert: true } }).textureDensity).toBeCloseTo(0.15);
    expect(first({ texture: { ...impasto, blend: 'multiply' } }).textureDensity).toBeCloseTo(0.2);
    expect(first().paperTexture).toBeUndefined();
  });

  it('reads the own range and curve of pressure, tilt and speed', () => {
    const falling: [number, number][] = [[0, 1], [0.5, 0], [1, 0]];
    const b = first({
      size: 20,
      texture: {
        ...settings.texture,
        depthDynamics: {
          control: 'pressure',
          minimum: 0,
          inputs: {
            pressure: { minimum: 18, curve: falling },
            tilt: { minimum: 60, maximum: 300, curve: falling, reverse: true },
          },
        },
      },
      dynamics: {
        ...settings.dynamics,
        flow: { control: 'pressure', inputs: { speed: { minimum: 60, maximum: 200 } } },
      },
    });
    expect(b.size).toBe(20);
    expect(b.textureDensitySensor).toEqual({
      usePressure: true, pressureMin: 0.18, pressureCurve: falling,
      useTilt: true, tiltMin: 0.6, tiltMax: 3, tiltCurve: falling, invertTilt: false,
    });
    expect(b.densitySensor?.usePressure).toBeUndefined();
    expect(b.densitySensor).toMatchObject({ useVelocity: true, velocityMin: 0.6 });
    expect(b.densitySensor?.velocityCurve?.[1][0]).toBeCloseTo(0.286, 2);
  });

  it('keeps everything through .inkb', () => {
    const b = first();
    const back = parseInkbFile(serializeInkbBrush(b).slice().buffer as ArrayBuffer, 'Chalk.inkb');
    expect(back.densitySensor).toMatchObject({ useDistance: true, invertDistance: true });
    expect(back.paperTextureReferenceSize).toBe(330);
    expect(back.dynamics).toMatchObject({ colorStreakDetail: 40, colorStreakAngle: -85 });
    expect(back.dualBrushConfig).toMatchObject({ compositeMode: 'height-photoshop' });
    expect(back.dualBrushConfig?.dynamics?.count).toBe(2);
  });

  it('scales the paper with the brush size', async () => {
    const at = async (size: number) =>
      (await buildNativeBrushConfigPayload(
        'brush',
        { size, paperTextureScale: 0.6, paperTextureReferenceSize: 300 },
        '#000000',
        '#ffffff'
      )).paperTextureScale;
    expect(await at(300)).toBeCloseTo(0.6);
    expect(await at(600)).toBeCloseTo(1.2);
  });

  it('imports each Moko group into its own group, again without duplicates', async () => {
    expect(isBrushPackFileName('A.MokoBrushes')).toBe(true);
    expect(isSupportedBrushFileName('A.mokobrushes')).toBe(true);
    const bytes = pack([entry('Chalk', 'Pastels'), entry('Ink', 'Pens'), { name: 'broken' }]);
    const file = { name: 'a.mokobrushes', arrayBuffer: async () => bytes } as unknown as File;
    await importBrushPack(file);
    const result = await importBrushPack(file);
    expect(result.skippedCount).toBe(1);
    expect(result.groupName).toBe('Pastels, Pens');
    expect(useSubToolGroupStore.getState().groups.map((g) => g.name).sort()).toEqual(['Pastels', 'Pens']);
    expect(storage.brushes.map((b) => b.name)).toEqual(['Chalk', 'Ink']);
  });

  it('imports watercolor and keeps it through .inkb and into the engine', async () => {
    const watercolor = {
      mode: 'paint', water: 75, pigment: 60, spread: 50, edge: 45, granulation: 19, pull: 35, paperScale: 40,
    };
    const texture = { name: 'Watercolor Paper Coarse Contrast', scale: 40, blend: 'multiply', depth: 50, rotation: -100 };
    const b = first({ watercolor, texture });
    const wash = {
      enabled: true, water: 0.75, pigment: 0.6, spread: 0.5, edge: 0.45, granulation: 0.19, pull: 0.35,
      paperScale: 0.4,
    };
    expect(b.watercolor).toEqual(wash);
    expect(b.paperTextureRotate).toBe(100);
    expect(b.paperTexture).toBeTruthy();
    expect(parseInkbFile(serializeInkbBrush(b).slice().buffer as ArrayBuffer).watercolor).toEqual(wash);
    const payload = await buildNativeBrushConfigPayload('brush', { ...b } as never, '#ff0000', '#ffffff');
    expect(payload.watercolor).toEqual(wash);
    expect(first({ watercolor, eraser: true }).watercolor).toBeUndefined();
    expect(first().watercolor).toBeUndefined();
  });

  it('washes solid paint out with the second brush when the brush builds up', async () => {
    const texture = { ...settings.texture, blend: 'subtract', eachTip: false };
    const b = first({ buildup: true, texture, dual: { ...settings.dual, scatter: 420, sizeRatio: 1 } });
    expect(b.dualBrushConfig).toMatchObject({ compositeMode: 'subtract', paper: { mode: 'multiply' } });
    expect(b.dualBrushCompositeMode).toBe('subtract');
    // Larger dabs that still land as far away as the file says.
    const dual = b.dualBrushConfig!;
    expect(dual.dynamics!.scatter * dual.sizeRatio!).toBeCloseTo(4.2);
    expect(b.textureDensity).toBeUndefined();
    const back = parseInkbFile(serializeInkbBrush(b).slice().buffer as ArrayBuffer);
    expect(back.dualBrushConfig?.paper).toMatchObject({ mode: 'multiply' });
    expect(back.dualBrushConfig?.paperTexture).toBeTruthy();
    expect(first({ texture }).dualBrushConfig?.compositeMode).toBe('height-photoshop');
  });

  it('refuses other files', () => {
    expect(() => parseMokoBrushes(new Uint8Array([1, 2, 3]))).toThrow('not a Moko brush file');
    expect(() => parseMokoBrushes(pack([], 'other'))).toThrow('not a Moko brush file');
  });
});
