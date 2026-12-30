/**
 * Tips of the decoration brushes. All of them are computed here: nothing is taken from other
 * programs or brush packs.
 *
 * Most are two-color tips painted with light: tone 0 is the main color and lies in the shade, tone 1
 * is the sub color and catches the light. A ribbon tip runs along its height.
 */
import { clamp01, createPrng, smoothstep } from './proceduralBrushTips';
import { makeCloudNoise, makeNoise, S } from './brushPackTips';
import { curve, ellipse, paintTip, place, TipPainter, type Pt, type Tone } from './tipPainter';

const TAU = Math.PI * 2;
const C = S / 2;
const two = { twoColor: true };

/** Turns a point of the picture back into the coordinates of a shape that `place` has moved. */
const toLocal = (x: number, y: number, angle: number, scale: number) => {
  const c = Math.cos(angle) / scale;
  const s = Math.sin(angle) / scale;
  return (px: number, py: number): Pt => [(px - x) * c + (py - y) * s, (py - y) * c - (px - x) * s];
};

/** Sets every pixel from a function that returns opacity and tone. */
function paintPixels(tip: TipPainter, at: (x: number, y: number) => [alpha: number, tone: number] | null) {
  for (let y = 0, i = 0; y < tip.height; y++) {
    for (let x = 0; x < tip.width; x++, i++) {
      const p = at(x + 0.5, y + 0.5);
      if (!p) continue;
      tip.alpha[i] = clamp01(p[0]);
      tip.tone[i] = clamp01(p[1]);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Plants
// ---------------------------------------------------------------------------------------------

/** Outline of a leaf from its stalk at 0,0 to its tip at 0,-1. `lobes` cuts the edge like oak. */
function leafOutline(width: number, belly: number, lobes = 0): Pt[] {
  const side = Array.from({ length: 41 }, (_, i): Pt => {
    const t = i / 40;
    const body = Math.sin(Math.PI * t ** belly) ** 0.9;
    const cut = lobes ? 1 - 0.34 * (0.5 - 0.5 * Math.cos(t * TAU * lobes)) : 1;
    return [width * body * cut, -t];
  });
  return [...side, ...side.map(([x, y]): Pt => [-x, y]).reverse()];
}

const LEAVES = [leafOutline(0.3, 0.8), leafOutline(0.17, 0.85), leafOutline(0.36, 0.95, 4), leafOutline(0.42, 0.68)];

/** Leaf folded along its middle: one half in the light, fine veins, a bright rim. */
function paintLeaf(
  tip: TipPainter, x: number, y: number, size: number, angle: number,
  look: { shape?: Pt[]; light?: number; veins?: boolean; width?: number } = {}
) {
  const { shape = LEAVES[0], light = 0.3, veins = true, width = 0.3 } = look;
  const local = toLocal(x, y, angle, size);
  // The half that faces up is the lit one, whichever way the leaf points.
  const lit = Math.cos(angle) * -0.5 - Math.sin(angle) >= 0 ? 1 : -1;
  const tone: Tone = (px, py) => {
    const [u, v] = local(px, py);
    const side = u * lit;
    let k = light + (side > 0 ? 0.2 : -0.12) + smoothstep(0, width, Math.abs(u)) * (side > 0 ? 0.1 : 0.07) - v * 0.06;
    if (veins) {
      const rib = Math.abs(((-v - Math.abs(u) * 0.75) * 7.5 + 20) % 1 - 0.5);
      k += (0.12 - rib) * 0.42 * smoothstep(0.01, 0.05, Math.abs(u));
    }
    return k;
  };
  tip.fill(place(shape, x, y, angle, size), tone);
  if (size > 26) tip.line(place([[0, 0.08], [0, -0.45], [0, -0.92]], x, y, angle, size), (t) => size * 0.022 * (1 - t * 0.75), light + 0.42);
}

export const grassTip = (variant: number) => () =>
  paintTip(`grass-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x6a5 + variant * 449);
    const blades = Array.from({ length: 74 }, (_, i) => ({ depth: i / 73, x: rand(), h: rand(), l: rand(), w: rand(), k: rand() }));
    for (const b of blades) {
      const root = 96 + b.x * 320;
      const foot = 470 + b.depth * 34 - Math.abs(b.x - 0.5) * 34;
      const tall = (190 + b.h * 270) * (1 - b.depth * 0.42) * (1 - Math.abs(b.x - 0.5) * 0.5);
      const lean = (b.x - 0.5) * 230 + (b.l - 0.5) * 190;
      const droop = b.k < 0.24 ? 70 * b.h : 0;
      const top = foot - tall;
      const w = 5 + b.w * 9;
      const path = curve([root, foot], [root + lean * 0.06, foot - tall * 0.5], [root + lean * 0.45, top + 6], [
        Math.max(10, Math.min(S - 10, root + lean)), Math.max(8, top + droop)], 26);
      const base = b.depth * 0.2 + b.k * 0.12;
      tip.line(path, (t) => w * smoothstep(-0.25, 0.25, t) * (1 - t) ** 0.62 + 0.8,
        (_, y) => base + smoothstep(foot, top, y) * (0.16 + b.depth * 0.4));
      if (variant > 1 && b.k > 0.88) {
        // Seed head on a thin stalk.
        const [ex, ey] = path[26];
        for (let i = 0; i < 13; i++) {
          const y = ey + i * 7;
          for (const s of [-1, 1]) tip.fill(ellipse(ex + s * (3 + i * 0.35) - lean * 0.0009 * i * i, y, 6.5, 3, s * 0.9 - Math.PI / 2, 12), 0.45 + rand() * 0.3);
        }
      }
    }
  }, two);

export const leafTip = (variant: number) => () =>
  paintTip(`leaf-${variant}`, S, S, (tip) => {
    const v = variant % 4;
    const shape = LEAVES[v].map(([x, y]): Pt => [x * [1.3, 1.25, 1.15, 1][v] + Math.sin(-y * 2.6) * 0.09 - 0.04, y]);
    paintLeaf(tip, C, 484, 456, 0, { shape, light: 0.2, width: [0.38, 0.22, 0.4, 0.42][v] });
    tip.line(curve([C, 452], [C, 480], [C + 4, 494], [C + 12, 508], 8), 9, 0.15);
    // Spots and a bitten edge: no real leaf is spotless.
    const spots = makeCloudNoise(0x900 + variant, 60);
    for (let i = 0; i < tip.tone.length; i++) {
      if (tip.alpha[i]) tip.tone[i] = clamp01(tip.tone[i] + (spots(i % S, (i / S) | 0) - 0.5) * 0.2);
    }
  }, two);

/** Leaves on round clumps, each clump lit from above: dark holes inside, bright leaves on top. */
export const canopyTip = (variant: number) => () =>
  paintTip(`canopy-${variant}`, S, S, (tip) => {
    const rand = createPrng(0xb33 + variant * 613);
    const clumps = Array.from({ length: 9 }, (_, i) => {
      const a = rand() * TAU;
      const d = i ? 60 + rand() * 88 : 0;
      return { x: C + Math.cos(a) * d * 1.15, y: C + Math.sin(a) * d * 0.85, r: 62 + rand() * 34, z: rand() * 0.3 };
    }).sort((p, q) => p.y * -0.002 + p.z - (q.y * -0.002 + q.z));
    const shape = LEAVES[variant % 2 ? 3 : 0];
    for (const c of clumps) {
      const leaves = Array.from({ length: 105 }, () => {
        const a = rand() * TAU;
        const d = rand() ** 0.55;
        const nx = Math.cos(a) * d;
        const ny = Math.sin(a) * d;
        return { nx, ny, up: Math.sqrt(1 - d * d) * 0.35 - ny * 0.62 - nx * 0.28, turn: rand(), size: rand() };
      }).sort((p, q) => p.up - q.up);
      for (const l of leaves) {
        const angle = Math.atan2(l.ny, l.nx) + Math.PI / 2 + (l.turn - 0.5) * 2.4;
        const stray = l.size > 0.9 ? 1.2 : 1;
        paintLeaf(tip, c.x + l.nx * c.r * stray, c.y + l.ny * c.r * stray * 0.9, 22 + l.size * 20, angle, {
          shape, veins: false, light: clamp01(0.12 + smoothstep(-0.55, 0.85, l.up) * 0.52 + (l.turn - 0.5) * 0.16),
        });
      }
    }
  }, two);

export const fernTip = (variant: number) => () =>
  paintTip(`fern-${variant}`, S, S, (tip) => {
    const rand = createPrng(0xfe21 + variant * 83);
    const bend = [70, -120, 150][variant % 3];
    const spine = curve([C - bend * 0.5, 500], [C - bend * 0.6, 330], [C - bend * 0.2, 150], [C + bend, 26 + Math.abs(bend) * 0.4], 96);
    const pinna = leafOutline(0.088, 0.6, 9);
    for (let i = 12; i < 96; i += i < 60 ? 4 : 3) {
      const t = i / 96;
      const [x, y] = spine[i];
      const [nx, ny] = spine[Math.min(96, i + 1)];
      const along = Math.atan2(ny - y, nx - x) + Math.PI / 2;
      const len = 158 * Math.sin(Math.PI * Math.min(1, 0.16 + t * 0.84)) ** 0.8 * (0.92 + rand() * 0.14) + 5;
      for (const side of [-1, 1]) {
        const angle = along + side * (1.18 - t * 0.35 + (rand() - 0.5) * 0.08);
        const leaflet = place(pinna, x, y, angle, len);
        const light = (side * Math.cos(along) < 0 ? 0.36 : 0.14) + t * 0.16;
        const local = toLocal(x, y, angle, len);
        tip.fill(leaflet, (px, py) => {
          const [u, v] = local(px, py);
          const vein = Math.abs((((v * 9 - Math.abs(u) * 5) % 1) + 1) % 1 - 0.5);
          return light + (0.25 - vein) * 0.3 + (u * side < 0 ? 0.09 : -0.05);
        });
        tip.line(place([[0, 0], [0, -0.9]], x, y, angle, len), 1.6, light + 0.34);
      }
    }
    tip.line(spine, (t) => 7 * (1 - t) + 1, 0.55);
  }, two);

/** Fir tree built from hanging boughs with needles; the upper side of each bough is lit. */
export const pineTip = (variant: number) => () =>
  paintTip(`pine-${variant}`, 320, S, (tip) => {
    const rand = createPrng(0x41e + variant * 787);
    const mid = 160;
    const reach = [140, 104, 124, 88][variant % 4];
    tip.line([[mid, 506], [mid, 24]], (t) => 13 * (1 - t) + 2, (x) => 0.05 + smoothstep(mid + 5, mid - 5, x) * 0.2);
    const rows = 34;
    for (let i = 0; i < rows; i++) {
      const t = i / (rows - 1);
      const y0 = 22 + t ** 1.06 * 430;
      const boughs = 3 + Math.round(t * 3);
      for (let b = 0; b < boughs; b++) {
        const aim = boughs === 1 ? 0 : (b / (boughs - 1)) * 2 - 1 + (rand() - 0.5) * 0.3;
        if (rand() < 0.07) continue;
        const len = (6 + reach * t ** 0.86) * (0.72 + rand() * 0.42);
        const front = 1 - Math.abs(aim);
        const end: Pt = [mid + aim * len, y0 + 10 + len * (0.16 + front * 0.26) + rand() * 8];
        const path = curve([mid, y0], [mid + aim * len * 0.35, y0 + 2], [mid + aim * len * 0.72, end[1] - 5], [end[0], end[1] - 4], 10);
        const light = 0.05 + (aim < 0 ? 0.12 : 0) + rand() * 0.12 + front * 0.06;
        for (let k = 0; k <= 10; k++) {
          const [x, y] = path[k];
          const u = k / 10;
          for (let n = 0; n < 4; n++) {
            const hang = (6 + t * 20) * (1 - u * 0.5) * (0.6 + rand() * 0.7);
            const slant = aim * hang * 0.75 + (rand() - 0.5) * hang * 0.9;
            const x0 = x + (rand() - 0.5) * 7;
            tip.line([[x0, y - 2], [x0 + slant, y + hang]], (q) => (3 + t * 1.6) * (1 - q * 0.8),
              (_, py) => light + smoothstep(y + hang * 0.7, y - 3, py) * 0.36);
          }
        }
        tip.line(path, (q) => 2.6 * (1 - q) + 0.8, light + 0.34);
      }
    }
  }, two);

interface Bloom { petals: number; rows: number; width: number; notch: number; long: number; core: number }
const BLOOMS: Bloom[] = [
  { petals: 17, rows: 2, width: 0.15, notch: 0.02, long: 236, core: 50 },
  { petals: 5, rows: 1, width: 0.5, notch: 0.13, long: 226, core: 22 },
  { petals: 8, rows: 1, width: 0.31, notch: 0.05, long: 238, core: 34 },
  { petals: 11, rows: 3, width: 0.25, notch: 0.03, long: 236, core: 30 },
];

/** Petal from 0,0 to 0,-1, widest near its end. */
function petalOutline(width: number, notch: number): Pt[] {
  return [
    ...curve([0.02, 0], [width * 0.35, -0.3], [width * 1.25, -0.72], [width * 0.52, -0.965], 18),
    ...curve([width * 0.52, -0.965], [width * 0.3, -1.03], [width * 0.1, -1], [0, -1 + notch], 6),
    ...curve([0, -1 + notch], [-width * 0.1, -1], [-width * 0.3, -1.03], [-width * 0.52, -0.965], 6),
    ...curve([-width * 0.52, -0.965], [-width * 1.25, -0.72], [-width * 0.35, -0.3], [-0.02, 0], 18),
  ];
}

function paintBloom(tip: TipPainter, x: number, y: number, scale: number, bloom: Bloom, seed: number, turn = 0) {
  const rand = createPrng(seed);
  const silk = makeNoise(seed + 5, 0.035, 0.7);
  for (let row = 0; row < bloom.rows; row++) {
    const long = bloom.long * scale * (1 - row * 0.23);
    for (let i = 0; i < bloom.petals; i++) {
      const order = bloom.petals % 2 ? (i * 2) % bloom.petals : i;
      const angle = turn + ((order + row * 0.5) / bloom.petals) * TAU + (rand() - 0.5) * 0.1;
      const size = long * (0.93 + rand() * 0.09);
      const local = toLocal(x, y, angle, size);
      const cup = (rand() - 0.5) * 0.16;
      const outline = place(petalOutline(bloom.width * (0.94 + rand() * 0.12), bloom.notch), x, y, angle, size);
      tip.line([...outline, outline[0]], 2.4 * scale + 0.6, 0);
      tip.fill(outline, (px, py) => {
        const [u, v] = local(px, py);
        const across = u / bloom.width;
        // Dark throat, silky lines, a rim that turns into the light.
        return 0.03 + smoothstep(0.1, 0.95, -v) * 0.42 + (silk(u + 9, v + 9) - 0.5) * 0.24 + across * cup - across * across * 0.1 + row * 0.08;
      });
    }
  }
  const core = bloom.core * scale;
  tip.fill(ellipse(x, y, core * 1.16), 0, 0.5);
  tip.fill(ellipse(x, y, core), (px, py) => 0.62 - ((px - x) * 0.3 + (py - y) * 0.6) / core * 0.4);
  for (let i = 0; i < 90; i++) {
    const a = i * 2.39996;
    const d = Math.sqrt(i / 90) * core * 1.02;
    const r = core * (0.05 + rand() * 0.05) + 0.5;
    const [px, py] = [x + Math.cos(a) * d, y + Math.sin(a) * d];
    tip.fill(ellipse(px, py + r * 0.5, r * 1.1, r * 1.1, 0, 10), 0.18).fill(ellipse(px, py, r, r, 0, 10), 0.98);
  }
  if (bloom.petals < 9) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU + rand() * 0.3;
      const d = core * (1.5 + rand() * 1.1);
      const end: Pt = [x + Math.cos(a) * d, y + Math.sin(a) * d];
      tip.line([[x, y], end], 1.7 * scale + 0.4, 0.85).fill(ellipse(end[0], end[1], 5.5 * scale, 4 * scale, a, 14), 1);
    }
  }
}

export const flowerTip = (variant: number) => () =>
  paintTip(`flower-${variant}`, S, S, (tip) => paintBloom(tip, C, C, 1, BLOOMS[variant % 4], 0x88 + variant * 7), two);

/** Rose seen from above: wrapped petals, dark between the folds and light along every lip. */
export const roseTip = (variant: number) => () =>
  paintTip(`rose-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x705e + variant * 131);
    for (const a of [0.5, 2.7, 4.4]) paintLeaf(tip, C + Math.cos(a) * 104, C + Math.sin(a) * 104, 146, a + Math.PI / 2, { shape: LEAVES[3], light: 0.12 });
    const rings = 8;
    for (let ring = 0; ring < rings; ring++) {
      const k = ring / (rings - 1);
      const radius = 176 * (1 - k) ** 0.9 + 16;
      const count = [5, 5, 5, 4, 4, 3, 3, 2][ring];
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * TAU + ring * 0.77 + variant * 0.6 + (rand() - 0.5) * 0.3;
        const hub: Pt = [C + Math.cos(angle) * radius * 0.4, C + Math.sin(angle) * radius * 0.4];
        const rx = radius * (0.62 + rand() * 0.05);
        const ry = radius * (0.78 + rand() * 0.08);
        const wave = rand() * TAU;
        const outline = ellipse(0, 0, 1, 1, 0, 56).map(([px, py]): Pt => {
          const a = Math.atan2(py, px);
          const ruffle = 1 + 0.035 * Math.sin(a * 5 + wave) + 0.05 * Math.max(0, Math.cos(a)) * Math.sin(a * 3 + wave);
          return place([[px * rx * ruffle, py * ry * ruffle]], hub[0], hub[1], angle)[0];
        });
        const tone: Tone = (x, y) => {
          const d = Math.hypot(x - C, y - C) / (radius * 1.02);
          const facing = -(Math.cos(angle) * 0.35 + Math.sin(angle) * 0.75) * 0.2;
          return 0.02 + smoothstep(0.45, 1, d) ** 1.7 * 0.72 + facing + k * 0.04;
        };
        tip.line([...outline, outline[0]], 5, 0, 0.55);
        tip.fill(outline, tone);
        const lip = outline.filter((_, n) => n < 15 || n > 41);
        const ordered = [...lip.slice(15), ...lip.slice(0, 15)];
        tip.line(ordered, (t) => 5 * Math.sin(Math.PI * t) + 0.4, 0.8, 0.75);
      }
    }
    tip.line(Array.from({ length: 40 }, (_, i): Pt => {
      const a = (i / 39) * TAU * 1.5 + variant;
      return [C + Math.cos(a) * i * 0.4, C + Math.sin(a) * i * 0.4];
    }), 4, 0.04);
  }, two);

