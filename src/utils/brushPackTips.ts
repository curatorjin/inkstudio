/**
 * Tips and textures of the painting brushes in the brush pack. All of them are computed here:
 * nothing is taken from other programs or brush packs.
 *
 * A tip that turns with the stroke travels to the right (+X), so what lies side by side along Y
 * becomes the hairs and streaks of the stroke.
 */
import {
  clamp01,
  createPrng,
  makePeriodicGrid,
  samplePeriodic,
  smoothstep,
} from './proceduralBrushTips';
import { curve, ellipse, paintPaper, paintTip, type Pt } from './tipPainter';

const TAU = Math.PI * 2;
export const S = 512;
const C = S / 2;

export type Noise = (x: number, y: number) => number;

/** Smooth noise from 0 to 1 with details of about `cell` pixels. */
export function makeNoise(seed: number, cell: number, cellY = cell): Noise {
  const grid = makePeriodicGrid(64, createPrng(seed));
  return (x, y) => samplePeriodic(grid, 64, x / cell, y / cellY);
}

/** Layered noise, stretched so that it really runs from 0 to 1. */
export function makeCloudNoise(seed: number, cell: number, cellY = cell, layers = 4): Noise {
  const parts = Array.from({ length: layers }, (_, i) => makeNoise(seed + i * 71, cell / 2 ** i, cellY / 2 ** i));
  const total = 2 - 2 ** (1 - layers);
  return (x, y) => {
    let sum = 0;
    for (let i = 0; i < layers; i++) sum += parts[i](x + i * 13.7, y + i * 7.3) / 2 ** i;
    return clamp01((sum / total - 0.5) * 1.75 + 0.5);
  };
}

// ---------------------------------------------------------------------------------------------
// Worn tips: pigment that only sticks in places, like a real dry brush pressed on paper
// ---------------------------------------------------------------------------------------------

interface WornTip {
  seed: number;
  /** How deep a point lies inside the outline: 0 at the edge and outside, 1 well inside. */
  inside: (x: number, y: number) => number;
  /** Size of the clumps along and across the stroke, in pixels. */
  grain: [number, number];
  /** Share of bare spots in the middle and at the edge, 0 to 1. */
  wear: [number, number];
  /** How gradually paint gives way to bare spots; small is crisp. */
  soft?: number;
  /** Uneven strength of the paint that is there. */
  mottle?: number;
}

const wornTip = (key: string, make: () => WornTip) => () =>
  paintTip(`worn-${key}`, S, S, (tip) => {
    const { seed, inside, grain, wear, soft = 0.1, mottle = 0.25 } = make();
    const clumps = makeCloudNoise(seed, grain[0], grain[1], 4);
    const fine = makeNoise(seed + 901, Math.max(2.4, grain[0] / 7), Math.max(2.4, grain[1] / 7));
    const bendX = makeNoise(seed + 911, 74);
    const bendY = makeNoise(seed + 921, 74);
    const tone = makeCloudNoise(seed + 931, 90);
    tip.each((x, y) => {
      const depth = inside(x, y);
      if (depth <= 0) return 0;
      const px = x + (bendX(x, y) - 0.5) * 34;
      const py = y + (bendY(x, y) - 0.5) * 18;
      const field = clumps(px, py) * 0.76 + fine(x, y) * 0.24;
      const bare = wear[1] + (wear[0] - wear[1]) * smoothstep(0, 1, depth);
      const limit = 0.12 + bare * 0.76;
      return (
        smoothstep(limit - soft, limit + soft, field) *
        smoothstep(0, 0.08, depth) *
        (1 - mottle * tone(x, y))
      );
    });
  });

/** Round body with a torn outline. */
const tornDisc = (seed: number, radius: number, torn: number, fade: number, stretch = 1) => {
  const edge = makeCloudNoise(seed, 120, 120, 5);
  return (x: number, y: number) => {
    const r = Math.hypot(((x - C) * stretch) / radius, (y - C) / radius) + (edge(x, y) - 0.5) * torn;
    return clamp01((1 - r) / fade);
  };
};

