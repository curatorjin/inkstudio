/** Palettes of other programs: Photoshop, Adobe, GIMP, Krita and Procreate. */
import { strFromU8, unzipSync } from 'fflate';

export interface ImportedPalette {
  name: string;
  swatches: Array<{ hex: string; name?: string }>;
}

export type ParsePalettesResult = { ok: true; palettes: ImportedPalette[] } | { ok: false; error: string };

export const PALETTE_EXTENSIONS = ['.swatches', '.aco', '.ase', '.gpl', '.kpl', '.act'] as const;

const MAX_BYTES = 32 * 1024 * 1024;
const DAMAGED = 'The palette file is damaged or incomplete.';

export function isPaletteFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return PALETTE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

type Rgb = [number, number, number];

const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const toHex = (rgb: Rgb) =>
  `#${rgb.map((v) => Math.round(clamp(v) * 255).toString(16).padStart(2, '0')).join('')}`;
const gamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

function hsbToRgb(h: number, s: number, b: number): Rgb {
  const part = (n: number) => {
    const k = (n + clamp(h) * 6) % 6;
    return clamp(b) * (1 - clamp(s) * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [part(5), part(3), part(1)];
}

const cmykToRgb = (c: number, m: number, y: number, k: number): Rgb =>
  [c, m, y].map((ink) => (1 - clamp(ink)) * (1 - clamp(k))) as Rgb;

/** XYZ with the white of D50 */
const xyzToRgb = (x: number, y: number, z: number): Rgb => [
  gamma(clamp(3.133856 * x - 1.616867 * y - 0.490615 * z)),
  gamma(clamp(-0.978768 * x + 1.916142 * y + 0.033454 * z)),
  gamma(clamp(0.071945 * x - 0.228991 * y + 1.405243 * z)),
];

function labToRgb(l: number, a: number, b: number): Rgb {
  const fy = (l + 16) / 116;
  const f = (t: number) => (t > 6 / 29 ? t ** 3 : (t - 4 / 29) * 3 * (6 / 29) ** 2);
  return xyzToRgb(0.96422 * f(fy + a / 500), f(fy), 0.82521 * f(fy - b / 200));
}

function displayP3ToRgb(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map((v) => linear(clamp(v)));
  return [
    gamma(clamp(1.224940 * r - 0.224940 * g)),
    gamma(clamp(-0.042057 * r + 1.042057 * g)),
    gamma(clamp(-0.019638 * r - 0.078636 * g + 1.098274 * b)),
  ];
}

const cleanName = (name: string | null | undefined) =>
  Array.from(name ?? '')
    .filter((c) => c >= ' ' && c !== '\x7f')
    .join('')
    .trim()
    .slice(0, 48);

const swatch = (rgb: Rgb, name?: string | null) => {
  const clean = cleanName(name);
  return clean ? { hex: toHex(rgb), name: clean } : { hex: toHex(rgb) };
};

function utf16be(view: DataView, at: number, units: number): string {
  let text = '';
  for (let i = 0; i < units; i += 1) {
    const code = view.getUint16(at + i * 2);
    if (code !== 0) text += String.fromCharCode(code);
  }
  return text;
}

/** Photoshop color table: 256 colors, and sometimes how many of them are used. */
function parseAct(bytes: Uint8Array): ImportedPalette['swatches'] | null {
  if (bytes.length !== 768 && bytes.length !== 772) return null;
  const count = bytes.length === 772 ? (bytes[768] << 8) | bytes[769] : 256;
  const used = count > 0 && count <= 256 ? count : 256;
  const swatches = Array.from({ length: used }, (_, i) =>
    swatch([bytes[i * 3] / 255, bytes[i * 3 + 1] / 255, bytes[i * 3 + 2] / 255])
  );
  // Unused places at the end are black.
  if (bytes.length === 768) {
    let end = swatches.length;
    while (end > 1 && swatches[end - 1].hex === '#000000' && swatches[end - 2].hex === '#000000') end--;
    swatches.length = end;
  }
  return swatches;
}

/** Photoshop swatches: the same list twice, the second time with names. */
function parseAco(view: DataView): ImportedPalette['swatches'] | null {
  let at = 0;
  let best: ImportedPalette['swatches'] | null = null;
  while (at + 4 <= view.byteLength) {
    const version = view.getUint16(at);
    const count = view.getUint16(at + 2);
    if (version !== 1 && version !== 2) break;
    at += 4;
    const list: ImportedPalette['swatches'] = [];
    for (let i = 0; i < count; i += 1) {
      if (at + 10 > view.byteLength) return best ?? (list.length > 0 ? list : null);
      const space = view.getUint16(at);
      const [a, b, c, d] = [2, 4, 6, 8].map((o) => view.getUint16(at + o));
      const [sb, sc] = [view.getInt16(at + 4), view.getInt16(at + 6)];
      at += 10;
      let name = '';
      if (version === 2) {
        if (at + 4 > view.byteLength) return best ?? list;
        const units = view.getUint32(at);
        at += 4;
        if (at + units * 2 > view.byteLength) return best ?? list;
        name = utf16be(view, at, units);
        at += units * 2;
      }
      const max = 65535;
      let rgb: Rgb | null = null;
      if (space === 0) rgb = [a / max, b / max, c / max];
      else if (space === 1) rgb = hsbToRgb(a / max, b / max, c / max);
      else if (space === 2) rgb = cmykToRgb(1 - a / max, 1 - b / max, 1 - c / max, 1 - d / max);
      else if (space === 7) rgb = labToRgb(a / 100, sb / 100, sc / 100);
      else if (space === 8) rgb = [1 - a / 10000, 1 - a / 10000, 1 - a / 10000];
      else if (space === 9) rgb = cmykToRgb(a / 10000, b / 10000, c / 10000, d / 10000);
      // Colors of printed catalogs have only a number.
      if (rgb) list.push(swatch(rgb, name));
    }
    if (list.length > 0) best = list;
  }
  return best;
}

/** Adobe Swatch Exchange */
function parseAse(view: DataView, fallback: string): ImportedPalette[] | null {
  const palettes: ImportedPalette[] = [];
  const loose: ImportedPalette = { name: fallback, swatches: [] };
  let group: ImportedPalette | null = null;
  let at = 12;
  while (at + 6 <= view.byteLength) {
    const kind = view.getUint16(at);
    const end = at + 6 + view.getUint32(at + 2);
    at += 6;
    if (end > view.byteLength) break;
    if (kind === 0xc002) {
      group = null;
    } else if ((kind === 0xc001 || kind === 1) && at + 2 <= end) {
      const units = view.getUint16(at);
      at += 2;
      if (at + units * 2 > end) break;
      const name = utf16be(view, at, units);
      at += units * 2;
      if (kind === 0xc001) {
        group = { name: cleanName(name) || fallback, swatches: [] };
        palettes.push(group);
      } else if (at + 4 <= end) {
        const model = String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i))).trim().toUpperCase();
        const count = { RGB: 3, LAB: 3, CMYK: 4, GRAY: 1 }[model];
        if (count && at + 4 + count * 4 <= end) {
          const v = Array.from({ length: count }, (_, i) => view.getFloat32(at + 4 + i * 4));
          let rgb: Rgb = [v[0], v[1], v[2]];
          if (model === 'GRAY') rgb = [v[0], v[0], v[0]];
          else if (model === 'CMYK') rgb = cmykToRgb(v[0], v[1], v[2], v[3]);
          else if (model === 'LAB') rgb = labToRgb(v[0] * 100, v[1], v[2]);
          (group ?? loose).swatches.push(swatch(rgb, name));
        }
      }
    }
    at = end;
  }
  if (loose.swatches.length > 0) palettes.unshift(loose);
  return palettes.length > 0 ? palettes : null;
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** GIMP palette */
function parseGpl(text: string, fallback: string): ImportedPalette | null {
  const palette: ImportedPalette = { name: fallback, swatches: [] };
  let withAlpha = false;
  for (const raw of text.split(/\r\n?|\n/).slice(1)) {
    const line = raw.trim();
    const field = /^(name|columns|channels)\s*:\s*(.*)$/i.exec(line);
    if (field) {
      if (field[1].toLowerCase() === 'name') palette.name = cleanName(field[2]) || fallback;
      if (field[1].toLowerCase() === 'channels') withAlpha = /rgba/i.test(field[2]);
      continue;
    }
    const color = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s+(.*))?$/.exec(line);
    if (!color) continue;
    const name = withAlpha ? color[4]?.replace(/^\d{1,3}\s*/, '') : color[4];
    const known = name && !/^untitled$/i.test(name.trim()) ? name : undefined;
    palette.swatches.push(swatch([+color[1] / 255, +color[2] / 255, +color[3] / 255], known));
  }
  return palette.swatches.length > 0 ? palette : null;
}