export const ivyRibbonTip = () =>
  paintTip('ivy-ribbon', S, 1024, (tip) => {
    const rand = createPrng(0x1f4);
    const stem = (y: number) => C + Math.sin((y / 1024) * TAU) * 36 + Math.sin((y / 1024) * TAU * 3) * 13;
    const half: Pt[] = [
      ...curve([0, 0], [0.16, 0.16], [0.5, 0.1], [0.64, -0.2], 12),
      ...curve([0.64, -0.2], [0.46, -0.3], [0.36, -0.36], [0.31, -0.48], 8),
      ...curve([0.31, -0.48], [0.28, -0.74], [0.1, -0.94], [0, -1.1], 12),
    ];
    const outline: Pt[] = [...half, ...half.map(([x, y]): Pt => [-x, y]).reverse()];
    const vine = (offset: number, width: number, light: number) =>
      tip.line(Array.from({ length: 129 }, (_, i): Pt => [stem(i * 8) + Math.sin((i / 128) * TAU * 4 + offset) * offset * 5, i * 8]), width,
        (x, y) => light + smoothstep(4, -4, x - stem(y)) * 0.25);
    vine(2.1, 6, 0.02);
    const leaf = (x: number, y: number, angle: number, size: number, light: number) => {
      const base: Pt = place([[0, -0.3]], x, y, angle, size)[0];
      const local = toLocal(base[0], base[1], angle, size);
      tip.line(curve([x, y], [x + (base[0] - x) * 0.2, y + 12], [base[0], base[1] + 8], base, 8), 5, 0.12);
      const shape = place(outline, base[0], base[1], angle, size);
      tip.line([...shape, shape[0]], 5, 0, 0.7);
      tip.fill(shape, (px, py) => {
        const [u, v] = local(px, py);
        const lobe = Math.min(Math.abs(u), Math.abs(v + 0.12 - Math.abs(u) * 0.42) * 0.9);
        return light + (u < 0 ? 0.13 : 0) + smoothstep(0, 0.2, lobe) * 0.16 - (v + 0.5) * 0.08;
      });
      const at = (px: number, py: number) => place([[px, py]], base[0], base[1], angle, size)[0];
      for (const [px, py] of [[0, -1], [-0.52, -0.2], [0.52, -0.2], [-0.24, -0.62], [0.24, -0.62]]) {
        const from = Math.abs(px) === 0.24 ? at(0, -0.36) : at(0, 0);
        tip.line([from, at(px, py)], (t) => 3.6 * (1 - t) + 0.8, light + 0.45);
      }
    };
    for (let i = 0; i < 34; i++) {
      const front = i >= 14;
      const y = front ? ((i - 14) / 20) * 1024 + 12 : (i / 14) * 1024;
      const side = i % 2 ? 1 : -1;
      if (i === 14) vine(0.6, 10, 0.12);
      leaf(stem(y), y, side * (0.7 + rand() * 1.1), front ? 78 + rand() * 48 : 62 + rand() * 24, front ? 0.16 + rand() * 0.2 : 0.02);
    }
  }, { twoColor: true, wrap: true });

