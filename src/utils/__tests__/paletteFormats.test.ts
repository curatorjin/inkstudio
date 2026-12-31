import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { isPaletteFileName, parsePalettes } from '../paletteFormats';

const u16 = (v: number) => [(v >> 8) & 255, v & 255];
const u32 = (v: number) => [...u16(v >>> 16), ...u16(v & 0xffff)];
const f32 = (v: number) => [...new Uint8Array(new Uint32Array(new Float32Array([v]).buffer).reverse().buffer)].reverse();
const text = (s: string) => [...s].flatMap((c) => u16(c.charCodeAt(0)));

function read(name: string, bytes: number[] | Uint8Array, max = 512) {
  const result = parsePalettes(Uint8Array.from(bytes), name, 'Fallback', max);
  if (!result.ok) throw new Error(result.error);
  return result.palettes;
}
const colors = (name: string, bytes: number[] | Uint8Array) => read(name, bytes)[0].swatches;

describe('parsePalettes', () => {
  it('reads Photoshop swatches with names', () => {
    const color = [...u16(0), ...u16(0xffff), ...u16(0x8080), ...u16(0), ...u16(0)];
    const bytes = [...u16(1), ...u16(1), ...color, ...u16(2), ...u16(1), ...color, ...u32(4), ...text('Sun\0')];
    expect(colors('a.aco', bytes)).toEqual([{ hex: '#ff8000', name: 'Sun' }]);
  });

  it('reads Adobe swatch exchange files', () => {
    const block = [...u16(4), ...text('Sky\0'), ...strToU8('RGB '), ...f32(0), ...f32(0.5), ...f32(1), ...u16(0)];
    const bytes = [...strToU8('ASEF'), ...u16(1), ...u16(0), ...u32(1), ...u16(1), ...u32(block.length), ...block];
    expect(colors('a.ase', bytes)).toEqual([{ hex: '#0080ff', name: 'Sky' }]);
  });

  it('reads GIMP palettes', () => {
    const [palette] = read('a.gpl', strToU8('GIMP Palette\nName: Forest\nColumns: 4\n# note\n 10 200  30\tLeaf\n0 0 0\n'));
    expect(palette).toEqual({ name: 'Forest', swatches: [{ hex: '#0ac81e', name: 'Leaf' }, { hex: '#000000' }] });
  });

  it('reads color tables and only their used part', () => {
    const table = Array.from({ length: 768 }, (_, i) => (i < 6 ? 255 : 0));
    expect(colors('a.act', [...table, ...u16(2), ...u16(0)])).toHaveLength(2);
    expect(() => read('a.act', [1, 2, 3])).toThrow('not a Photoshop color table');
  });

  it('reads Procreate swatches', () => {
    const json = JSON.stringify([{ name: 'Skin', swatches: [{ hue: 0, saturation: 1, brightness: 1, alpha: 1, colorSpace: 0 }, null] }]);
    expect(read('a.swatches', zipSync({ 'Swatches.json': strToU8(json) }))).toEqual([
      { name: 'Skin', swatches: [{ hex: '#ff0000' }] },
    ]);
  });

  // The parser needs the XML reader of a browser, which the test runner does not have.
  it.skipIf(typeof DOMParser === 'undefined')('reads Krita palettes', () => {
    const xml =
      '<ColorSet version="1.0" name="Ink" columns="2"><ColorSetEntry name="Red" id="1" bitdepth="U8" spot="false">' +
      '<sRGB r="1" g="0" b="0"/><Position column="0" row="0"/></ColorSetEntry></ColorSet>';
    expect(read('a.kpl', zipSync({ mimetype: strToU8('krita/x-colorset'), 'colorset.xml': strToU8(xml) }))).toEqual([
      { name: 'Ink', swatches: [{ hex: '#ff0000', name: 'Red' }] },
    ]);
  });

  it('splits large palettes and refuses broken ones', () => {
    const gpl = strToU8(`GIMP Palette\nName: Big\n${'1 2 3\n'.repeat(5)}`);
    expect(read('a.gpl', gpl, 2).map((p) => [p.name, p.swatches.length])).toEqual([['Big 1', 2], ['Big 2', 2], ['Big 3', 1]]);
    for (const ext of ['aco', 'ase', 'gpl', 'kpl', 'swatches']) {
      expect(parsePalettes(Uint8Array.from([7, 7, 7]), `a.${ext}`, 'x', 9).ok).toBe(false);
      expect(isPaletteFileName(`A.${ext.toUpperCase()}`)).toBe(true);
    }
  });
});
