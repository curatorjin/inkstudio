/**
 * Reads the containers inside a Photoshop brush file (`.abr`): descriptors, sampled tips, patterns,
 * preset groups, and the plain records of Photoshop 7 and older. What the values mean is decided in
 * `abrParser.ts`.
 */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export type AbrValue =
  | number
  | string
  | boolean
  | Uint8Array
  | AbrValue[]
  | AbrDescriptor
  | undefined;
export interface AbrDescriptor {
  [key: string]: AbrValue;
}

export interface AbrPattern {
  id: string;
  name: string;
  image: GrayImage;
}

export interface AbrFile {
  brushes: AbrDescriptor[];
  /** Group name of every brush, in the same order. Empty when the file has no groups. */
  groups: string[];
  /** Coverage of the sampled tips: 0 is empty, 255 is solid. */
  tips: Map<string, GrayImage>;
  patterns: Map<string, AbrPattern>;
  skippedCount: number;
  /** Names of the tools of a tool preset file that are not brushes. */
  otherTools?: string[];
}

const MAX_SIDE = 16384;
const MAX_PIXELS = 128 * 1024 * 1024;

class Reader {
  private readonly view: DataView;
  offset = 0;
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  get left(): number {
    return this.bytes.length - this.offset;
  }
  private step(size: number): number {
    if (size < 0 || size > this.left) throw new RangeError('unexpected end of the brush file');
    const at = this.offset;
    this.offset += size;
    return at;
  }
  u8 = (): number => this.view.getUint8(this.step(1));
  i16 = (): number => this.view.getInt16(this.step(2));
  u16 = (): number => this.view.getUint16(this.step(2));
  i32 = (): number => this.view.getInt32(this.step(4));
  u32 = (): number => this.view.getUint32(this.step(4));
  f64 = (): number => this.view.getFloat64(this.step(8));
  skip = (size: number): void => void this.step(size);
  take(size: number): Uint8Array {
    const at = this.step(size);
    return this.bytes.subarray(at, at + size);
  }
  ascii(size: number): string {
    return String.fromCharCode(...this.take(size));
  }
  pascal(): string {
    return this.ascii(this.u8());
  }
  /** UTF-16 text with its length in front. */
  text(): string {
    const length = this.u32();
    if (length * 2 > this.left) throw new RangeError('unexpected end of the brush file');
    let out = '';
    for (let i = 0; i < length; i++) out += String.fromCharCode(this.u16());
    return out.replace(/\0+$/, '');
  }
  /** Descriptor key: a word with its length in front, or four letters after a zero. */
  key(): string {
    const length = this.u32();
    return this.ascii(length || 4);
  }
}

function readDescriptor(r: Reader): AbrDescriptor {
  r.text();
  const out: AbrDescriptor = { _class: r.key() };
  for (let left = r.u32(); left > 0; left--) {
    const key = r.key();
    out[key] = readValue(r);
  }
  return out;
}

function readReference(r: Reader): AbrValue {
  for (let left = r.u32(); left > 0; left--) {
    const type = r.ascii(4);
    if (type === 'name') {
      r.text();
      r.key();
      r.text();
      continue;
    }
    r.text();
    r.key();
    if (type === 'prop') r.key();
    else if (type === 'Enmr') {
      r.key();
      r.key();
    } else if (type === 'rele' || type === 'Idnt' || type === 'indx') r.u32();
  }
  return undefined;
}

function readValue(r: Reader): AbrValue {
  const type = r.ascii(4);
  switch (type) {
    case 'Objc':
    case 'GlbO':
      return readDescriptor(r);
    case 'VlLs': {
      const out: AbrValue[] = [];
      for (let left = r.u32(); left > 0; left--) out.push(readValue(r));
      return out;
    }
    case 'doub':
      return r.f64();
    case 'UntF':
      r.skip(4);
      return r.f64();
    case 'UnFl': {
      r.skip(4);
      const out: AbrValue[] = [];
      for (let left = r.u32(); left > 0; left--) out.push(r.f64());
      return out;
    }
    case 'TEXT':
      return r.text();
    case 'enum':
      r.key();
      return r.key();
    case 'long':
      return r.i32();
    case 'comp':
      return r.i32() * 4294967296 + r.u32();
    case 'bool':
      return r.u8() !== 0;
    case 'type':
    case 'GlbC':
      r.text();
      return r.key();
    case 'alis':
    case 'tdta':
    case 'Pth ':
      return r.take(r.u32());
    case 'obj ':
      return readReference(r);
    default:
      throw new Error(`unknown value "${type}" in the brush file`);
  }
}

