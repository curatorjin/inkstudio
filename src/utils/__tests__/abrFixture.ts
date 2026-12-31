import type { AbrDescriptor, GrayImage } from '../abrFile';

/** Writes small `.abr` files for the tests, so no real Photoshop pack has to be in the repository. */
type Bytes = number[];

const ascii = (text: string): Bytes => [...text].map((c) => c.charCodeAt(0));
const u16 = (v: number): Bytes => [(v >> 8) & 255, v & 255];
const u32 = (v: number): Bytes => [...u16(v >>> 16), ...u16(v & 65535)];
const f64 = (v: number): Bytes => [...new Uint8Array(new Float64Array([v]).buffer)].reverse();
const text = (v: string): Bytes => [
  ...u32(v.length + 1),
  ...[...`${v}\0`].flatMap((c) => u16(c.charCodeAt(0))),
];
const key = (v: string): Bytes => [...u32(v.length === 4 ? 0 : v.length), ...ascii(v)];
const pascal = (v: string): Bytes => [v.length, ...ascii(v)];
const join = (parts: Bytes[]): Bytes => parts.reduce<Bytes>((out, p) => out.concat(p), []);
const padded = (body: Bytes): Bytes => [
  ...u32(body.length),
  ...body,
  ...new Array<number>((4 - (body.length % 4)) % 4).fill(0),
];

/** Percentages, angles and sizes all carry a unit in the file; the reader does not need it. */
const unit = (v: number): Bytes => [...ascii('UntF#Prc'), ...f64(v)];

function value(name: string, v: unknown): Bytes {
  if (typeof v === 'boolean') return [...ascii('bool'), v ? 1 : 0];
  if (typeof v === 'string') {
    if (/Mode$|^BlnM$|^Md {2}$/.test(name)) return join([ascii('enum'), key('BlnM'), key(v)]);
    return [...ascii('TEXT'), ...text(v)];
  }
  if (typeof v === 'number') {
    return /^(bVTy|fStp|Cnt |Shp |flow|Opct|smoothingValue)$/.test(name)
      ? [...ascii('long'), ...u32(v)]
      : unit(v);
  }
  if (Array.isArray(v)) {
    return join([ascii('VlLs'), u32(v.length), ...v.map((item) => value('', item))]);
  }
  return [...ascii('Objc'), ...descriptor(v as AbrDescriptor)];
}

function descriptor(v: AbrDescriptor): Bytes {
  const fields = Object.entries(v).filter(([name]) => name !== '_class');
  return join([
    text(''),
    key(typeof v._class === 'string' ? v._class : 'null'),
    u32(fields.length),
    ...fields.map(([name, item]) => [...key(name), ...value(name, item)]),
  ]);
}

const section = (type: string, body: Bytes): Bytes => [...ascii('8BIM'), ...ascii(type), ...padded(body)];

/** Runs of single bytes: valid PackBits, only not a short one. */
const packed = (row: Bytes): Bytes => row.flatMap((v) => [0, v]);

function channel(image: GrayImage, rle: boolean): Bytes {
  if (!rle) return [0, ...image.data];
  const rows = Array.from({ length: image.height }, (_, y) =>
    packed([...image.data.subarray(y * image.width, (y + 1) * image.width)])
  );
  return join([[1], ...rows.map((r) => u16(r.length)), ...rows]);
}

const bounds = (image: GrayImage): Bytes => join([u32(0), u32(0), u32(image.height), u32(image.width)]);

function tip(id: string, image: GrayImage, rle: boolean): Bytes {
  return padded(
    join([pascal(id), new Array<number>(264).fill(0), bounds(image), u16(8), channel(image, rle)])
  );
}

function pattern(id: string, name: string, image: GrayImage): Bytes {
  const body = join([u32(8), bounds(image), u16(8), channel(image, false)]);
  const planes = join([bounds(image), u32(24), u32(1), u32(body.length), body]);
  return padded(
    join([
      u32(1), u32(1), u16(image.height), u16(image.width), text(name), pascal(id),
      u32(3), u32(planes.length), planes,
    ])
  );
}