/** Flat brush seen from its end: short along the stroke, wide across it. */
const tornFlat = (seed: number, halfX: number, halfY: number, torn: number, fade: number) => {
  const edgeX = makeCloudNoise(seed, 200, 26, 4);
  const edgeY = makeNoise(seed + 7, 60);
  return (x: number, y: number) => {
    const reach = halfX * (1 - torn * edgeX(x, y));
    const dx = (reach - Math.abs(x - C)) / halfX;
    const dy = (halfY * (1 - 0.06 * edgeY(x, y)) - Math.abs(y - C)) / halfX;
    return clamp01(Math.min(dx, dy) / fade);
  };
};

export const roundWornTip = wornTip('round', () => ({
  seed: 0x11, inside: tornDisc(3, 236, 0.16, 0.5), grain: [46, 24], wear: [0.02, 0.62], mottle: 0.2,
}));
export const flatWornTip = wornTip('flat', () => ({
  seed: 0x21, inside: tornFlat(5, 104, 244, 0.5, 0.75), grain: [70, 17], wear: [0.1, 0.72], mottle: 0.3,
}));
export const dryFlatTip = wornTip('dry-flat', () => ({
  seed: 0x31, inside: tornFlat(9, 92, 246, 0.7, 0.9), grain: [54, 13], wear: [0.52, 0.8], soft: 0.05, mottle: 0.2,
}));
/** A plain square with a clean edge. */
export const squareTip = () =>
  paintTip('square', S, S, (tip) => {
    tip.each((x, y) => 1 - smoothstep(196, 200, Math.max(Math.abs(x - C), Math.abs(y - C))));
  });
/** A square stick of chalk: chipped corners, solid body with small pits. */
export const chalkBlockTip = wornTip('chalk-block', () => ({
  seed: 0x27, inside: tornFlat(25, 176, 232, 0.45, 0.6), grain: [30, 24], wear: [0.16, 0.6], soft: 0.06, mottle: 0.25,
}));
/** Broad side of the same stick, worn and more open. */
export const chalkSideTip = wornTip('chalk-side', () => ({
  seed: 0x2b, inside: tornFlat(29, 150, 246, 0.5, 0.7), grain: [22, 18], wear: [0.12, 0.62], soft: 0.14, mottle: 0.3,
}));
export const rubbleTip = (variant: number) =>
  wornTip(`rubble-${variant}`, () => ({
    seed: 0x41 + variant * 37, inside: tornDisc(13 + variant, 240, 0.7, 0.8, [1, 1.4, 1.15][variant % 3]),
    grain: [58, 34], wear: [0.24, 0.78], soft: 0.045, mottle: 0.3,
  }));
export const charcoalTip = wornTip('charcoal', () => ({
  seed: 0x51, inside: tornFlat(17, 128, 246, 0.45, 1), grain: [26, 20], wear: [0.42, 0.74], soft: 0.09, mottle: 0.4,
}));
export const chalkDiscTip = wornTip('chalk-disc', () => ({
  seed: 0x61, inside: tornDisc(21, 238, 0.3, 0.6), grain: [30, 26], wear: [0.3, 0.72], soft: 0.09, mottle: 0.35,
}));
export const spongeTip = (variant: number) =>
  wornTip(`sponge-${variant}`, () => ({
    seed: 0x71 + variant * 53, inside: tornDisc(31 + variant, 244, 0.75, 0.75),
    grain: [44, 44], wear: [0.42, 0.7], soft: 0.03, mottle: 0.35,
  }));
export const grungeTip = (variant: number) =>
  wornTip(`grunge-${variant}`, () => ({
    seed: 0x91 + variant * 61, inside: tornDisc(41 + variant, 250, 0.9, 1.4),
    grain: [96, 70], wear: [0.46, 0.86], soft: 0.035, mottle: 0.5,
  }));

/** Speckles for the second brush: it bites pieces out of the first one, never twice the same. */
export const speckleTip = () =>
  paintTip('speckle', S, S, (tip) => {
    const big = makeCloudNoise(0x701, 40, 40, 4);
    const small = makeNoise(0x702, 6);
    tip.each((x, y) => {
      const r = Math.hypot(x - C, y - C) / 250;
      const v = smoothstep(0.32, 0.7, big(x, y) * 0.74 + small(x, y) * 0.26);
      return (0.3 + 0.7 * v) * (1 - smoothstep(0.8, 1, r));
    });
  });