/** One 8-bit channel; deeper ones lose their lower bits. */
function readChannel(
  r: Reader,
  width: number,
  height: number,
  depth: number,
  compression: number
): Uint8Array {
  if (width <= 0 || height <= 0 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error('wrong image size in the brush file');
  }
  if (depth !== 8 && depth !== 16) throw new Error(`${depth}-bit images are not supported`);
  const step = depth / 8;
  const stride = width * step;
  const out = new Uint8Array(width * height);
  if (compression === 0) {
    const raw = r.take(stride * height);
    for (let i = 0; i < out.length; i++) out[i] = raw[i * step];
    return out;
  }
  if (compression !== 1) throw new Error('unknown compression in the brush file');
  const lengths = Array.from({ length: height }, r.u16);
  const row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const line = r.take(lengths[y]);
    let at = 0;
    for (let i = 0; i < line.length && at < stride; ) {
      const head = line[i++];
      if (head < 128) {
        const chunk = line.subarray(i, i + Math.min(head + 1, stride - at));
        row.set(chunk, at);
        at += chunk.length;
        i += head + 1;
      } else if (head > 128) {
        row.fill(line[i++] ?? 0, at, Math.min(stride, at + 257 - head));
        at += 257 - head;
      }
    }
    row.fill(0, Math.min(at, stride));
    for (let x = 0; x < width; x++) out[y * width + x] = row[x * step];
  }
  return out;
}

function readBoundedImage(r: Reader, wide: boolean): GrayImage {
  const [top, left, bottom, right] = [0, 0, 0, 0].map(wide ? r.i32 : r.i16);
  const depth = r.i16();
  const compression = r.u8();
  const width = right - left;
  const height = bottom - top;
  return { width, height, data: readChannel(r, width, height, depth, compression) };
}

function readTips(r: Reader, subVersion: number, tips: AbrFile['tips']): void {
  while (r.left > 4) {
    const length = r.u32();
    const sample = new Reader(r.take(Math.min(r.left, length)));
    r.skip(Math.min(r.left, (4 - (length % 4)) % 4));
    try {
      const id = sample.pascal();
      sample.skip(subVersion === 1 ? 10 : 264);
      tips.set(id, readBoundedImage(sample, true));
    } catch {
      // One broken tip must not cost the other brushes.
    }
  }
}

const LUMA = [0.299, 0.587, 0.114];

function readPattern(r: Reader): AbrPattern {
  if (r.u32() !== 1) throw new Error('unknown pattern version');
  const mode = r.u32();
  r.skip(4);
  const name = r.text();
  const id = r.pascal();
  let palette: Uint8Array | undefined;
  if (mode === 2) {
    palette = r.take(768);
    r.skip(4);
  }
  if (r.u32() !== 3) throw new Error('unknown pattern version');
  r.skip(4);
  const [top, left, bottom, right] = [r.u32(), r.u32(), r.u32(), r.u32()];
  const channelCount = r.u32();
  const width = right - left;
  const height = bottom - top;
  const channels: Uint8Array[] = [];
  for (let i = 0; i < channelCount + 2 && r.left >= 4 && channels.length < 4; i++) {
    if (r.u32() === 0) continue;
    const length = r.u32();
    if (length === 0) continue;
    const body = new Reader(r.take(length));
    body.skip(4);
    const image = readPatternChannel(body);
    if (image.width !== width || image.height !== height) throw new Error('wrong pattern size');
    channels.push(image.data);
  }
  const [a, b, c, d] = channels;
  if (!a) throw new Error('empty pattern');
  const data = new Uint8Array(width * height);
  const luma = (red: number, green: number, blue: number) =>
    Math.round(red * LUMA[0] + green * LUMA[1] + blue * LUMA[2]);
  for (let i = 0; i < data.length; i++) {
    if (palette) {
      data[i] = luma(palette[a[i] * 3], palette[a[i] * 3 + 1], palette[a[i] * 3 + 2]);
    } else if (mode === 3 && b && c) {
      data[i] = luma(a[i], b[i], c[i]);
    } else if (mode === 4 && b && c && d) {
      data[i] = (luma(a[i], b[i], c[i]) * d[i]) / 255;
    } else {
      data[i] = a[i]; // Gray, and the lightness of Lab
    }
  }
  return { id, name, image: { width, height, data } };
}