/** Krita palette: XML in a zip */
function parseKpl(xml: string, fallback: string): ImportedPalette[] | null {
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  if (!/^colorset$/i.test(root.localName)) return null;
  const title = cleanName(root.getAttribute('name')) || fallback;
  const read = (entry: Element) => {
    const color = Array.from(entry.children).find((c) => !/^position$/i.test(c.localName));
    if (!color) return [];
    const get = (...names: string[]) => {
      const value = names.map((n) => color.getAttribute(n)).find((v) => v !== null);
      return Number.parseFloat((value ?? '0').replace(',', '.'));
    };
    const name = entry.getAttribute('name');
    const kind = color.localName.toLowerCase();
    if (kind === 'rgb' || kind === 'srgb') {
      const rgb: Rgb = [get('r'), get('g'), get('b')];
      const light = /linear|g10|scrgb/i.test(color.getAttribute('space') ?? '');
      return [swatch(light ? (rgb.map((v) => gamma(clamp(v))) as Rgb) : rgb, name)];
    }
    if (kind === 'cmyk') return [swatch(cmykToRgb(get('c'), get('m'), get('y'), get('k')), name)];
    if (kind === 'gray') return [swatch([get('g'), get('g'), get('g')], name)];
    if (kind === 'xyz') return [swatch(xyzToRgb(get('x', 'X'), get('y', 'Y'), get('z', 'Z')), name)];
    if (kind === 'lab') {
      const [l, a, b] = [get('L', 'l'), get('a'), get('b')];
      // Whole numbers are saved as parts of their range.
      const parts = [l, a, b].every((v) => v >= 0 && v <= 1);
      return [swatch(parts ? labToRgb(l * 100, a * 255 - 128, b * 255 - 128) : labToRgb(l, a, b), name)];
    }
    return [];
  };
  const isEntry = (e: Element) => /^colorsetentry$/i.test(e.localName);
  const children = Array.from(root.children);
  const groups = children.filter((e) => /^group$/i.test(e.localName));
  const palettes = [
    { name: title, swatches: children.filter(isEntry).flatMap(read) },
    ...groups.map((group) => ({
      name: cleanName(group.getAttribute('name')) || title,
      swatches: Array.from(group.children).filter(isEntry).flatMap(read),
    })),
  ].filter((p) => p.swatches.length > 0);
  return palettes.length > 0 ? palettes : null;
}