// ---------------------------------------------------------------------------------------------
// Sky, stone and water
// ---------------------------------------------------------------------------------------------

/** Heaps on heaps, lit as a solid shape: crisp cauliflower tops and a base that melts away. */
export const cumulusTip = (variant: number) => () =>
  paintTip(`cumulus-${variant}`, S, S, (tip) => {
    const rand = createPrng(0xc10 + variant * 139);
    const balls: Array<{ x: number; y: number; z: number; r: number }> = [];
    for (let i = 0; i < 9; i++) {
      const u = (i + 0.5) / 9;
      const lift = Math.sin(Math.PI * u) ** 0.8;
      balls.push({ x: 92 + u * 328 + (rand() - 0.5) * 30, y: 330 - lift * (50 + rand() * 100), z: rand() * 22, r: 46 + lift * 38 * (0.6 + rand() * 0.6) });
    }
    for (let level = 0, from = 0; level < 2; level++) {
      const parents = balls.slice(from);
      from = balls.length;
      for (const p of parents) {
        for (let i = 0; i < (level ? 7 : 9); i++) {
          const a = -Math.PI * (rand() * 1.24 - 0.12);
          const out = 0.55 + rand() * 0.42;
          const r = p.r * (0.34 + rand() * 0.24);
          balls.push({ x: p.x + Math.cos(a) * p.r * out, y: p.y + Math.sin(a) * p.r * out, z: p.z + p.r * Math.sqrt(1 - out * out) * 0.9, r });
        }
      }
    }
    const height = new Float32Array(S * S).fill(-1);
    const noise = makeCloudNoise(0x361 + variant, 34, 34, 5);
    const field = new Float32Array(S * S);
    for (let i = 0; i < field.length; i++) field[i] = noise(i % S, (i / S) | 0);
    const fluff = (x: number, y: number) => field[(y | 0) * S + (x | 0)];
    for (const b of balls) {
      const r = b.r * 1.15;
      for (let y = Math.max(0, Math.floor(b.y - r)); y < Math.min(S, b.y + r); y++) {
        for (let x = Math.max(0, Math.floor(b.x - r)); x < Math.min(S, b.x + r); x++) {
          const rr = b.r * (0.9 + (fluff(x, y) - 0.5) * 0.2);
          const d2 = (x - b.x) ** 2 + (y - b.y) ** 2;
          if (d2 < rr * rr) height[y * S + x] = Math.max(height[y * S + x], b.z + Math.sqrt(rr * rr - d2));
        }
      }
    }
    // Vapor has no hard creases: soften the solid before it is lit, but keep its outline.
    const solid = height.slice();
    const soft = height.map((h) => Math.max(0, h));
    for (let pass = 0; pass < 4; pass++) {
      const from = soft.slice();
      const step = pass % 2 ? S : 1;
      for (let i = 0; i < soft.length; i++) {
        let sum = 0;
        for (let k = -6; k <= 6; k++) sum += from[Math.min(soft.length - 1, Math.max(0, i + k * step))];
        soft[i] = sum / 13;
      }
    }
    height.set(soft.map((h, i) => h * 0.72 + Math.max(0, solid[i]) * 0.28));
    const inside = (x: number, y: number) => solid[Math.min(S - 1, Math.max(0, y)) * S + Math.min(S - 1, Math.max(0, x))] > 0;
    const at = (x: number, y: number) => Math.max(0, height[Math.min(S - 1, Math.max(0, y)) * S + Math.min(S - 1, Math.max(0, x))]);
    paintPixels(tip, (fx, fy) => {
      const x = fx | 0;
      const y = fy | 0;
      let cover = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) cover += inside(x + dx, y + dy) ? 0.2 : 0;
      if (!cover) return null;
      const gx = at(x + 5, y) - at(x - 5, y);
      const gy = at(x, y + 5) - at(x, y - 5);
      const len = Math.hypot(gx, gy, 7);
      const lit = (-gx * -0.42 + gy * 0.78 + 7 * 0.42) / len;
      const base = smoothstep(250, 420, y);
      // Main color is the light, the sub color the shade.
      const shade = clamp01(0.62 - lit * 0.6) * 0.86 + base * 0.3 + (fluff(x + 90, y) - 0.5) * 0.1;
      return [cover * (1 - smoothstep(330, 430, y + (fluff(x, y) - 0.5) * 70)), shade];
    });
  }, two);

