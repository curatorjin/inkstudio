/**
 * Reads the containers Krita keeps brushes in: presets (`.kpp`, a PNG with settings inside),
 * bundles (`.bundle`, a zip), GIMP tips (`.gbr`, `.gih`) and patterns (`.pat`). What the settings
 * mean is decided in `kritaParser.ts`.
 */
import { strFromU8, unzipSync, unzlibSync, zlibSync } from 'fflate';
import { pngChunk } from './abrParser';

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface TipFile {
  name: string;
  /** Distance between dabs as a share of the tip, `undefined` when the file has none. */
  spacing?: number;
  images: RgbaImage[];
  /** The tip carries color (or lightness) instead of a plain mask. */
  colored: boolean;
  /** How a pipe picks its image, outermost dimension first. */
  pipe: Array<{ rank: number; mode: string }>;
}

const MAX_SIDE = 16384;
const MAX_PIXELS = 64 * 1024 * 1024;
/** Unpacked size a bundle may reach. */
const MAX_UNPACKED = 1024 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function checkSize(width: number, height: number): void {
  if (width <= 0 || height <= 0 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error('wrong image size in the brush file');
  }
}

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

export const isPng = (bytes: Uint8Array): boolean =>
  bytes.length > 33 && PNG_SIGNATURE.every((v, i) => bytes[i] === v);

function* pngChunks(bytes: Uint8Array): Generator<{ type: string; body: Uint8Array }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    if (length > bytes.length - at - 12) return;
    yield {
      type: strFromU8(bytes.subarray(at + 4, at + 8), true),
      body: bytes.subarray(at + 8, at + 8 + length),
    };
    at += length + 12;
  }
}

/** Text notes of a PNG by key. */
export function readPngTexts(bytes: Uint8Array): Map<string, string> {
  const texts = new Map<string, string>();
  for (const { type, body } of pngChunks(bytes)) {
    if (type !== 'tEXt' && type !== 'zTXt' && type !== 'iTXt') continue;
    const end = body.indexOf(0);
    if (end < 0) continue;
    const key = strFromU8(body.subarray(0, end), true);
    let rest = body.subarray(end + 1);
    try {
      if (type === 'tEXt') texts.set(key, strFromU8(rest, true));
      else if (type === 'zTXt') texts.set(key, strFromU8(unzlibSync(rest.subarray(1)), true));
      else {
        const packed = rest[0] === 1;
        rest = rest.subarray(2);
        for (let i = 0; i < 2; i++) rest = rest.subarray(rest.indexOf(0) + 1);
        texts.set(key, strFromU8(packed ? unzlibSync(rest) : rest));
      }
    } catch {
      // A broken note must not cost the picture.
    }
  }
  return texts;
}

const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

