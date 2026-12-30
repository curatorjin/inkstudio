import { zlibSync } from 'fflate';
import type { CspSubTip } from '../types/editor';
import { createPrng, makePeriodicGrid, samplePeriodic, smoothstep } from './proceduralBrushTips';
import { bytesToDataUrl } from './sutParser';

/**
 * Moko's built-in tips and textures are only named in its brush files. These are InkStudio's own
 * drawings of the same kind, matched to strokes painted in Moko, not copies of Moko's pictures.
 */
const SIZE = 256;
/** With the grid sizes below as powers of two, the grains come out 6 and 3 px wide. */
const PAPER_SIZE = 384;

let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  let crc = ~0;
  for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

/**
 * Square PNG without a canvas: the values become the alpha of white (tips) or opaque gray (papers).
 */
function valuesPng(values: Float32Array, size: number, asAlpha: boolean): string {
  const rows = new Uint8Array(size * (size * 4 + 1));
  for (let y = 0, at = 0; y < size; y++) {
    rows[at++] = 0;
    for (let x = 0; x < size; x++) {
      const value = Math.round(Math.max(0, Math.min(1, values[y * size + x])) * 255);
      rows.fill(asAlpha ? 255 : value, at, at + 3);
      rows[at + 3] = asAlpha ? value : 255;
      at += 4;
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header.set([8, 6], 8);
  const chunks = [
    ['IHDR', header],
    ['IDAT', zlibSync(rows)],
    ['IEND', new Uint8Array(0)],
  ] as const;
  const out = new Uint8Array(8 + chunks.reduce((sum, [, data]) => sum + data.length + 12, 0));
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let at = 8;
  for (const [name, data] of chunks) {
    const dv = new DataView(out.buffer, at);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = name.charCodeAt(i);
    out.set(data, at + 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(at + 4, at + 8 + data.length)));
    at += data.length + 12;
  }
  return bytesToDataUrl(out, 'image/png');
}

/** Loose specks, denser in the middle. */
function dots(): Float32Array {
  const rand = createPrng(0x4d0c0d05);
  const alpha = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < 90; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = rand() ** 0.75 * 0.45 * SIZE;
    const r = (0.008 + rand() * 0.014) * SIZE;
    const cx = SIZE / 2 + Math.cos(angle) * dist;
    const cy = SIZE / 2 + Math.sin(angle) * dist;
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) {
      for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
        if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
        const a = 1 - smoothstep(r - 1, r + 1, Math.hypot(x - cx, y - cy));
        alpha[y * SIZE + x] = Math.max(alpha[y * SIZE + x], a);
      }
    }
  }
  return alpha;
}

/** A crumbly round stick: solid grains with gaps, breaking up toward the rim. */
function chalk(): Float32Array {
  const rand = createPrng(0x4d0cc4a1);
  const coarse = makePeriodicGrid(32, rand);
  const fine = makePeriodicGrid(64, rand);
  const alpha = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const r = Math.hypot(x - SIZE / 2 + 0.5, y - SIZE / 2 + 0.5) / (SIZE * 0.48);
      if (r >= 1) continue;
      const n =
        samplePeriodic(coarse, 32, x * 0.11, y * 0.11) * 0.5 +
        samplePeriodic(fine, 64, x * 0.25, y * 0.25) * 0.5;
      const cut = 0.535 + 0.2 * smoothstep(0.7, 1, r);
      alpha[y * SIZE + x] = smoothstep(cut - 0.04, cut + 0.04, n);
    }
  }
  return alpha;
}

/**
 * Dried thick paint: small crumbs and gaps, mostly low with a few high ridges. The values are spread
 * evenly before the curve, so the share of the paper above any height is known.
 */