function readPatternChannel(r: Reader): GrayImage {
  const [top, left, bottom, right] = [r.u32(), r.u32(), r.u32(), r.u32()];
  const depth = r.u16();
  const compression = r.u8();
  const width = right - left;
  const height = bottom - top;
  return { width, height, data: readChannel(r, width, height, depth, compression) };
}

function readPatterns(r: Reader, patterns: AbrFile['patterns']): void {
  while (r.left > 4) {
    const length = r.u32();
    const body = new Reader(r.take(Math.min(r.left, length)));
    r.skip(Math.min(r.left, (4 - (length % 4)) % 4));
    try {
      const pattern = readPattern(body);
      patterns.set(pattern.id, pattern);
    } catch {
      // The brush is still useful without its texture.
    }
  }
}

const isDescriptor = (v: AbrValue): v is AbrDescriptor =>
  typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array);

/** Group of every preset, from the list of "group starts", "preset" and "group ends" marks. */
function readGroups(r: Reader): string[] {
  r.skip(4);
  const marks = readDescriptor(r).hierarchy;
  const open: string[] = [];
  const groups: string[] = [];
  for (const mark of Array.isArray(marks) ? marks.filter(isDescriptor) : []) {
    if (mark._class === 'Grup') open.push(typeof mark['Nm  '] === 'string' ? mark['Nm  '] : '');
    else if (mark._class === 'groupEnd') open.pop();
    else groups.push(open[open.length - 1] ?? '');
  }
  return groups;
}

/** Photoshop 7 and older: flat records, returned as the descriptors a newer file would hold. */
function readOldBrushes(r: Reader, version: number, file: AbrFile): void {
  for (let left = r.i16(); left > 0 && r.left > 6; left--) {
    const type = r.i16();
    const body = new Reader(r.take(Math.min(r.left - 4, r.u32())));
    try {
      body.skip(4);
      const spacing = body.i16();
      const number = file.brushes.length + 1;
      if (type === 1) {
        const [diameter, roundness, angle, hardness] = [body.i16(), body.i16(), body.i16(), body.i16()];
        file.brushes.push({
          'Nm  ': `Brush ${number}`,
          Brsh: {
            _class: 'computedBrush',
            Dmtr: diameter,
            Rndn: roundness,
            Angl: angle,
            Hrdn: hardness,
            Spcn: spacing,
            Intr: spacing > 0,
          },
        });
      } else if (type === 2) {
        const name = version === 2 ? body.text() : '';
        body.skip(1 + 8);
        const image = readBoundedImage(body, true);
        const id = `old-${number}`;
        file.tips.set(id, image);
        file.brushes.push({
          'Nm  ': name || `Brush ${number}`,
          Brsh: {
            _class: 'sampledBrush',
            Dmtr: Math.max(image.width, image.height),
            Rndn: 100,
            Angl: 0,
            Spcn: spacing,
            Intr: spacing > 0,
            sampledData: id,
          },
        });
      } else {
        file.skippedCount++;
      }
    } catch {
      file.skippedCount++;
    }
  }
}

/** Tools that paint with a brush tip, by the names tool presets use, and the names brushes use for them. */
const PAINT_TOOLS: Partial<Record<string, string>> = {
  PbTl: 'PbTl',
  paintbrushTool: 'PbTl',
  PcTl: 'PcTl',
  pencilTool: 'PcTl',
  ErTl: 'ErTl',
  eraserTool: 'ErTl',
  SmTl: 'SmTl',
  smudgeTool: 'SmTl',
  MixB: 'MixB',
  mixerBrushTool: 'MixB',
  wetBrushTool: 'MixB',
};

const has = (d: AbrDescriptor, ...keys: string[]): boolean => keys.some((k) => d[k] !== undefined);