export interface AbrFixture {
  brushes: AbrDescriptor[];
  tips?: Record<string, GrayImage>;
  patterns?: Record<string, GrayImage>;
  /** `['Group', 2]`: a group that holds the next two brushes. */
  groups?: Array<[string, number]>;
  rle?: boolean;
  /** Puts the brushes in front of their tips, as some programs do. */
  settingsFirst?: boolean;
}

export function writeAbr(fixture: AbrFixture): Uint8Array {
  const pictures = [
    ...section('samp', join(Object.entries(fixture.tips ?? {}).map(([id, t]) => tip(id, t, !!fixture.rle)))),
    ...section('patt', join(Object.entries(fixture.patterns ?? {}).map(([id, p]) => pattern(id, id, p)))),
  ];
  const settings = section('desc', [...u32(16), ...descriptor({ Brsh: fixture.brushes })]);
  const hierarchy = (fixture.groups ?? []).flatMap(([name, count]) => [
    { _class: 'Grup', 'Nm  ': name },
    ...Array.from({ length: count }, () => ({ _class: 'preset' })),
    { _class: 'groupEnd' },
  ]);
  return Uint8Array.from([
    ...u16(6),
    ...u16(2),
    ...(fixture.settingsFirst ? [...settings, ...pictures] : [...pictures, ...settings]),
    ...section('phry', [...u32(16), ...descriptor({ hierarchy })]),
  ]);
}

/** A tool preset file (`.tpl`) with its tools as name and descriptor. */
export function writeTpl(
  tools: Array<[string, AbrDescriptor]>,
  tips: Record<string, GrayImage> = {},
  patterns: Record<string, GrayImage> = {}
): Uint8Array {
  return Uint8Array.from([
    ...ascii('8BTP'),
    ...u32(3),
    ...u32(3),
    ...section('tppa', join(Object.entries(patterns).map(([id, p]) => pattern(id, id, p)))),
    ...section('tpbr', join(Object.entries(tips).map(([id, t]) => tip(id, t, false)))),
    ...section('tptp', join([u32(tools.length), ...tools.map(([name, d]) => join([text(name), u32(16), descriptor(d)]))])),
  ]);
}

/** A Photoshop 7 file with one round and one sampled brush. */
export function writeOldAbr(image: GrayImage, name: string): Uint8Array {
  const round = join([u32(0), u16(30), u16(40), u16(50), u16(20), u16(75)]);
  const sampled = join([
    u32(0), u16(25), text(name), [1], new Array<number>(8).fill(0), bounds(image), u16(8), channel(image, true),
  ]);
  return Uint8Array.from(
    join([u16(2), u16(2), u16(1), u32(round.length), round, u16(2), u32(sampled.length), sampled])
  );
}

/** "Control" with its jitter and minimum. */
export const control = (kind: number, jitter = 0, min = 0, steps = 25): AbrDescriptor => ({
  _class: 'brVr',
  bVTy: kind,
  fStp: steps,
  jitter,
  'Mnm ': min,
});

export const roundTip = (size: number, extra: AbrDescriptor = {}): AbrDescriptor => ({
  _class: 'computedBrush',
  Dmtr: size,
  Hrdn: 100,
  Angl: 0,
  Rndn: 100,
  Spcn: 25,
  Intr: true,
  flipX: false,
  flipY: false,
  ...extra,
});

export const preset = (name: string, tipShape: AbrDescriptor, extra: AbrDescriptor = {}): AbrDescriptor => ({
  _class: 'brushPreset',
  'Nm  ': name,
  Brsh: tipShape,
  useTipDynamics: false,
  useScatter: false,
  useTexture: false,
  usePaintDynamics: false,
  useColorDynamics: false,
  Wtdg: false,
  Nose: false,
  'Rpt ': false,
  ...extra,
});