/** Decodes any PNG to straight RGBA without the rounding a canvas would add. */
export function decodePngRgba(bytes: Uint8Array): RgbaImage {
  if (!isPng(bytes)) throw new Error('not a PNG picture');
  let head: DataView | undefined;
  let palette = new Uint8Array(0);
  let clear = new Uint8Array(0);
  const packed: Uint8Array[] = [];
  for (const { type, body } of pngChunks(bytes)) {
    if (type === 'IHDR') head = new DataView(body.buffer, body.byteOffset, body.byteLength);
    else if (type === 'PLTE') palette = body.slice();
    else if (type === 'tRNS') clear = body.slice();
    else if (type === 'IDAT') packed.push(body);
  }
  if (!head || head.byteLength < 13) throw new Error('not a PNG picture');
  const width = head.getUint32(0);
  const height = head.getUint32(4);
  checkSize(width, height);
  const depth = head.getUint8(8);
  const color = head.getUint8(9);
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color];
  if (!channels) throw new Error('unknown PNG color type');
  const joined = new Uint8Array(packed.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of packed) {
    joined.set(p, at);
    at += p.length;
  }
  const raw = unzlibSync(joined);
  const data = new Uint8Array(width * height * 4);
  const bits = channels * depth;
  const step = Math.max(1, bits >> 3);
  const full = (1 << Math.min(depth, 8)) - 1;
  const clearAt = (i: number) => (clear.length > i * 2 + 1 ? (clear[i * 2] << 8) | clear[i * 2 + 1] : -1);
  let from = 0;
  const pass = (x0: number, y0: number, dx: number, dy: number): void => {
    const w = Math.ceil((width - x0) / dx);
    const h = Math.ceil((height - y0) / dy);
    if (w <= 0 || h <= 0) return;
    const stride = Math.ceil((w * bits) / 8);
    let above = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      const filter = raw[from++];
      const line = raw.slice(from, from + stride);
      from += stride;
      if (line.length < stride) throw new Error('the PNG picture is cut off');
      for (let i = 0; i < stride; i++) {
        const a = i >= step ? line[i - step] : 0;
        const b = above[i];
        const c = i >= step ? above[i - step] : 0;
        if (filter === 1) line[i] += a;
        else if (filter === 2) line[i] += b;
        else if (filter === 3) line[i] += (a + b) >> 1;
        else if (filter === 4) {
          const p = a + b - c;
          const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
          line[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
      }
      above = line;
      /** Sample `i` of the row at its own depth. */
      const sample = (i: number): number => {
        if (depth === 8) return line[i];
        if (depth === 16) return (line[i * 2] << 8) | line[i * 2 + 1];
        return (line[(i * depth) >> 3] >> (8 - depth - ((i * depth) & 7))) & full;
      };
      const byte = (v: number) => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / full));
      for (let x = 0; x < w; x++) {
        const to = ((y0 + y * dy) * width + x0 + x * dx) * 4;
        const i = x * channels;
        if (color === 3) {
          const index = sample(i);
          for (let k = 0; k < 3; k++) data[to + k] = palette[index * 3 + k] ?? 0;
          data[to + 3] = clear[index] ?? 255;
        } else if (channels <= 2) {
          const v = sample(i);
          data[to] = data[to + 1] = data[to + 2] = byte(v);
          data[to + 3] = channels === 2 ? byte(sample(i + 1)) : v === clearAt(0) ? 0 : 255;
        } else {
          const [r, g, b] = [sample(i), sample(i + 1), sample(i + 2)];
          data[to] = byte(r);
          data[to + 1] = byte(g);
          data[to + 2] = byte(b);
          data[to + 3] =
            channels === 4
              ? byte(sample(i + 3))
              : r === clearAt(0) && g === clearAt(1) && b === clearAt(2)
                ? 0
                : 255;
        }
      }
    }
  };
  if (head.getUint8(12) === 1) for (const [x, y, dx, dy] of ADAM7) pass(x, y, dx, dy);
  else pass(0, 0, 1, 1);
  return { width, height, data };
}