/** Thin torn cloud, denser along drifting ridges. */
export const wispTip = (variant: number) => () =>
  paintTip(`wisp-${variant}`, S, S, (tip) => {
    const wx = makeCloudNoise(0x301 + variant * 17, 170);
    const wy = makeCloudNoise(0x311 + variant * 17, 170);
    const body = makeCloudNoise(0x321 + variant * 17, 130, 84, 6);
    tip.each((x, y) => {
      const px = x + (wx(x, y) - 0.5) * 160;
      const py = y + (wy(x, y) - 0.5) * 160;
      const r = Math.hypot(x - C, (y - C) * 1.25) / 250;
      return (1 - smoothstep(0.1, 1, r)) ** 1.15 * smoothstep(0.24, 0.86, body(px, py)) ** 1.15;
    });
  });

/** Smoke: folded sheets that thin out to threads. */
export const smokeTip = (variant: number) => () =>
  paintTip(`smoke-${variant}`, S, S, (tip) => {
    const wx = makeCloudNoise(0x331 + variant * 23, 190, 190, 3);
    const wy = makeCloudNoise(0x341 + variant * 23, 190, 190, 3);
    const sheet = makeCloudNoise(0x351 + variant * 23, 170, 170, 3);
    tip.each((x, y) => {
      const px = x + (wx(x, y) - 0.5) * 330;
      const py = y + (wy(x, y) - 0.5) * 330;
      const fold = 1 - Math.abs(sheet(px, py) - 0.5) * 2;
      const thread = 1 - Math.abs(sheet(px * 1.7 + 70, py * 1.7) - 0.5) * 2;
      const r = Math.hypot(x - C, y - C) / 250;
      return (1 - smoothstep(0.12, 1, r)) ** 1.2 * clamp01(0.1 + fold ** 2.4 * 0.56 + thread ** 6 * 0.13);
    });
  });

export const starsTip = (variant: number) => () =>
  paintTip(`stars-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x2a7 + variant * 383);
    const dust = makeCloudNoise(0x2b7 + variant, 150);
    const stars = Array.from({ length: 240 }, () => {
      const [x, y] = [14 + rand() * 484, 14 + rand() * 484];
      const dense = dust(x, y);
      return { x, y, r: 0.7 + rand() ** 20 * 6, a: clamp01((0.2 + rand() * 0.8) * (0.35 + dense)) };
    });
    tip.each((x, y) => {
      const r = Math.hypot(x - C, y - C) / 250;
      return 0.05 * smoothstep(0.5, 1, dust(x, y)) * (1 - smoothstep(0.4, 1, r));
    });
    for (const s of stars) {
      for (const [k, a] of [[5, 0.05], [3, 0.12], [1.8, 0.3]]) if (s.r > 1.8) tip.fill(ellipse(s.x, s.y, s.r * k, s.r * k, 0, 24), 0, a * s.a);
      if (s.r > 3.4) {
        for (const a of [0, Math.PI / 2]) {
          const reach = s.r * 6;
          tip.line([[s.x - Math.cos(a) * reach, s.y - Math.sin(a) * reach], [s.x, s.y], [s.x + Math.cos(a) * reach, s.y + Math.sin(a) * reach]],
            (t) => 1.7 * (1 - Math.abs(t * 2 - 1)) + 0.2, 0, 0.7);
        }
      }
      tip.fill(ellipse(s.x, s.y, s.r, s.r, 0, 14), 0, s.a);
    }
  });

/** Boulder: the space under a dozen random planes, so every face catches its own light. */
export const rockTip = (variant: number) => () =>
  paintTip(`rock-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x60c + variant * 271);
    const planes = Array.from({ length: 19 }, (_, i) => {
      const a = (i / 19) * TAU * 2.6 + rand() * 0.5;
      const tilt = i < 9 ? 0.85 + rand() * 0.5 : 0.15 + rand() * 0.6;
      const n = [Math.cos(a) * Math.sin(tilt), Math.sin(a) * Math.sin(tilt) * 1.1, Math.cos(tilt)];
      return { n, d: (0.76 + rand() * 0.2) * (i < 9 ? 1 : 0.86) };
    });
    const crack = makeCloudNoise(0x61c + variant, 70, 70, 5);
    const rough = makeCloudNoise(0x62c + variant, 14, 14, 3);
    const squash = [1.3, 1.05, 1.6][variant % 3];
    const surface = (x: number, y: number) => {
      const wobble = (crack(x, y) - 0.5) * 0.1;
      const u = (x - C) / 236;
      const v = ((y - C - 10) / 236) * squash;
      let z = Infinity;
      let face = planes[0];
      let second = Infinity;
      for (const p of planes) {
        const h = (p.d + wobble - p.n[0] * u - p.n[1] * v) / p.n[2];
        if (h < z) [second, z, face] = [z, h, p];
        else if (h < second) second = h;
      }
      return { z, face, ridge: second - z };
    };
    paintPixels(tip, (x, y) => {
      const { z, face, ridge } = surface(x, y);
      if (z <= -0.02) return null;
      const lit = face.n[0] * -0.42 + face.n[1] * -0.74 + face.n[2] * 0.4;
      const line = Math.abs(crack(x * 0.8 + 40, y * 0.8) - 0.5);
      const tone = 0.1 + smoothstep(-0.55, 0.95, lit) * 0.72 + (rough(x, y) - 0.5) * 0.2 + (1 - smoothstep(0, 0.03, ridge)) * 0.14
        - (1 - smoothstep(0.004, 0.02, line)) * 0.24;
      return [smoothstep(-0.02, 0.02, z), tone];
    });
  }, two);