/** A row of hairs across the stroke, in tufts of unequal strength. */
const hairRow = (key: string, seed: number, count: number, min: number, max: number, gap: number, spread: number) => () =>
  paintTip(key, S, S, (tip) => {
    const rand = createPrng(seed);
    const tuft = makeNoise(seed + 3, 74);
    const pitch = 476 / count;
    for (let i = 0; i < count; i++) {
      const y = 18 + (i + 0.5 + (rand() - 0.5) * 0.9) * pitch;
      if (rand() < gap * (0.4 + 1.2 * tuft(0, y))) continue;
      const middle = 1 - (Math.abs(y - C) / 300) ** 2;
      const r = Math.max(1.5, (min + (max - min) * rand() ** 2.2) * middle);
      tip.fill(ellipse(C + (rand() - 0.5) * spread, y, r * 1.9, r, 0, 20), 0, 0.45 + 0.55 * rand());
    }
  });

export const rakeTip = hairRow('rake', 0x51a7, 120, 1.8, 8, 0.4, 120);
export const hairStrandsTip = hairRow('hair-strands', 0x7e21, 46, 2.4, 17, 0.14, 40);
export const looseHairTip = hairRow('loose-hair', 0x1c93, 44, 2, 7.5, 0.62, 40);

/** Overlapping tapered hairs that grow along the stroke; light ones lie on top. */
export const furTip = (variant: number) => () =>
  paintTip(
    `fur-${variant}`,
    S,
    S,
    (tip) => {
      const rand = createPrng(0xf0b + variant * 977);
      for (let i = 0; i < 95; i++) {
        const y = 70 + rand() * 372;
        const x = 16 + rand() * 190 + Math.abs(y - C) * 0.25;
        const len = 150 + rand() * 170;
        const bend = (rand() - 0.5) * 80 + (y - C) * 0.16;
        const w = 3 + rand() ** 2 * 9;
        tip.line(
          curve([x, y], [x + len * 0.35, y + bend * 0.05], [x + len * 0.7, y + bend * 0.45], [x + len, y + bend], 18),
          (t) => w * Math.min(1, t * 5 + 0.2) * (1 - t) ** 0.7,
          clamp01((i / 95) * 0.45 + (rand() - 0.5) * 0.3),
          0.85
        );
      }
    },
    { twoColor: true }
  );

export const brushMarkerTip = () =>
  paintTip('brush-marker', S, S, (tip) => {
    tip.fill([
      ...curve([36, C], [120, 156], [280, 72], [392, 116]),
      ...curve([392, 116], [500, 156], [500, 356], [392, 396]),
      ...curve([392, 396], [280, 440], [120, 356], [36, C]),
    ]);
  });

