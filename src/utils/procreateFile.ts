/**
 * Reads the containers Procreate keeps brushes in: `.brush` and `.brushset` are zips with a folder
 * per brush, its settings are an archived object in a binary property list. What the settings mean
 * is decided in `procreateParser.ts`.
 */
import { strFromU8, unzipSync } from 'fflate';

export type PlistValue =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | PlistRef
  | PlistValue[]
  | { [key: string]: PlistValue };

/** Points into the object list of a keyed archive. */
export class PlistRef {
  constructor(readonly index: number) {}
}

const MAX_OBJECTS = 200_000;
const MAX_DEPTH = 64;
/** Unpacked size a brush set may reach. */
const MAX_UNPACKED = 1024 * 1024 * 1024;

const plain = (): { [key: string]: PlistValue } => Object.create(null) as { [key: string]: PlistValue };

export function readBinaryPlist(bytes: Uint8Array): PlistValue {
  if (bytes.length < 40 || strFromU8(bytes.subarray(0, 6), true) !== 'bplist') throw new Error('not a binary plist');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (at: number, size: number): number => {
    if (at < 0 || at + size > bytes.length) throw new Error('the plist is cut off');
    let v = 0;
    for (let i = 0; i < size; i++) v = v * 256 + bytes[at + i];
    return v;
  };
  const tail = bytes.length - 32;
  const offsetSize = bytes[tail + 6];
  const refSize = bytes[tail + 7];
  const count = uint(tail + 8, 8);
  const top = uint(tail + 16, 8);
  const table = uint(tail + 24, 8);
  if (count > MAX_OBJECTS || !offsetSize || !refSize) throw new Error('wrong plist table');
  let budget = MAX_OBJECTS * 4;
  const read = (index: number, depth: number): PlistValue => {
    if (index >= count || depth > MAX_DEPTH || budget-- <= 0) throw new Error('wrong plist object');
    let at = uint(table + index * offsetSize, offsetSize);
    const marker = uint(at++, 1);
    const kind = marker >> 4;
    let n = marker & 15;
    if (kind === 0) return n === 9 ? true : n === 8 ? false : null;
    if (kind === 1) {
      const size = 1 << n;
      if (size === 8) {
        if (at + 8 > bytes.length) throw new Error('the plist is cut off');
        return Number(view.getBigInt64(at));
      }
      return uint(at, size);
    }
    if (kind === 2 || kind === 3) {
      if (at + (1 << n) > bytes.length) throw new Error('the plist is cut off');
      return n === 2 ? view.getFloat32(at) : view.getFloat64(at);
    }
    if (kind === 8) return new PlistRef(uint(at, n + 1));
    if (n === 15) {
      const size = 1 << (uint(at, 1) & 15);
      n = uint(at + 1, size);
      at += 1 + size;
    }
    const need = kind === 6 ? n * 2 : kind === 0xd ? n * 2 * refSize : kind >= 0xa ? n * refSize : n;
    if (at + need > bytes.length) throw new Error('the plist is cut off');
    if (kind === 4) return bytes.slice(at, at + n);
    if (kind === 5) return strFromU8(bytes.subarray(at, at + n), true);
    if (kind === 6) {
      let text = '';
      for (let i = 0; i < n; i++) text += String.fromCharCode(view.getUint16(at + i * 2));
      return text;
    }
    const item = (i: number) => read(uint(at + i * refSize, refSize), depth + 1);
    if (kind === 0xa || kind === 0xc) return Array.from({ length: n }, (_, i) => item(i));
    if (kind === 0xd) {
      const out = plain();
      for (let i = 0; i < n; i++) out[String(item(i))] = item(n + i);
      return out;
    }
    throw new Error('unknown plist object');
  };
  return read(top, 0);
}

const isRecord = (v: PlistValue | undefined): v is { [key: string]: PlistValue } =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof PlistRef);