/** PNG of a picture, gray without alpha when nothing more is needed. */
export function encodePngRgba({ width, height, data }: RgbaImage): Uint8Array {
  const gray = isGray(data) && !hasAlpha(data);
  const channels = gray ? 1 : 4;
  const raw = new Uint8Array((width * channels + 1) * height);
  for (let y = 0; y < height; y++) {
    const to = y * (width * channels + 1) + 1;
    if (gray) for (let x = 0; x < width; x++) raw[to + x] = data[(y * width + x) * 4];
    else raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), to);
  }
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, gray ? 0 : 6], 8);
  const parts = [
    Uint8Array.from(PNG_SIGNATURE),
    pngChunk('IHDR', head),
    pngChunk('IDAT', zlibSync(raw, { level: 4 })),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function hasAlpha(data: Uint8Array): boolean {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  return false;
}
export function isGray(data: Uint8Array): boolean {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// GIMP tips and patterns
// ---------------------------------------------------------------------------

const utf8 = (bytes: Uint8Array): string => strFromU8(bytes).replace(/\0.*$/s, '').trim();

function readGbrAt(bytes: Uint8Array, at: number): { tip: TipFile; end: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, bytes.byteLength - at);
  if (view.byteLength < 20) throw new Error('the GIMP brush is cut off');
  const headerSize = view.getUint32(0);
  const version = view.getUint32(4);
  const width = view.getUint32(8);
  const height = view.getUint32(12);
  const depth = view.getUint32(16);
  checkSize(width, height);
  let spacing = 0.25;
  let nameAt = 20;
  if (version > 1) {
    if (view.byteLength < 28 || view.getUint32(20) !== 0x47494d50) throw new Error('not a GIMP brush');
    const percent = view.getUint32(24);
    if (percent > 1000) throw new Error('wrong spacing in the GIMP brush');
    spacing = percent / 100;
    nameAt = 28;
  }
  if (headerSize < nameAt || (depth !== 1 && depth !== 4)) throw new Error('not a GIMP brush');
  const start = at + headerSize;
  const end = start + width * height * depth;
  if (end > bytes.length) throw new Error('the GIMP brush is cut off');
  const data = new Uint8Array(width * height * 4);
  if (depth === 4) data.set(bytes.subarray(start, end));
  else {
    // Coverage; Krita keeps masks as dark paint on white.
    for (let i = 0; i < width * height; i++) data.fill(255 - bytes[start + i], i * 4, i * 4 + 3);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
  }
  const tip: TipFile = {
    name: utf8(bytes.subarray(at + nameAt, start)),
    spacing,
    images: [{ width, height, data }],
    colored: depth === 4 && !isGray(data),
    pipe: [],
  };
  return { tip, end };
}

export const readGbr = (bytes: Uint8Array): TipFile => readGbrAt(bytes, 0).tip;

const PIPE_MODES = ['incremental', 'angular', 'random', 'pressure', 'xtilt', 'ytilt', 'velocity'];

export function readGih(bytes: Uint8Array): TipFile {
  const first = bytes.indexOf(10);
  const second = bytes.indexOf(10, first + 1);
  if (first < 0 || second < 0 || second > 4096) throw new Error('not a GIMP brush pipe');
  const line = utf8(bytes.subarray(first + 1, second));
  const count = parseInt(line, 10);
  if (!(count > 0)) throw new Error('not a GIMP brush pipe');
  const params = new Map<string, string>();
  for (const pair of line.split(/\s+/).slice(1)) {
    const [key, value] = pair.split(':');
    if (value !== undefined) params.set(key, value);
  }
  const images: RgbaImage[] = [];
  let spacing: number | undefined;
  let colored = false;
  for (let at = second + 1; images.length < count && at < bytes.length; ) {
    const { tip, end } = readGbrAt(bytes, at);
    images.push(...tip.images);
    colored ||= tip.colored;
    spacing = tip.spacing;
    at = end;
  }
  if (images.length === 0) throw new Error('not a GIMP brush pipe');
  const dim = Math.max(1, Math.min(4, parseInt(params.get('dim') ?? '1', 10) || 1));
  const pipe = Array.from({ length: dim }, (_, i) => {
    const mode = params.get(`sel${i}`) ?? '';
    return {
      rank: Math.max(0, parseInt(params.get(`rank${i}`) ?? '0', 10) || 0),
      mode: PIPE_MODES.includes(mode) ? mode : 'constant',
    };
  });
  return { name: utf8(bytes.subarray(0, first)), spacing, images, colored, pipe };
}

export function readPat(bytes: Uint8Array): RgbaImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 24 || view.getUint32(20) !== 0x47504154) throw new Error('not a GIMP pattern');
  const start = view.getUint32(0);
  const width = view.getUint32(8);
  const height = view.getUint32(12);
  const depth = view.getUint32(16);
  checkSize(width, height);
  if (depth < 1 || depth > 4 || start + width * height * depth > bytes.length) {
    throw new Error('the GIMP pattern is cut off');
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const from = start + i * depth;
    for (let k = 0; k < 3; k++) data[i * 4 + k] = bytes[depth < 3 ? from : from + k];
    data[i * 4 + 3] = depth === 2 ? bytes[from + 1] : depth === 4 ? bytes[from + 3] : 255;
  }
  return { width, height, data };
}

// ---------------------------------------------------------------------------
// XML
// ---------------------------------------------------------------------------

export interface XmlElement {
  tag: string;
  attributes: Map<string, string>;
  children: XmlElement[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (text: string): string =>
  text.includes('&')
    ? text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, code: string) => {
        if (code[0] !== '#') return ENTITIES[code] ?? all;
        const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
      })
    : text;

/** Small XML reader: elements, attributes, text and CDATA; no external entities. */
export function parseXml(source: string): XmlElement | null {
  const root: XmlElement = { tag: '', attributes: new Map(), children: [], text: '' };
  const open = [root];
  const token = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    const parent = open[open.length - 1];
    if (m[1] !== undefined) parent.text += m[1];
    else if (m[5] !== undefined) parent.text += unescapeXml(m[5]);
    else if (m[2] !== undefined) {
      if (open.length > 1) open.pop();
    } else if (m[3] !== undefined) {
      const attributes = new Map<string, string>();
      for (const a of m[4].matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        attributes.set(a[1], unescapeXml(a[2] ?? a[3] ?? ''));
      }
      const element: XmlElement = { tag: m[3], attributes, children: [], text: '' };
      parent.children.push(element);
      if (!m[4].endsWith('/')) open.push(element);
    }
  }
  return root.children[0] ?? null;
}

