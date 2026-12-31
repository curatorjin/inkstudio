import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { encodePngRgba } from '../kritaFile';
import { importBrushPack, isBrushPackFileName } from '../inkbBrushFormat';
import { parseProcreateFile } from '../procreateParser';
import { readBinaryPlist } from '../procreateFile';
import { sanitizeProcreateSpec } from '../procreateSpec';

class Uid {
  constructor(readonly index: number) {}
}
type Item = null | boolean | number | string | Uid | Item[] | { [key: string]: Item };

/** Writes a binary property list, enough of it for brush settings. */
function plist(root: Item): Uint8Array {
  const objects: number[][] = [];
  const u16 = (v: number) => [v >> 8, v & 255];
  const sized = (kind: number, n: number) => (n < 15 ? [(kind << 4) | n] : [(kind << 4) | 15, 0x11, ...u16(n)]);
  const add = (v: Item): number => {
    const at = objects.push([]) - 1;
    if (v === null) objects[at] = [0];
    else if (typeof v === 'boolean') objects[at] = [v ? 9 : 8];
    else if (typeof v === 'number') {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setFloat64(0, v);
      objects[at] = [0x23, ...b];
    } else if (typeof v === 'string') objects[at] = [...sized(5, v.length), ...strToU8(v, true)];
    else if (v instanceof Uid) objects[at] = [0x81, ...u16(v.index)];
    else if (Array.isArray(v)) objects[at] = [...sized(0xa, v.length), ...v.map(add).flatMap(u16)];
    else {
      const keys = Object.keys(v).map(add);
      objects[at] = [...sized(0xd, keys.length), ...keys.flatMap(u16), ...Object.values(v).map(add).flatMap(u16)];
    }
    return at;
  };
  add(root);
  const out = [...strToU8('bplist00', true)];
  const offsets = objects.map((o) => out.push(...o) - o.length);
  const table = out.length;
  out.push(...offsets.flatMap(u16));
  const u64 = (v: number) => [0, 0, 0, 0, 0, 0, ...u16(v)];
  out.push(0, 0, 0, 0, 0, 0, 2, 2, ...u64(objects.length), ...u64(0), ...u64(table));
  return Uint8Array.from(out);
}

const archive = (settings: { [key: string]: Item }): Uint8Array => {
  const objects: Item[] = ['$null', {}];
  const root: { [key: string]: Item } = {};
  for (const [k, v] of Object.entries(settings)) {
    if (typeof v === 'string' || (v && typeof v === 'object')) root[k] = new Uid(objects.push(v) - 1);
    else root[k] = v;
  }
  objects[1] = root;
  return plist({ $archiver: 'NSKeyedArchiver', $version: 100000, $objects: objects, $top: { root: new Uid(1) } });
};

const png = (side: number): Uint8Array =>
  encodePngRgba({ width: side, height: side, data: new Uint8Array(side * side * 4).fill(255) });

const SETTINGS = {
  name: 'Test Ink',
  plotSpacing: 0.05,
  paintSize: 0.5,
  minSize: 0,
  maxSize: 0.4,
  dynamicsGlazedFlow: 0.8,
  dynamicsPressureSize: 0.7,
  dynamicsPressureOpacityTransfer: 1,
  textureApplication: 1,
  textureScale: 0.5,
  shapeCount: 0.25,
  shapeScatter: 0.4,
  pencilTaperStartLength: 0.2,
  pencilTaperSize: 1,
  taperVersion: 1,
};

const folder = (id: string, settings: { [key: string]: Item }, files: Record<string, Uint8Array> = {}) =>
  Object.fromEntries(
    Object.entries({ 'Brush.archive': archive(settings), ...files }).map(([k, v]) => [`${id}${k}`, v])
  );