/**
 * Photoshop tool presets (`.tpl`): the same tips, patterns and settings as in a brush file, but the
 * settings of the brush and of the tool lie in one descriptor.
 */
function readToolPresets(r: Reader, file: AbrFile): void {
  file.otherTools = [];
  r.skip(8); // Version and number of sections
  while (r.left >= 12) {
    if (r.ascii(4) !== '8BIM') break;
    const type = r.ascii(4);
    const length = r.u32();
    const bytes = r.take(Math.min(r.left, length));
    r.skip(Math.min(r.left, (4 - (length % 4)) % 4));
    const body = new Reader(bytes);
    if (type === 'tppa') readPatterns(body, file.patterns);
    else if (type === 'tptp') {
      for (let left = body.u32(); left > 0 && body.left > 0; left--) {
        const name = body.text();
        body.skip(4); // Version of the descriptor
        const tool = readDescriptor(body);
        const kind = PAINT_TOOLS[String(tool._class)];
        if (!kind || !has(tool, 'Brsh')) {
          file.otherTools.push(name);
          continue;
        }
        file.brushes.push({
          // Files from before these switches always use what they hold.
          useTipDynamics: has(tool, 'szVr', 'angleDynamics'),
          usePaintDynamics: has(tool, 'opVr', 'prVr'),
          useColorDynamics: has(tool, 'clVr'),
          useScatter: has(tool, 'scatterDynamics'),
          ...tool,
          'Nm  ': name,
          toolOptions: { ...tool, _class: kind },
        });
      }
    } else if (type !== 'tpsh' && type !== 'tpst') {
      // Shapes and styles are of no use to a brush. What is left are the tips.
      for (const subVersion of [2, 1]) {
        const tips: AbrFile['tips'] = new Map();
        try {
          readTips(new Reader(bytes), subVersion, tips);
        } catch {
          // Not a list of tips
        }
        for (const [id, tip] of tips) if (!file.tips.has(id)) file.tips.set(id, tip);
        if (tips.size > 0) break;
      }
    }
  }
}

/** Returns null when the bytes are not a Photoshop brush file. */
export function readAbrFile(bytes: Uint8Array): AbrFile | null {
  if (bytes.length < 4) return null;
  const file: AbrFile = {
    brushes: [],
    groups: [],
    tips: new Map(),
    patterns: new Map(),
    skippedCount: 0,
  };
  const r = new Reader(bytes);
  if (bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x54 && bytes[3] === 0x50 && bytes.length > 12) {
    r.skip(4); // 8BTP
    readToolPresets(r, file);
    return file;
  }
  const version = r.i16();
  if (version === 1 || version === 2) {
    readOldBrushes(r, version, file);
    return file;
  }
  const subVersion = r.i16();
  if (version < 6 || version > 20 || bytes.length < 16) return null;
  let sections = 0;
  while (r.left >= 12) {
    if (r.ascii(4) !== '8BIM') break;
    const type = r.ascii(4);
    const length = r.u32();
    const body = new Reader(r.take(Math.min(r.left, length)));
    r.skip(Math.min(r.left, (4 - (length % 4)) % 4));
    sections++;
    if (type === 'samp') readTips(body, subVersion, file.tips);
    else if (type === 'patt') readPatterns(body, file.patterns);
    else if (type === 'desc') {
      body.skip(4);
      const list = readDescriptor(body).Brsh;
      if (Array.isArray(list)) file.brushes.push(...list.filter(isDescriptor));
    } else if (type === 'phry') {
      try {
        file.groups = readGroups(body);
      } catch {
        // Without groups the brushes still land in one.
      }
    }
  }
  if (sections === 0) return null;
  if (file.brushes.length === 0) {
    // Early version 6 files hold tips without settings.
    for (const [id, image] of file.tips) {
      file.brushes.push({
        'Nm  ': `Brush ${file.brushes.length + 1}`,
        Brsh: {
          _class: 'sampledBrush',
          Dmtr: Math.max(image.width, image.height),
          Spcn: 25,
          Intr: true,
          sampledData: id,
        },
      });
    }
  }
  if (file.groups.length !== file.brushes.length) file.groups = [];
  return file;
}