// ---------------------------------------------------------------------------
// Presets and bundles
// ---------------------------------------------------------------------------

export interface KritaPreset {
  name: string;
  paintop: string;
  settings: Map<string, string>;
  /** Tips and patterns saved inside the preset. */
  resources: KritaResource[];
}

export interface KritaResource {
  type: string;
  fileName: string;
  md5?: string;
  bytes: Uint8Array;
}

export function decodeBase64(text: string): Uint8Array {
  const binary = atob(text.replace(/[^A-Za-z0-9+/]/g, ''));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** Settings of an XML list `<param name type>`; byte arrays come out decoded. */
export function readParams(root: XmlElement): Map<string, string> {
  const settings = new Map<string, string>();
  for (const param of root.children) {
    const name = param.attributes.get('name');
    if (param.tag !== 'param' || !name) continue;
    let value = param.text;
    if (param.attributes.get('type') === 'bytearray') {
      try {
        value = strFromU8(decodeBase64(value), true);
      } catch {
        value = '';
      }
    }
    settings.set(name, value);
  }
  return settings;
}

export function readKpp(bytes: Uint8Array, fileName: string): KritaPreset {
  const texts = isPng(bytes) ? readPngTexts(bytes) : new Map<string, string>();
  const source = texts.get('preset');
  if (!source) throw new Error('no Krita settings in the file');
  // Some old presets hold a CDATA block inside another one.
  const root = parseXml(source.replace(/<curve><!\[CDATA\[/g, '<curve>').replace(/\]\]><\/curve>/g, '</curve>'));
  if (!root) throw new Error('no Krita settings in the file');
  const resources: KritaResource[] = [];
  for (const list of root.children.filter((c) => c.tag === 'resources')) {
    for (const item of list.children) {
      if (item.tag !== 'resource' || !item.text) continue;
      try {
        resources.push({
          type: item.attributes.get('type') ?? '',
          fileName: item.attributes.get('filename') ?? '',
          md5: item.attributes.get('md5sum'),
          bytes: decodeBase64(item.text),
        });
      } catch {
        // The brush still works with another tip.
      }
    }
  }
  return {
    name: root.attributes.get('name') || fileName.replace(/^.*[\\/]/, '').replace(/\.kpp$/i, ''),
    paintop: root.attributes.get('paintopid') ?? '',
    settings: readParams(root),
    resources,
  };
}

export interface KritaBundle {
  title: string;
  presets: Array<{ fileName: string; bytes: Uint8Array }>;
  resources: KritaResource[];
}

const folderOf = (path: string): string => path.split('/')[0].toLowerCase();

export function readBundle(bytes: Uint8Array): KritaBundle {
  let total = 0;
  const files = unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      const wanted =
        !name.endsWith('/') &&
        (['brushes', 'patterns', 'paintoppresets'].includes(folderOf(name)) || /(^|\/)(meta|manifest)\.xml$/i.test(name));
      if (wanted) total += originalSize;
      if (total > MAX_UNPACKED) throw new Error('the bundle is too big');
      return wanted;
    },
  });
  const bundle: KritaBundle = { title: '', presets: [], resources: [] };
  const md5 = new Map<string, string>();
  const visit = (node: XmlElement | null, see: (n: XmlElement) => void): void => {
    if (!node) return;
    see(node);
    for (const child of node.children) visit(child, see);
  };
  for (const [name, body] of Object.entries(files)) {
    if (/(^|\/)manifest\.xml$/i.test(name)) {
      visit(parseXml(strFromU8(body)), ({ attributes }) => {
        const path = attributes.get('manifest:full-path');
        const sum = attributes.get('manifest:md5sum');
        if (path && sum) md5.set(path, sum);
      });
    } else if (/(^|\/)meta\.xml$/i.test(name)) {
      visit(parseXml(strFromU8(body)), (node) => {
        if (node.tag === 'dc:title' && !bundle.title) bundle.title = node.text.trim();
      });
    }
  }
  for (const [name, body] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const folder = folderOf(name);
    const fileName = name.slice(name.lastIndexOf('/') + 1);
    if (folder === 'paintoppresets') {
      if (/\.kpp$/i.test(name)) bundle.presets.push({ fileName, bytes: body });
    } else if (folder === 'brushes' || folder === 'patterns') {
      bundle.resources.push({ type: folder, fileName, md5: md5.get(name), bytes: body });
    }
  }
  return bundle;
}