/** Loose pen loops for scribbled shading, hair and foliage. */
export const scribbleTip = (variant: number) => () =>
  paintTip(`scribble-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x3131 + variant * 77);
    for (let k = 0; k < 3; k++) {
      const start = rand() * TAU;
      const turns = 0.7 + rand() * 0.8;
      const [rx, ry] = [120 + rand() * 90, 90 + rand() * 110];
      const cx = C + (rand() - 0.5) * 60;
      const cy = C + (rand() - 0.5) * 60;
      const path = Array.from({ length: 70 }, (_, i): Pt => {
        const a = start + (i / 69) * turns * TAU;
        const k2 = 1 - (i / 69) * 0.22;
        return [cx + Math.cos(a) * rx * k2, cy + Math.sin(a) * ry * k2];
      });
      const w = 5 + rand() * 9;
      tip.line(path, (t) => w * Math.sin(Math.PI * clamp01(t * 0.94 + 0.03)) ** 0.6 + 1, 0, 0.6 + rand() * 0.4);
    }
  });


// ---------------------------------------------------------------------------------------------
// Water and ink
// ---------------------------------------------------------------------------------------------

/** A puddle: ragged outline, thin in the middle, pigment pushed to the rim. */
export const puddleTip = (variant: number, middle = 0.55) => () =>
  paintTip(`puddle-${variant}-${middle}`, S, S, (tip) => {
    const coast = makeCloudNoise(0x611 + variant * 29, 150, 150, 6);
    const cloud = makeCloudNoise(0x621 + variant * 29, 130, 130, 4);
    tip.each((x, y) => {
      const r = Math.hypot(x - C, y - C) / 228 + (coast(x, y) - 0.5) * 0.42;
      const body = 1 - smoothstep(0.93, 0.965, r);
      const pigment = middle + (1 - middle) * smoothstep(0.35, 0.95, r);
      return body * pigment * (0.8 + 0.2 * cloud(x, y));
    });
  });

/** Pigment that spreads in wet paper: branching, soft and never round. */
export const bloomTip = (variant: number) => () =>
  paintTip(`bloom-${variant}`, S, S, (tip) => {
    const warpX = makeCloudNoise(0x631 + variant * 31, 140);
    const warpY = makeCloudNoise(0x641 + variant * 31, 140);
    const veins = makeCloudNoise(0x651 + variant * 31, 90, 90, 5);
    tip.each((x, y) => {
      const px = x + (warpX(x, y) - 0.5) * 190;
      const py = y + (warpY(x, y) - 0.5) * 190;
      const r = Math.hypot(px - C, py - C) / 205;
      const ridge = 1 - Math.abs(veins(px, py) - 0.5) * 2;
      const fade = 1 - smoothstep(0.86, 1, Math.hypot(x - C, y - C) / C);
      return (1 - smoothstep(0.15, 1.05, r)) ** 1.1 * (0.45 + 0.55 * ridge ** 2) * fade;
    });
  });

/** Thrown paint: one torn blot, a fan of drops that get smaller with distance, and fine mist. */
export const splatterTip = (variant: number) => () =>
  paintTip(`splatter-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x77d + variant * 1201);
    const aim = rand() * TAU;
    const blot = (x: number, y: number, r: number, angle: number, long: number) => {
      const wobble = [rand() * TAU, rand() * TAU, rand() * TAU];
      tip.fill(
        Array.from({ length: 44 }, (_, i): Pt => {
          const a = (i / 44) * TAU;
          const k = r * (1 + 0.13 * Math.sin(a * 2 + wobble[0]) + 0.09 * Math.sin(a * 3 + wobble[1]) + 0.05 * Math.sin(a * 7 + wobble[2]));
          const px = Math.cos(a) * k * long;
          const py = Math.sin(a) * k;
          return [x + px * Math.cos(angle) - py * Math.sin(angle), y + px * Math.sin(angle) + py * Math.cos(angle)];
        })
      );
    };
    const cx = C - Math.cos(aim) * 70;
    const cy = C - Math.sin(aim) * 70;
    if (variant % 2 === 0) {
      blot(cx, cy, 34 + rand() * 16, aim, 1.25);
      for (let i = 0; i < 5; i++) {
        const a = aim + (rand() - 0.5) * 1.5;
        const d = 42 + rand() * 60;
        const end: Pt = [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
        tip.line([[cx, cy], end], (t) => 22 * (1 - t) ** 1.6 + 2.4);
        blot(end[0], end[1], 4 + rand() * 7, a, 1.3);
      }
    }
    for (let i = 0; i < 210; i++) {
      const spread = (rand() + rand() - 1) * (i % 5 ? 0.9 : 2.8);
      const a = aim + spread;
      const d = 30 + rand() ** 0.75 * 330;
      const x = cx + Math.cos(a) * d;
      const y = cy + Math.sin(a) * d;
      const r = 0.9 + rand() ** 5 * 15 * (1 - d / 440);
      if (x < r * 2 || y < r * 2 || x > S - r * 2 || y > S - r * 2) continue;
      blot(x, y, r, a, 1 + rand() ** 2 * 1.1);
    }
  });

export const scratchesTip = (variant: number) => () =>
  paintTip(`scratches-${variant}`, S, S, (tip) => {
    const rand = createPrng(0x3c5 + variant * 211);
    const skip = makeNoise(0x3c7 + variant, 13);
    for (let i = 0; i < 34; i++) {
      const y = 30 + rand() * 452;
      const x = 10 + rand() * 260;
      const len = 60 + rand() ** 0.7 * 380;
      const drift = (rand() - 0.5) * 60;
      const w = 0.9 + rand() ** 4 * 8;
      tip.line(
        curve([x, y], [x + len * 0.3, y + drift * 0.4], [x + len * 0.6, y + drift * 0.5], [x + len, y + drift]),
        (t) => w * (0.2 + Math.sin(Math.PI * t)),
        0,
        0.4 + rand() * 0.6
      );
    }
    tip.each((x, y, a) => a * smoothstep(0.2, 0.42, skip(x, y)) * (1 - smoothstep(470, 506, x)));
  });