/** Flat glints and ripples of a water surface, wide near the viewer and thin far away. */
export const waterTip = (variant: number) => () =>
  paintTip(`water-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x3a7e + variant * 91);
    for (let i = 0; i < 30; i++) {
      const v = rand();
      const y = 60 + v * 392;
      const half = (24 + rand() ** 1.6 * 150) * (0.5 + v * 0.7);
      const x = C + (rand() - 0.5) * (400 - half);
      const sway = (rand() - 0.5) * 12;
      const thick = 1.6 + rand() * 7 * (0.3 + v);
      const path = curve([x - half, y], [x - half * 0.3, y - sway], [x + half * 0.3, y + sway], [x + half, y - sway * 0.4], 26);
      const phase = rand() * TAU;
      const light = rand() < 0.4 ? 0.95 : rand() * 0.4;
      tip.line(path, (t) => thick * Math.sin(Math.PI * t) * (0.55 + 0.45 * Math.sin(t * 9 + phase)) + 0.3, light, 0.55 + rand() * 0.45);
    }
  }, two);

// ---------------------------------------------------------------------------------------------
// Clothing and jewelry: ribbons
// ---------------------------------------------------------------------------------------------

/** Light on a round bar at `v` from -1 (left edge) to 1: a dark rim, a soft body, a bright line. */
const barLight = (v: number, polish = 1) =>
  0.1 + 0.5 * Math.sqrt(Math.max(0, 1 - v * v)) - v * 0.16
  + polish * (0.62 * Math.exp(-(((v + 0.34) / 0.17) ** 2)) + 0.2 * Math.exp(-(((v - 0.68) / 0.12) ** 2)) - 0.2 * Math.exp(-(((v - 0.22) / 0.2) ** 2)));

/** Fine lace: hexagon net, corded flowers and leaves, a scalloped edge with small loops. */
export const laceRibbonTip = () =>
  paintTip('lace-ribbon', S, S, (tip) => {
    const edge = (y: number) => 424 + 62 * Math.abs(Math.sin((y / S) * TAU)) ** 0.75;
    const cell = S / 26;
    // The net only fills the inside of the scallops.
    paintPixels(tip, (x, y) => {
      if (x < 40 || x > edge(y)) return null;
      let first = Infinity;
      let second = Infinity;
      const row = Math.round(y / cell);
      for (let r = row - 1; r <= row + 1; r++) {
        const shift = r & 1 ? 0.5 : 0;
        const col = Math.round(x / (cell * 1.155) - shift);
        for (let c = col - 1; c <= col + 1; c++) {
          const d = Math.hypot(x - (c + shift) * cell * 1.155, y - r * cell);
          if (d < first) [second, first] = [first, d];
          else if (d < second) second = d;
        }
      }
      return [0.1 + 0.68 * (1 - smoothstep(1.3, 3.2, second - first)), 0.18];
    });
    const cord = (path: Pt[], width: number) => {
      tip.line(path, width + 3, 0).line(path, width, (x, y) => 0.3 + 0.5 * smoothstep(-1, 1, Math.sin((x + y) * 0.9)));
    };
    const petal = (x: number, y: number, angle: number, long: number, wide: number) => {
      const shape = place(leafOutline(wide, 0.6), x, y, angle, long);
      const local = toLocal(x, y, angle, long);
      tip.fill(shape, (px, py) => 0.32 + 0.3 * smoothstep(-0.2, 0.9, Math.sin((local(px, py)[1] * 1.2 + Math.abs(local(px, py)[0])) * 44)), 0.96);
      cord([...shape, shape[0]], 3.4);
      tip.erase(place(ellipse(0, -0.46, wide * 0.24, 0.15, 0, 18), x, y, angle, long));
    };
    const flower = (x: number, y: number, r: number, petals: number, turn: number) => {
      for (let i = 0; i < petals; i++) petal(x, y, turn + (i / petals) * TAU, r, 0.27);
      tip.fill(ellipse(x, y, r * 0.23), 0.5);
      cord([...ellipse(x, y, r * 0.23, r * 0.23, 0, 24), [x + r * 0.23, y]], 3);
      tip.erase(ellipse(x, y, r * 0.1, r * 0.1, 0, 14));
    };
    for (const base of [0, 256]) {
      const vine = Array.from({ length: 33 }, (_, k): Pt => [132 + 30 * Math.sin((k / 32) * TAU), base + k * 8]);
      cord(vine, 4.5);
      for (const [k, side] of [[2, 1], [14, -1], [18, 1], [30, -1]]) petal(vine[k][0], vine[k][1], Math.PI / 2 + side * 0.75 + (side < 0 ? 0 : Math.PI), 54, 0.24);
      flower(322, base + 128, 98, 8, 0.2);
      flower(166, base + 64, 40, 6, 0);
      flower(98, base + 192, 32, 6, 0.5);
      for (const dy of [-92, 92]) flower(398, base + 128 + dy * 0.76, 26, 5, dy);
    }
    for (const x of [16, 36]) cord([[x, 0], [x, S]], 5);
    for (let i = 0; i < 26; i++) tip.line([[16, i * cell], [36, i * cell + cell / 2]], 3, 0.4);
    const rim = Array.from({ length: 129 }, (_, i): Pt => [edge(i * 4), i * 4]);
    cord(rim, 7);
    for (let i = 0; i < 32; i++) {
      const y = i * 16 + 8;
      const loop = ellipse(edge(y) + 9, y, 8, 7, 0, 18);
      tip.line([...loop, loop[0]], 3.2, 0.35);
    }
  }, { twoColor: true, wrap: true, repeat: 2 });

/** Gathered cloth: narrow pleats at the seam that open into soft folds at the hem. */
export const frillRibbonTip = () =>
  paintTip('frill-ribbon', S, S, (tip) => {
    const phase = (y: number, u: number) => (y / S) * TAU * 3 + Math.sin((y / S) * TAU) * 0.8 + u * 0.55 * Math.sin((y / S) * TAU * 2);
    const hem = (y: number) => 446 + 34 * Math.sin(phase(y, 1)) + 12 * Math.sin(phase(y, 1) * 2 + 1);
    const weave = makeNoise(0x771, 5, 200);
    paintPixels(tip, (x, y) => {
      const end = hem(y);
      if (x < 22 || x > end) return null;
      const u = (x - 70) / (end - 70);
      const p = phase(y, clamp01(u));
      let tone: number;
      if (u < 0) tone = 0.42 + 0.3 * Math.sin((y / S) * TAU * 24 + Math.sin(p) * 2) * smoothstep(20, 60, x);
      else {
        const fold = Math.sin(p - 0.6);
        const pleat = Math.sin((y / S) * TAU * 24 + Math.sin(p) * 2) * (1 - smoothstep(0, 0.4, u));
        const deep = smoothstep(-0.2, -1, Math.sin(p + 0.5)) * smoothstep(0.1, 0.7, u);
        tone = 0.52 + fold * 0.27 * smoothstep(0, 0.35, u) + pleat * 0.26 - deep * 0.34 - (1 - smoothstep(0, 0.09, u)) * 0.24;
      }
      const stitched = Math.abs(end - x - 17) < 1.6 && Math.sin((y / S) * TAU * 40) > -0.4 ? -0.34 : 0;
      const border = end - x < 4 || x < 26 ? -0.4 : 0;
      return [Math.min(1, end - x, x - 22), tone + (weave(x, y) - 0.5) * 0.05 + stitched + border];
    });
    for (let i = 0; i < 16; i++) tip.line([[70, i * 32 + 6], [70, i * 32 + 24]], 5, 0.95);
  }, { twoColor: true, repeat: 2 });

export const stitchRibbonTip = () =>
  paintTip('stitch-ribbon', 128, 256, (tip) => {
    const thread: Pt[] = [[64, 48], [64, 208]];
    for (const y of [36, 220]) tip.fill(ellipse(64, y, 19, 15), 0, 0.55);
    tip.line(thread, 54, 0);
    tip.line(thread, 44, (x, y) => barLight((x - 64) / 24, 0.4) + 0.26 * Math.sin((y + (x - 64) * 0.9) * 0.26));
  }, two);

/** Linked chain: one link lies flat, the next stands on its edge. */
export const chainRibbonTip = () =>
  paintTip('chain-ribbon', S / 2, S, (tip) => {
    const loop = [...ellipse(128, 180, 80, 150, 0, 80), [208, 180] as Pt];
    const bar: Pt[] = [[128, 304], [128, 568]];
    tip.line(loop, 56, 0);
    tip.line(loop, 45, (x, y) => barLight(((Math.hypot((x - 128) / 80, (y - 180) / 150) - 1) * 100 * (x < 128 ? -1 : 1)) / 23));
    // The standing link shows its near side, so it covers the flat one at both ends.
    tip.line(bar, 58, 0);
    tip.line(bar, 46, (x, y) => barLight((x - 128) / 23) - 0.34 * (smoothstep(330, 292, y) + smoothstep(542, 580, y)));
  }, { twoColor: true, wrap: true });

export const pearlRibbonTip = () =>
  paintTip('pearl-ribbon', S / 2, S / 2, (tip) => {
    const bead = (y: number, r: number) =>
      tip.fill(ellipse(128, y, r, r, 0, 72), (px, py) => {
        const u = (px - 128) / r;
        const v = (py - y) / r;
        const z = Math.sqrt(Math.max(0, 1 - u * u - v * v));
        const lit = clamp01(-u * 0.44 - v * 0.6 + z * 0.66);
        const back = Math.exp(-(((u - 0.42) ** 2 + (v - 0.56) ** 2) / 0.1)) * 0.3;
        const shine = Math.exp(-(((u + 0.36) ** 2 + (v + 0.42) ** 2) / 0.02)) * 0.7;
        return (z < 0.2 ? 0 : 0.14) + lit * 0.66 + back + shine;
      });
    tip.line([[128, 0], [128, 256]], 9, 0.1);
    bead(0, 25);
    bead(256, 25);
    bead(128, 107);
  }, { twoColor: true, repeat: 2 });

/** Three-ply rope: every ply is round, made of finer twisted yarn. */
export const ropeRibbonTip = () =>
  paintTip('rope-ribbon', S / 2, S / 2, (tip) => {
    const fiber = makeNoise(0x8a1, 60, 3.4);
    paintPixels(tip, (x, y) => {
      const u = (x - 128) / 112;
      const turn = y / 128 + Math.asin(Math.max(-1, Math.min(1, u))) * 0.42;
      const ply = (((turn % 1) + 1) % 1) * 2 - 1;
      const bulge = 1 - 0.13 * ply * ply;
      if (Math.abs(u) > bulge) return null;
      const round = Math.sqrt(1 - ply * ply);
      const yarn = 0.5 + 0.5 * Math.sin((y / 128 - u * 1.5 + ply * 0.3) * TAU * 5);
      const tone = 0.02 + round * 0.46 * (1.05 - u * 0.4) + yarn * 0.24 * round + (fiber(x + y * 0.8, y - x * 0.9) - 0.5) * 0.24 * round - Math.abs(u) ** 3 * 0.24;
      return [Math.min(1, (bulge - Math.abs(u)) * 60), tone];
    });
  }, { twoColor: true, repeat: 2 });

/** Plaited hair: locks that cross from side to side, every one drawn hair by hair. */
export const braidRibbonTip = () =>
  paintTip('braid-ribbon', S / 2, S / 2, (tip) => {
    const rand = createPrng(0xb4a1d);
    tip.fill([[84, 0], [172, 0], [172, 256], [84, 256]], 0);
    const lock = (y: number, side: number) => {
      const X = (v: number) => 128 + side * v;
      // From the outer edge, where the lock comes out from below, down to the middle.
      const spine = curve([X(50), y - 96], [X(112), y - 40], [X(74), y + 34], [X(-22), y + 78], 30);
      const width = (t: number) => 94 * Math.sin(Math.PI * (0.16 + t * 0.76)) ** 0.75;
      tip.line(spine, (t) => width(t) + 8, 0);
      tip.line(spine, width, 0.06);
      for (let i = 0; i < 56; i++) {
        const k = (i / 55) * 2 - 1;
        const path = spine.map(([x, yy], n): Pt => {
          const [bx, by] = spine[Math.max(0, n - 1)];
          const [ex, ey] = spine[Math.min(30, n + 1)];
          const l = Math.hypot(ex - bx, ey - by) || 1;
          const off = k * width(n / 30) * 0.48;
          return [x - ((ey - by) / l) * off, yy + ((ex - bx) / l) * off];
        }).slice(Math.round(rand() * 4));
        const shine = rand();
        tip.line(path, 1.3 + rand() * 1.9, (_, py) => {
          const t = (py - y + 96) / 174;
          return 0.06 + shine * 0.16 + Math.exp(-(((t - 0.4) / 0.2) ** 2)) * (0.4 + shine * 0.36) - Math.abs(k) ** 3 * 0.2;
        });
      }
    };
    for (let i = -3; i <= 6; i++) lock(i * 64, i % 2 ? 1 : -1);
  }, { twoColor: true, repeat: 2 });

export const zipperRibbonTip = () =>
  paintTip('zipper-ribbon', S / 2, S / 4, (tip) => {
    paintPixels(tip, (x, y) => {
      const u = Math.abs(x - 128);
      if (u > 120) return null;
      const twill = Math.sin(((x + y * (x < 128 ? 1 : -1)) / 128) * TAU * 16);
      const cord = u < 74 ? 0.14 * Math.sqrt(Math.max(0, 1 - ((u - 62) / 11) ** 2)) : 0;
      return [Math.min(1, 120 - u), 0.17 + twill * 0.06 + cord - (u > 114 ? 0.12 : 0) - (u < 20 ? 0.17 : 0)];
    });
    for (const x of [26, 230]) tip.line([[x, 8], [x, 26]], 4, 0.62).line([[x, 40], [x, 58]], 4, 0.62).line([[x, 72], [x, 90]], 4, 0.62).line([[x, 104], [x, 122]], 4, 0.62);
    const tooth = (y: number, side: number) => {
      const x = (v: number) => 128 + side * v * 1.45;
      const shape: Pt[] = [
        ...curve([x(46), y - 13], [x(26), y - 14], [x(8), y - 9], [x(-8), y - 17], 8),
        ...curve([x(-8), y - 17], [x(-21), y - 15], [x(-21), y + 15], [x(-8), y + 17], 10),
        ...curve([x(-8), y + 17], [x(8), y + 9], [x(26), y + 14], [x(46), y + 13], 8),
      ];
      tip.line([...shape, shape[0]], 6, 0);
      tip.fill(shape, (_, py) => barLight((py - y) / 16));
      tip.fill(ellipse(x(-7), y + 1, 5, 6, 0, 16), 0.08);
    };
    for (const y of [16, 80]) tooth(y, -1);
    for (const y of [48, 112]) tooth(y, 1);
  }, { twoColor: true, wrap: true, repeat: 4 });

/** Stocking stitch: every V is a loop of two-ply yarn with a little fuzz. */
export const knitRibbonTip = () =>
  paintTip('knit-ribbon', S, S / 4, (tip) => {
    const rand = createPrng(0x4e17);
    tip.fill([[0, 0], [S, 0], [S, 128], [0, 128]], 0);
    const fuzz = Array.from({ length: 24 }, () => [rand(), rand(), rand()]);
    for (let row = -1; row <= 3; row++) {
      for (let col = 0; col < 6; col++) {
        for (const side of [-1, 1]) {
          const x = ((col + 0.5) * S) / 6 + side * 20.5;
          const y = row * 64 + 20;
          const angle = side * 0.46;
          const local = toLocal(x, y, angle, 1);
          tip.fill(ellipse(x, y, 25, 53, angle, 40), 0);
          tip.fill(ellipse(x, y, 21.5, 49, angle, 40), (px, py) => {
            const [u, v] = local(px, py);
            const across = u / 22;
            const ply = Math.sin((v + across * 11 * side) * 0.42);
            return 0.1 + 0.52 * Math.sqrt(Math.max(0, 1 - across * across)) + ply * 0.15 - (px - x) * 0.006 - (v / 49) ** 4 * 0.25;
          });
          // The same few hairs in every row, so the pattern closes.
          for (const [a, b, c] of fuzz.slice((col * 2 + (side + 1) / 2) * 2, (col * 2 + (side + 1) / 2) * 2 + 2)) {
            const from: Pt = [x + (a - 0.5) * 26, y + (b - 0.5) * 60];
            tip.line([from, [from[0] + Math.cos(c * TAU) * 16, from[1] + Math.sin(c * TAU) * 16]], 1.2, 0.65, 0.55);
          }
        }
      }
    }
  }, { twoColor: true, repeat: 8 });

// ---------------------------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------------------------

export const sparkleTip = (variant: number) => () =>
  paintTip(`sparkle-${variant}`, S, S, (tip) => {
    const v = variant % 4;
    const long = 250;
    const wide = [250, 150, 250, 190][v];
    tip.each((x, y) => {
      const dx = Math.abs(x - C);
      const dy = Math.abs(y - C);
      const r = Math.hypot(dx, dy);
      const ray = (along: number, across: number, reach: number) =>
        clamp01(1 - along / reach) ** 1.5 * Math.exp(-((across / (1.2 + 9 * clamp01(1 - along / reach) ** 2)) ** 2)) * 1.6;
      let light = Math.max(ray(dx, dy, wide), ray(dy, dx, long));
      if (v > 1) {
        const p = (dx + dy) * Math.SQRT1_2;
        const q = Math.abs(dx - dy) * Math.SQRT1_2;
        light = Math.max(light, ray(p, q, v === 2 ? 118 : 74));
      }
      const core = Math.exp(-((r / 21) ** 2)) * 1.5;
      const halo = 0.3 * Math.exp(-((r / 62) ** 2)) + (v === 0 ? 0.13 * Math.exp(-(((r - 112) / 7) ** 2)) : 0);
      return Math.max(light, core) + halo * clamp01(1 - r / 250);
    });
  });

/** A pinch of glowing dust; the hearts of the grains take the sub color. */
export const dustTip = (variant: number) => () =>
  paintTip(`dust-${variant}`, S, S, (tip) => {
    const rand = createPrng(0xd057 + variant * 67);
    for (let i = 0; i < 95; i++) {
      const a = rand() * TAU;
      const d = rand() ** 0.8 * 226;
      const x = C + Math.cos(a) * d;
      const y = C + Math.sin(a) * d;
      const r = 1.3 + rand() ** 5 * 11 * (1 - d / 300);
      for (const [k, o] of [[3.6, 0.07], [2.3, 0.15], [1.5, 0.32]]) tip.fill(ellipse(x, y, r * k, r * k, 0, 22), 0, o);
      tip.fill(ellipse(x, y, r, r, 0, 16), 0.45 + rand() * 0.55, 0.6 + rand() * 0.4);
      if (r > 5) for (const s of [0, 1]) {
        const reach = r * 5;
        tip.line([[x - (s ? 0 : reach), y - (s ? reach : 0)], [x, y], [x + (s ? 0 : reach), y + (s ? reach : 0)]], (t) => r * 0.55 * (1 - Math.abs(t * 2 - 1)) ** 1.6, 0.8, 0.9);
      }
    }
  }, two);

export const sakuraTip = (variant: number) => () =>
  paintTip(`sakura-${variant}`, S, S, (tip) => {
    if (variant === 4) {
      paintBloom(tip, C, C, 1, { petals: 5, rows: 1, width: 0.43, notch: 0.17, long: 236, core: 17 }, 0x5a4, 0.2);
      return;
    }
    // The same petal seen flat, turned, curled and nearly from its side.
    const squeeze = [1, 0.74, 0.52, 0.3][variant];
    const curl = [0.05, 0.2, -0.26, 0.3][variant];
    const bend = (p: Pt): Pt => [C + p[0] * squeeze * 456 + Math.sin(-p[1] * Math.PI) * curl * 200, 486 + p[1] * 456];
    const outline = petalOutline(0.4, 0.17).map(bend);
    const silk = makeNoise(0x5a7 + variant, 9, 170);
    tip.fill(outline, (x, y) => {
      const v = (486 - y) / 456;
      const u = (x - C - Math.sin(v * Math.PI) * curl * 200) / (squeeze * 182);
      const spread = u / (0.25 + v * 0.8);
      const turned = smoothstep(0.35, 1, u * Math.sign(curl)) * Math.abs(curl) * 1.6;
      return 0.05 + smoothstep(0, 0.8, v) * 0.5 + (silk(spread * 60 + 300, y) - 0.5) * 0.22 - turned * 0.5 + (1 - u * u) * 0.08;
    });
    if (variant === 2) {
      tip.fill([...curve(bend([0.31, -0.42]), bend([0.42, -0.6]), bend([0.42, -0.8]), bend([0.22, -0.96]), 14),
        ...curve(bend([0.22, -0.96]), bend([0.14, -0.8]), bend([0.16, -0.58]), bend([0.31, -0.42]), 14)], (_, y) => 0.7 + (y - 250) * 0.0008);
    }
  }, two);

export const heartTip = (variant: number) => () =>
  paintTip(`heart-${variant}`, S, S, (tip) => {
    const point = (a: number, k: number): Pt => [
      C + k * 14.4 * 16 * Math.sin(a) ** 3,
      236 - k * 14.4 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)),
    ];
    const heart = (k: number) => Array.from({ length: 120 }, (_, i) => point((i / 120) * TAU, k));
    if (variant === 0) {
      // Puffed up like a balloon: shells from the rim to the middle, each one turned more to the light.
      for (let i = 0; i <= 26; i++) {
        const k = 1 - (i / 26) * 0.92;
        const rise = Math.sqrt(1 - k * k);
        tip.fill(heart(k), (x, y) => 0.04 + rise * 0.3 + ((C - x) * 0.0007 + (236 - y) * 0.0012) * (0.35 + k) + (k > 0.93 ? 0.1 : 0), 1);
      }
      tip.fill(ellipse(146, 142, 50, 27, -0.7), 1, 0.82).fill(ellipse(98, 212, 12, 17, 0.2), 1, 0.7);
      tip.line(Array.from({ length: 24 }, (_, i) => point(0.7 + i * 0.075, 0.87)), (t) => 9 * Math.sin(Math.PI * t), 0.8, 0.5);
    } else {
      // Drawn with a loaded brush in two strokes.
      const wobble = makeNoise(0x4ea7, 30);
      for (const side of [0, 1]) {
        const path = Array.from({ length: 60 }, (_, i) => point(side ? TAU - (i / 59) * Math.PI : (i / 59) * Math.PI, 0.9));
        tip.line(path, (t) => 12 + 34 * Math.sin(Math.PI * t ** 0.8) * (0.75 + wobble(t * 200, side * 90) * 0.5), (x, y) => 0.1 + wobble(x * 0.5, y * 3) * 0.4);
      }
    }
  }, two);

export const butterflyTip = (variant: number) => () =>
  paintTip(`butterfly-${variant}`, S, S, (tip) => {
    const fold = [1, 0.62, 0.34][variant % 3];
    const wing = (side: number, squeeze: number) => {
      const at = (x: number, y: number): Pt => [C + side * x * squeeze, C + y + x * (side > 0 ? 0 : (1 - fold) * 0.24)];
      const shapes: Array<[Pt[], Pt]> = [
        [[...curve(at(6, 26), at(70, 40), at(150, 30), at(158, 92), 18), ...curve(at(158, 92), at(168, 160), at(112, 214), at(74, 190), 18), ...curve(at(74, 190), at(40, 160), at(20, 90), at(6, 26), 18)], at(6, 30)],
        [[...curve(at(6, -8), at(50, -120), at(140, -214), at(232, -196), 22), ...curve(at(232, -196), at(256, -150), at(206, -10), at(150, 38), 18), ...curve(at(150, 38), at(100, 52), at(40, 40), at(6, 18), 12)], at(6, 4)],
      ];
      for (const [shape, root] of shapes) {
        const reach = Math.max(...shape.map(([x, y]) => Math.hypot(x - root[0], y - root[1])));
        const middle: Pt = [shape.reduce((s, p) => s + p[0], 0) / shape.length, shape.reduce((s, p) => s + p[1], 0) / shape.length];
        const inner = (k: number) => shape.map(([x, y]): Pt => [middle[0] + (x - middle[0]) * k, middle[1] + (y - middle[1]) * k]);
        tip.fill(shape, 0);
        tip.fill(inner(0.8), (x, y) => 0.22 + 0.62 * smoothstep(0.1, 0.8, Math.hypot(x - root[0], y - root[1]) / reach) ** 1.2 - (side > 0 ? 0 : 0.12));
        for (let i = 0; i < 6; i++) {
          const target = shape[Math.round(shape.length * (0.22 + i * 0.105))];
          tip.line(curve(root, [root[0] + (middle[0] - root[0]) * 0.6, root[1] + (middle[1] - root[1]) * 0.6], middle.map((m, k) => m * 0.45 + target[k] * 0.55) as Pt, target, 16),
            (t) => 5 * (1 - t) + 2, 0);
        }
        for (let i = 0; i < 8; i++) {
          const p = shape[Math.round(shape.length * (0.2 + i * 0.075))];
          tip.fill(ellipse(middle[0] + (p[0] - middle[0]) * 0.905, middle[1] + (p[1] - middle[1]) * 0.905, 5.5 * Math.sqrt(squeeze), 5.5, 0, 14), 0.95);
        }
      }
    };
    wing(-1, fold);
    wing(1, 1 - (1 - fold) * 0.25);
    tip.line([[C, C - 44], [C, C + 104]], (t) => 8 + 11 * Math.sin(Math.PI * t ** 0.7), (x, y) => 0.06 + (Math.sin(y * 0.55) > 0.2 ? 0.2 : 0) + (x < C ? 0.1 : 0));
    tip.fill(ellipse(C, C - 52, 10, 11), 0.1);
    for (const side of [-1, 1]) {
      const feeler = curve([C + side * 4, C - 60], [C + side * 12, C - 110], [C + side * 34, C - 142], [C + side * 58, C - 154], 14);
      tip.line(feeler, 2.6, 0).fill(ellipse(feeler[14][0], feeler[14][1], 5), 0);
    }
  }, two);

/** Soap bubble: thin in the middle, swirling color near the rim, a window reflected twice. */
export const bubbleTip = (variant: number) => () =>
  paintTip(`bubble-${variant}`, S, S, (tip) => {
    const film = makeCloudNoise(0xb0b + variant * 9, 110, 110, 3);
    paintPixels(tip, (x, y) => {
      const u = (x - C) / 244;
      const v = (y - C) / 244;
      const r = Math.hypot(u, v);
      if (r > 1.01) return null;
      const swirl = film(x + Math.sin(v * 4) * 60, y + Math.sin(u * 4) * 60);
      const rim = smoothstep(0.55, 0.985, r) ** 2.6;
      const bands = 0.5 + 0.5 * Math.sin(r * 17 + swirl * 7);
      const edge = 1 - smoothstep(0.985, 1.005, r);
      return [(0.05 + rim * 0.78 + swirl * bands * 0.24 * smoothstep(0.2, 0.9, r)) * edge, bands * 0.55 + smoothstep(0.3, -0.7, v + u * 0.4) * 0.3];
    });
    const pane = (cx: number, cy: number, size: number, turn: number, opacity: number) => {
      const quad = (a: number, b: number) => place([[a, b], [a + 0.42, b + 0.03], [a + 0.4, b + 0.5], [a - 0.03, b + 0.47]], cx, cy, turn, size);
      for (const [a, b] of [[-0.46, -0.5], [0.04, -0.5], [-0.46, 0.04], [0.04, 0.04]]) tip.fill(quad(a, b), 1, opacity);
    };
    pane(166, 158, 76, -0.72, 0.92);
    pane(350, 362, 36, -0.72, 0.5);
  }, two);

/** Out-of-focus light: an uneven disc with a brighter rim. */
export const bokehTip = (sides: number) => () =>
  paintTip(`bokeh-${sides}`, S, S, (tip) => {
    const dirt = makeCloudNoise(0xb0e + sides, 90);
    tip.each((x, y) => {
      const dx = x - C;
      const dy = y - C;
      const step = sides ? TAU / sides : 1;
      const a = Math.atan2(dy, dx) + 0.2;
      const local = sides ? a - Math.round(a / step) * step : 0;
      // Real lenses round off the corners.
      const r = (Math.hypot(dx, dy) * (sides ? 0.35 + 0.65 * (Math.cos(local) / Math.cos(step / 2)) : 1)) / 240;
      const rings = 0.04 * Math.sin(r * 70);
      return (0.42 + rings + (dirt(x, y) - 0.5) * 0.16 + 0.5 * smoothstep(0.8, 0.95, r)) * (1 - smoothstep(0.955, 0.995, r));
    });
  });

/** Tongue of fire: hot heart in the sub color, licking edges in the main color. */
export const flameTip = (variant: number) => () =>
  paintTip(`flame-${variant}`, S, S, (tip) => {
    const swayX = makeCloudNoise(0xf1a + variant * 41, 130, 170, 3);
    const lick = makeCloudNoise(0xf2a + variant * 41, 52, 150, 4);
    paintPixels(tip, (x, y) => {
      const t = (486 - y) / 470;
      if (t < 0 || t > 1) return null;
      const px = x - C - (swayX(x * 0.4, y) - 0.5) * 330 * t;
      const half = 292 * t ** 0.62 * (1 - t) ** 1.12;
      const r = Math.abs(px) / Math.max(1, half);
      const field = 1 - r + (lick(x, y + variant * 40) - 0.5) * (0.35 + t * 1.5);
      const cover = smoothstep(0.02, 0.2, field) * smoothstep(0, 0.2, t);
      return cover > 0.004 ? [cover * (1 - t * 0.35), smoothstep(0.2, 0.95, field - t * 0.32)] : null;
    });
  }, two);

export const emberTip = (variant: number) => () =>
  paintTip(`ember-${variant}`, S, S, (tip) => {
    const rand = createPrng(0xe3b + variant * 97);
    for (let i = 0; i < 46; i++) {
      const x = 40 + rand() * 432;
      const y = 60 + rand() * 420;
      const w = 1.5 + rand() ** 4 * 10;
      const sway = (rand() - 0.5) * 34;
      const len = 6 + rand() ** 2 * 70 * (w < 6 ? 1 : 0.4);
      const path = curve([x, y], [x + sway * 0.2, y - len * 0.4], [x - sway * 0.4, y - len * 0.7], [x + sway * 0.5, y - len], 12);
      tip.line(path, (t) => w * 6 * (1 - t * 0.7), 0, 0.07).line(path, (t) => w * 3.2 * (1 - t * 0.7), 0, 0.2);
      tip.line(path, (t) => w * 1.5 * (1 - t) ** 0.8 + 0.5, 0.15, 0.95);
      tip.line(path.slice(0, 6), (t) => w * 0.85 * (1 - t), 1);
    }
  }, two);

/** Ribbon: a bolt that runs the whole length of the stroke and throws out branches. */
export const lightningRibbonTip = () =>
  paintTip('lightning-ribbon', S, 1024, (tip) => {
    const rand = createPrng(0x119);
    const bolt = (a: Pt, b: Pt, spread: number): Pt[] => {
      let path: Pt[] = [a, b];
      for (let s = spread; s > 2.5; s *= 0.54) {
        path = path.flatMap((p, i): Pt[] => {
          const q = path[i + 1];
          if (!q) return [p];
          const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
          const k = (rand() - 0.5) * 2 * s;
          const m = 0.36 + rand() * 0.28;
          return [p, [p[0] + (q[0] - p[0]) * m - ((q[1] - p[1]) / len) * k, p[1] + (q[1] - p[1]) * m + ((q[0] - p[0]) / len) * k]];
        });
      }
      return path;
    };
    const draw = (path: Pt[], w: number, fade: number) => {
      const at = (k: number) => (t: number) => w * k * (1 - t * fade);
      tip.line(path, at(9), 0, 0.06).line(path, at(5), 0, 0.12).line(path, at(2.6), 0, 0.34).line(path, at(1), 0.92);
    };
    const main = bolt([C, 0], [C, 1024], 92);
    for (let i = 0; i < 13; i++) {
      const from = main[Math.floor((0.03 + rand() * 0.84) * main.length)];
      const side = rand() < 0.5 ? -1 : 1;
      const end: Pt = [Math.max(24, Math.min(488, from[0] + side * (70 + rand() * 130))), from[1] + 60 + rand() * 120];
      const branch = bolt(from, end, 30);
      draw(branch, 4.6, 0.85);
      const twig = branch[Math.floor(branch.length * 0.5)];
      draw(bolt(twig, [Math.max(12, Math.min(500, twig[0] - side * 40)), twig[1] + 50], 14), 2.6, 0.85);
    }
    draw(main, 9, 0);
  }, { twoColor: true, wrap: true });

export const snowflakeTip = (variant: number) => () =>
  paintTip(`snowflake-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x5f0 + variant * 211);
    const rows = 4 + (variant % 3);
    const twigs = Array.from({ length: rows }, (_, i) => {
      const at = 0.2 + (i / rows) * 0.72;
      return { at, len: (0.12 + rand() * 0.26) * Math.sin(Math.PI * Math.min(0.92, at + 0.06)) ** 0.6 + 0.04, tiny: rand() };
    });
    const plate = 0.1 + rand() * 0.12;
    const L = 244;
    for (let arm = 0; arm < 6; arm++) {
      const a = (arm / 6) * TAU;
      const seg = (p: Pt, q: Pt, w: number) => {
        const path = place([p, q], C, C, a, L);
        tip.line(path, (t) => w * (1 - t * 0.55), 0.05).line(path, (t) => w * 0.55 * (1 - t * 0.6), 0.95);
      };
      seg([0, 0], [0, -1], 19);
      for (const t of twigs) {
        for (const side of [-1, 1]) {
          const end: Pt = [side * t.len * 0.866, -t.at - t.len * 0.5];
          seg([0, -t.at], end, 13);
          if (t.len > 0.15) {
            for (const k of [0.42, 0.7]) {
              const from: Pt = [end[0] * k, -t.at - t.len * 0.5 * k];
              const small = t.len * (0.2 + t.tiny * 0.2);
              seg(from, [from[0], from[1] - small], 8);
              seg(from, [from[0] + side * small * 0.866, from[1] + small * 0.5], 8);
            }
          }
        }
      }
      const facet = place([[0, 0], [-0.5 * plate * 1.6, -plate * 1.4], [0, -plate * 2], [0.5 * plate * 1.6, -plate * 1.4]], C, C, a, L);
      tip.fill(facet, 0.3 + (arm % 2) * 0.25, 0.75);
      tip.line([...facet, facet[0]], 3.4, 0.9);
    }
  }, two);