function impasto(): Float32Array {
  const rand = createPrng(0x4d0c1a57);
  const layer = (res: number) => {
    const grid = makePeriodicGrid(res, rand);
    return (x: number, y: number) =>
      samplePeriodic(grid, res, (x / PAPER_SIZE) * res, (y / PAPER_SIZE) * res);
  };
  const [coarse, fine, bendX, bendY] = [layer(64), layer(128), layer(16), layer(16)];
  const field = new Float32Array(PAPER_SIZE * PAPER_SIZE);
  for (let y = 0; y < PAPER_SIZE; y++) {
    for (let x = 0; x < PAPER_SIZE; x++) {
      const px = x + (bendX(x, y) - 0.5) * 8;
      const py = y + (bendY(x, y) - 0.5) * 8;
      field[y * PAPER_SIZE + x] = coarse(px, py) * 0.2 + fine(px, py) * 0.8;
    }
  }
  const sorted = Float32Array.from(field).sort();
  const rank = (v: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    return lo / sorted.length;
  };
  return field.map((v) => rank(v) ** 1.6);
}

/** Cold-pressed paper: long fibers that lie across it, seen as light and shadow on their slopes. */
function watercolorPaper(): Float32Array {
  const rand = createPrng(0x4d0cca9e);
  const layer = (res: number, repeatY: number) => {
    const grid = makePeriodicGrid(res, rand);
    return (x: number, y: number) =>
      samplePeriodic(grid, res, (x / PAPER_SIZE) * res, (y / PAPER_SIZE) * res * repeatY);
  };
  const [long, short, bend] = [layer(32, 3), layer(64, 2), layer(8, 1)];
  const height = (x: number, y: number) => {
    const py = y + bend(x, y) * 14;
    return long(x, py) + short(x, py) * 0.6;
  };
  const values = new Float32Array(PAPER_SIZE * PAPER_SIZE);
  for (let y = 0; y < PAPER_SIZE; y++) {
    for (let x = 0; x < PAPER_SIZE; x++) {
      values[y * PAPER_SIZE + x] = 0.55 + (height(x, y) - height(x + 1, y + 3)) * 1.5;
    }
  }
  return values;
}

/** Rough paper under wet paint: soft clumps about 3 px wide, without any weave. */
function clumpyPaper(): Float32Array {
  const rand = createPrng(0x4d0c70c4);
  const coarse = makePeriodicGrid(64, rand);
  const fine = makePeriodicGrid(128, rand);
  const values = new Float32Array(PAPER_SIZE * PAPER_SIZE);
  for (let y = 0; y < PAPER_SIZE; y++) {
    for (let x = 0; x < PAPER_SIZE; x++) {
      values[y * PAPER_SIZE + x] =
        samplePeriodic(coarse, 64, x / 6, y / 6) * 0.35 + samplePeriodic(fine, 128, x / 3, y / 3) * 0.65;
    }
  }
  return values;
}

let roughPaper: string | undefined;
let wetPaper: string | undefined;
let impastoPaper: string | undefined;

/** Paper with long flat fibers. */
export function mokoFiberPaper(): string {
  return (wetPaper ??= valuesPng(watercolorPaper(), PAPER_SIZE, false));
}

/**
 * Texture for a texture name of Moko that no built-in paper comes close to. `wet` is for brushes with
 * a watercolor wash.
 */
export function mokoBuiltinPaper(name: string, wet = false): string | undefined {
  if (wet && /watercolou?r/i.test(name)) {
    return mokoFiberPaper();
  }
  if (wet && /rough/i.test(name)) {
    return (roughPaper ??= valuesPng(clumpyPaper(), PAPER_SIZE, false));
  }
  if (!name.toLowerCase().includes('impasto')) return undefined;
  return (impastoPaper ??= valuesPng(impasto(), PAPER_SIZE, false));
}

const TIPS: Partial<Record<string, () => Float32Array>> = { dots, chalk };

/** Tip for a `tip` name of Moko, or undefined for round and unknown ones. */
export function mokoBuiltinTip(name: string): CspSubTip | undefined {
  const draw = Object.prototype.hasOwnProperty.call(TIPS, name) ? TIPS[name] : undefined;
  if (!draw) return undefined;
  return { dataUrl: valuesPng(draw(), SIZE, true), width: SIZE, height: SIZE, isColor: false, isDualToneTip: false };
}