/** Procreate palettes: JSON in a zip */
function parseSwatches(json: unknown, fallback: string): ImportedPalette[] | null {
  const palettes: ImportedPalette[] = [];
  for (const item of Array.isArray(json) ? json : [json]) {
    if (typeof item !== 'object' || item === null) continue;
    const { name, swatches } = item as { name?: unknown; swatches?: unknown };
    if (!Array.isArray(swatches)) continue;
    const list = swatches.flatMap((entry) => {
      // Empty places are null.
      if (typeof entry !== 'object' || entry === null) return [];
      const e = entry as Record<string, unknown>;
      if (![e.hue, e.saturation, e.brightness].every((v) => typeof v === 'number')) return [];
      const rgb = hsbToRgb(e.hue as number, e.saturation as number, e.brightness as number);
      const title = typeof e.name === 'string' ? e.name : undefined;
      return [swatch(e.colorSpace === 1 ? displayP3ToRgb(rgb) : rgb, title)];
    });
    if (list.length > 0) palettes.push({ name: cleanName(typeof name === 'string' ? name : '') || fallback, swatches: list });
  }
  return palettes.length > 0 ? palettes : null;
}

function readPalettes(bytes: Uint8Array, lower: string, fallback: string): ImportedPalette[] | null | string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const one = (swatches: ImportedPalette['swatches'] | null) =>
    swatches && swatches.length > 0 ? [{ name: fallback, swatches }] : null;
  const starts = (text: string) => strFromU8(bytes.subarray(0, text.length), true) === text;

  if (starts('ASEF')) return parseAse(view, fallback);
  if (lower.endsWith('.ase') && bytes.length > 128 && view.getUint16(4, true) === 0xa5e0) {
    return 'This .ase file is an Aseprite picture, not a palette. Ink Studio does not open Aseprite pictures.';
  }
  if (starts('PK')) {
    const wanted = /(^|\/)(swatches\.json|colorset\.xml)$/i;
    const files = unzipSync(bytes, { filter: (f) => wanted.test(f.name) && f.originalSize <= MAX_BYTES });
    const [name, data] = Object.entries(files)[0] ?? [];
    if (!name || !data) return null;
    const text = strFromU8(data);
    return /json$/i.test(name) ? parseSwatches(JSON.parse(text), fallback) : parseKpl(text, fallback);
  }
  if (starts('GIMP Palette') || starts('\xef\xbb\xbfGIMP Palette')) {
    const palette = parseGpl(decodeText(bytes), fallback);
    return palette && [palette];
  }
  if (lower.endsWith('.act')) {
    return one(parseAct(bytes)) ?? 'This .act file is not a Photoshop color table.';
  }
  if (lower.endsWith('.aco')) return one(parseAco(view));
  return null;
}

/** Reads all palettes of a file. Big ones are split into parts of at most `max` colors. */
export function parsePalettes(bytes: Uint8Array, filename: string, fallback: string, max: number): ParsePalettesResult {
  if (bytes.length === 0) return { ok: false, error: 'Color set file is empty.' };
  if (bytes.length > MAX_BYTES) return { ok: false, error: 'The palette file is too large.' };
  let found: ImportedPalette[] | null | string;
  try {
    found = readPalettes(bytes, filename.trim().toLowerCase(), fallback);
  } catch {
    found = null;
  }
  if (typeof found === 'string') return { ok: false, error: found };
  if (!found) return { ok: false, error: DAMAGED };
  const palettes = found.flatMap(({ name, swatches }) => {
    const parts = Math.ceil(swatches.length / max);
    return Array.from({ length: parts }, (_, i) => ({
      name: parts > 1 ? `${name.slice(0, 40)} ${i + 1}` : name,
      swatches: swatches.slice(i * max, (i + 1) * max),
    }));
  });
  return { ok: true, palettes };
}