export const rainTip = () =>
  paintTip('rain', 64, S, (tip) => {
    tip.line([[32, 8], [32, 500]], (t) => 0.8 + 8 * t ** 2.4, 0, 0.55);
    tip.line([[31, 300], [31, 494]], (t) => 0.6 + 4.6 * t ** 2, 0, 0.95);
  });

/** Feather with separate barbs that part here and there, and down at the quill. */
export const featherTip = (variant: number) => () =>
  paintTip(`feather-${variant}`, S, S, (tip) => {
    const rand = createPrng(0xfea + variant * 59);
    const v = variant % 3;
    const bow = [46, -70, 24][v];
    const spine = curve([C - bow, 506], [C - bow * 1.2, 350], [C + bow * 0.2, 150], [C + bow, 14], 150);
    const wide = [118, 88, 140][v];
    for (const side of [-1, 1]) {
      let split = 0;
      for (let i = 26; i < 150; i++) {
        const t = i / 150;
        const [x, y] = spine[i];
        if (rand() < 0.045) split = 5 + rand() * 8;
        split *= 0.72;
        const reach = wide * (side > 0 ? 0.78 : 1) * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.89)) ** 0.62 * (0.95 + rand() * 0.07);
        const down = t < 0.3 ? (0.3 - t) * 3.3 : 0;
        const rise = 62 * (1 - down) + split * 2.4;
        const end: Pt = [x + side * reach * (1 - split * 0.012), y - rise + down * (rand() - 0.3) * 90];
        const light = (side < 0 ? 0.42 : 0.2) + (rand() - 0.5) * 0.14 + Math.sin(t * 44) * 0.04;
        const barb = curve([x, y], [x + side * reach * 0.3, y - 6], [x + side * reach * 0.8, y - rise * 0.5 + down * 26], end, 14);
        tip.line(barb, (k) => (down > 0.1 ? 1.8 : 5.2) * (1 - k * 0.75), (px) => light + smoothstep(0, reach, Math.abs(px - x)) * 0.3 - 0.05, 0.9);
      }
    }
    tip.line(spine, (t) => 9 * (1 - t) + 1.2, (x, y) => {
      const s = spine[Math.max(0, Math.min(150, Math.round(((506 - y) / 492) * 150)))];
      return x < s[0] ? 0.95 : 0.5;
    });
  }, two);