describe('Procreate brushes', () => {
  it('reads settings, tip and grain of one brush', async () => {
    const file = zipSync(folder('', SETTINGS, { 'Shape.png': png(8), 'Grain.png': png(16) }));
    const [group] = await parseProcreateFile(file, 'My_Pen.brush');
    const [brush] = group.brushes;
    expect(brush).toMatchObject({ name: 'Test Ink', flow: 0.8, usePressure: true });
    expect(brush.spacing).toBeCloseTo(0.05 * Math.SQRT2);
    expect(brush.procreate).toMatchObject({
      shape: { count: 4, scatter: 0.4 },
      grain: { texturized: true, scale: 0.5 },
      taper: { start: 0.2, size: 1 },
      pressureSize: { amount: 0.7 },
      pressureOpacity: { amount: 1 },
    });
    expect(brush.procreate?.shape.image).toMatch(/^data:image\/png/);
    expect(brush.importWarnings).toBeUndefined();
  });

  it('keeps the order of a set, reads pairs and survives a broken brush', async () => {
    const file = zipSync({
      'brushset.plist': plist({ name: 'My Set', brushes: ['B', 'A', 'C'] }),
      ...folder('A/', { ...SETTINGS, name: 'Second' }),
      ...folder('B/', { ...SETTINGS, name: 'First', dualBlendMode: 1 }),
      ...folder('B/Sub01/', { ...SETTINGS, maxSize: 0.2 }),
      'C/Brush.archive': strToU8('not a plist'),
    });
    const [group] = await parseProcreateFile(file, 'x.brushset');
    expect(group.groupName).toBe('My Set');
    expect(group.brushes.map((b) => b.name)).toEqual(['First', 'Second']);
    expect(group.skippedCount).toBe(1);
    expect(group.brushes[0].procreate?.dual).toMatchObject({ mode: 'multiply', size: 0.5 });
  });

  it('warns about what is missing in the file', async () => {
    const settings = { ...SETTINGS, bundledShapePath: 'Oil-Paint.png', bundledGrainPath: 'Brush-Preset-Canvas.png', dynamicsMix: 0.5 };
    const [group] = await parseProcreateFile(zipSync(folder('', settings)), 'a.brush');
    expect(group.brushes[0].importWarnings).toHaveLength(3);
    expect(group.brushes[0].importWarnings?.join()).toMatch(/Oil Paint.*Canvas/);
  });

  it('refuses damaged files', async () => {
    await expect(parseProcreateFile(strToU8('hello'), 'a.brush')).rejects.toThrow('damaged');
    expect(() => readBinaryPlist(strToU8(`bplist00${'x'.repeat(60)}`))).toThrow();
  });

  it('cleans settings that come from other files', () => {
    const clean = sanitizeProcreateSpec(
      { shape: { image: 'http://x', count: 900 }, blendMode: '<b>', jitterSize: NaN, dual: { brush: { dual: { brush: {} } } } },
      (v) => (typeof v === 'string' && v.startsWith('data:') ? v : undefined)
    );
    expect(clean).toMatchObject({ shape: { image: '', count: 16 }, blendMode: 'normal', jitterSize: 0 });
    expect(clean?.dual?.brush.dual).toBeUndefined();
    expect(sanitizeProcreateSpec(undefined, () => undefined)).toBeUndefined();
  });

  it('is taken for a brush pack', () => {
    expect(isBrushPackFileName('a.brush') && isBrushPackFileName('B.BRUSHSET')).toBe(true);
    expect(importBrushPack).toBeTypeOf('function');
  });

  it('hands the brushes of a set over while reading and keeps what it gets back', async () => {
    const file = zipSync({
      ...folder('A/', SETTINGS, { 'Shape.png': png(8) }),
      ...folder('B/', { ...SETTINGS, name: 'Second' }, { 'Shape.png': png(8) }),
    });
    const seen: string[] = [];
    const [group] = await parseProcreateFile(file, 'x.brushset', async (brushes) => {
      seen.push(...brushes.filter((b) => b.procreate?.shape.image).map((b) => b.name));
      return brushes.map((b) => ({ ...b, procreate: undefined }));
    });
    expect(seen.sort()).toEqual(['Second', 'Test Ink']);
    expect(group.brushes.map((b) => b.procreate)).toEqual([undefined, undefined]);
  });
});