// ---------------------------------------------------------------------------------------------
// Papers
// ---------------------------------------------------------------------------------------------

/** Gives every value the same share, so any density of paint covers exactly that much paper. */
function equalize(values: Float32Array): Float32Array {
  const rank = new Float32Array(values.length);
  Array.from(values.keys())
    .sort((a, b) => values[a] - values[b])
    .forEach((i, order) => (rank[i] = order / values.length));
  return rank;
}

const tiled = (key: string, size: number, make: () => Float32Array) => () => {
  let values: Float32Array | undefined;
  return paintPaper(key, size, (u, v) => {
    values ??= equalize(make());
    return values[Math.floor(v * size) * size + Math.floor(u * size)];
  });
};

/** Seamless layered noise: every layer repeats a whole number of times. */
function tiledNoise(size: number, seed: number, layers: Array<[cellsX: number, cellsY: number, weight: number]>) {
  const grids = layers.map((_, i) => makePeriodicGrid(256, createPrng(seed + i * 17)));
  const wrapped = (grid: Float32Array, cx: number, cy: number, u: number, v: number) => {
    const fade = (t: number) => smoothstep(0.5, 1, t);
    const at = (a: number, b: number) => samplePeriodic(grid, 256, a * cx, b * cy);
    const row = (b: number) => at(u, b) * (1 - fade(u)) + at(u - 1, b) * fade(u);
    return row(v) * (1 - fade(v)) + row(v - 1) * fade(v);
  };
  return Float32Array.from({ length: size * size }, (_, i) => {
    const u = ((i % size) + 0.5) / size;
    const v = (((i / size) | 0) + 0.5) / size;
    return layers.reduce((sum, [cx, cy, w], k) => sum + wrapped(grids[k] as Float32Array, cx, cy, u, v) * w, 0);
  });
}

export const filmGrainPaper = tiled('film-grain', 512, () =>
  tiledNoise(512, 0x6e41, [[250, 250, 1], [160, 160, 0.7]]));
/** Rough handmade paper: pits, fibers and fine tooth. */
export const ragPaper = tiled('rag', 512, () =>
  tiledNoise(512, 0x6e51, [[34, 34, 0.7], [76, 60, 0.9], [150, 130, 0.8], [250, 250, 0.45]]));
/** Paint left by an earlier dry coat: long broken ridges. */
export const scumblePaper = tiled('scumble', 512, () =>
  tiledNoise(512, 0x6e61, [[9, 60, 0.8], [22, 120, 0.9], [60, 200, 0.6], [200, 230, 0.3]]));

const wave = (v: number) => 0.5 + 0.5 * Math.cos(v * TAU);

/** Round dots on a 45° grid; more paint makes bigger dots, as in printed comics. */
export const halftoneDotsPaper = () =>
  paintPaper('halftone-dots', 256, (u, v) => (wave((u + v) * 8) + wave((u - v) * 8)) / 2);

export const halftoneLinesPaper = () => paintPaper('halftone-lines', 256, (u, v) => wave((u + v) * 8));

/** Hand-drawn hatching: light pressure draws one direction, more pressure adds the others. */
export const crosshatchPaper = () => {
  const bend = makePeriodicGrid(16, createPrng(0xc4a));
  const press = makePeriodicGrid(64, createPrng(0xc4b));
  return paintPaper('crosshatch', 512, (u, v) => {
    const wobble = (samplePeriodic(bend, 16, u * 16, v * 16) - 0.5) * 0.24;
    const uneven = 0.72 + 0.28 * samplePeriodic(press, 64, u * 64, v * 64);
    const line = (t: number) => wave(t + wobble) ** 1.6 * uneven;
    return Math.max(line((u + v) * 14), line((u - v) * 14) * 0.7, line(u * 20) * 0.44);
  });
};

export const meshPaper = () =>
  paintPaper('mesh', 256, (u, v) => {
    const thread = (t: number) => smoothstep(0.82, 0.93, wave(t));
    const knot = smoothstep(0.86, 0.93, (wave((u + v) * 6) + wave((u - v) * 6)) / 2);
    return Math.max(thread((u + v) * 6), thread((u - v) * 6), knot);
  });