/** Paper scraps, seen flat, bent and rolled; the back of the paper takes the sub color. */
export const confettiTip = (variant: number) => () =>
  paintTip(`confetti-${variant}`, S, S, (tip) => {
    const v = variant % 4;
    if (v === 0) {
      tip.fill([...curve([96, 120], [200, 60], [320, 170], [424, 96], 20), ...curve([424, 96], [440, 230], [420, 300], [408, 392], 12), ...curve([408, 392], [300, 460], [190, 350], [84, 424], 20)],
        (x) => 0.12 + 0.34 * (0.5 + 0.5 * Math.sin((x - 80) * 0.017)));
    } else if (v === 1) {
      tip.fill(ellipse(C, C, 196, 116, 0.5, 64), (x, y) => 0.08 + clamp01((700 - x - y) / 420) * 0.45);
    } else if (v === 2) {
      // Curled streamer: the ribbon shows its front and back in turn.
      const turns = 2;
      const at = (t: number, w: number): Pt => [70 + t * 372 + w * 17, C + Math.cos(t * TAU * turns) * 130 + w * 26];
      for (const front of [false, true]) {
        for (let i = 0; i < 160; i++) {
          const t = i / 160;
          const slope = Math.sin(t * TAU * turns);
          if (slope > 0 !== front) continue;
          tip.fill([at(t, -1), at(t + 0.008, -1), at(t + 0.008, 1), at(t, 1)], front ? 0.08 + slope * 0.26 : 0.4 + slope * 0.2);
        }
      }
    } else {
      tip.fill([[120, 170], [300, 90], [392, 250], [210, 330]], 0.1);
      tip.fill([[210, 330], [392, 250], [404, 352], [240, 428]], 0.68);
    }
  }, two);