/** The root object of an `NSKeyedArchiver` file with every reference followed. */
export function readKeyedArchive(bytes: Uint8Array): { [key: string]: PlistValue } {
  const file = readBinaryPlist(bytes);
  if (!isRecord(file) || !Array.isArray(file.$objects) || !isRecord(file.$top)) throw new Error('not a keyed archive');
  const objects = file.$objects;
  let budget = MAX_OBJECTS;
  const follow = (v: PlistValue, depth: number): PlistValue => {
    if (depth > MAX_DEPTH || budget-- <= 0) throw new Error('the archive loops');
    if (v instanceof PlistRef) return v.index === 0 ? null : follow(objects[v.index] ?? null, depth + 1);
    if (Array.isArray(v)) return v.map((x) => follow(x, depth + 1));
    if (!isRecord(v)) return v;
    if (Array.isArray(v['NS.objects'])) {
      const values = v['NS.objects'].map((x) => follow(x, depth + 1));
      if (!Array.isArray(v['NS.keys'])) return values;
      const out = plain();
      v['NS.keys'].forEach((k, i) => (out[String(follow(k, depth + 1))] = values[i]));
      return out;
    }
    if (v['NS.string'] !== undefined) return v['NS.string'];
    if (v['NS.data'] !== undefined) return v['NS.data'];
    const out = plain();
    for (const [k, x] of Object.entries(v)) if (k !== '$class') out[k] = follow(x, depth + 1);
    return out;
  };
  const root = follow(file.$top.root ?? null, 0);
  if (!isRecord(root)) throw new Error('the archive is empty');
  return root;
}

export interface ProcreateBrushFiles {
  settings: { [key: string]: PlistValue };
  shape?: Uint8Array;
  grain?: Uint8Array;
  /** The second brush of a pair. */
  dual?: ProcreateBrushFiles;
}

export interface ProcreateArchive {
  /** Name of the set, when it has one. */
  name?: string;
  brushes: ProcreateBrushFiles[];
  /** Folders whose settings could not be read. */
  damaged: number;
}

const WANTED = /(^|\/)(Brush\.archive|Shape\.png|Grain\.png|brushset\.plist)$/;

/** `<string>` values of a small XML plist by key; arrays keep their order. */
function readSetList(bytes: Uint8Array): { name?: string; order: string[] } {
  let name: PlistValue | undefined;
  let order: PlistValue | undefined;
  if (strFromU8(bytes.subarray(0, 6), true) === 'bplist') {
    const list = readBinaryPlist(bytes);
    if (isRecord(list)) ({ name, brushes: order } = list);
  } else {
    const xml = strFromU8(bytes);
    const text = (s: string) =>
      s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e] ?? '');
    const found = /<key>name<\/key>\s*<string>([^<]*)<\/string>/.exec(xml);
    name = found ? text(found[1]) : undefined;
    const block = /<key>brushes<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1] ?? '';
    order = [...block.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => text(m[1]));
  }
  return {
    name: typeof name === 'string' && name.trim() ? name.trim() : undefined,
    order: Array.isArray(order) ? order.filter((v): v is string => typeof v === 'string') : [],
  };
}

export function readProcreateArchive(bytes: Uint8Array): ProcreateArchive {
  let total = 0;
  const files = unzipSync(bytes, {
    filter: (f) => {
      // "Reset" holds the brush as its author first saved it.
      if (!WANTED.test(f.name) || /(^|\/)(Reset|__MACOSX)\//.test(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_UNPACKED) throw new Error('the brush file is too large');
      return true;
    },
  });
  const listFile = Object.keys(files).find((n) => n.endsWith('brushset.plist'));
  let list: { name?: string; order: string[] } = { order: [] };
  if (listFile) {
    try {
      list = readSetList(files[listFile]);
    } catch (error) {
      console.warn('[procreate] set list', error);
    }
  }
  const read = (folder: string): ProcreateBrushFiles => ({
    settings: readKeyedArchive(files[`${folder}Brush.archive`]),
    shape: files[`${folder}Shape.png`],
    grain: files[`${folder}Grain.png`],
  });
  const all = Object.keys(files)
    .filter((n) => n.endsWith('Brush.archive'))
    .map((n) => n.slice(0, -'Brush.archive'.length));
  const isSub = (f: string) => /(^|\/)Sub\d+\/$/.test(f);
  const place = (f: string) => {
    const at = list.order.indexOf(f.replace(/\/$/, '').split('/').pop() ?? '');
    return at < 0 ? list.order.length : at;
  };
  const out: ProcreateArchive = { name: list.name, brushes: [], damaged: 0 };
  for (const folder of all.filter((f) => !isSub(f)).sort((a, b) => place(a) - place(b))) {
    try {
      const brush = read(folder);
      const sub = all.find((f) => isSub(f) && f.startsWith(folder) && f !== folder);
      if (sub) brush.dual = read(sub);
      out.brushes.push(brush);
    } catch (error) {
      console.warn('[procreate]', folder, error);
      out.damaged++;
    }
  }
  return out;
}
