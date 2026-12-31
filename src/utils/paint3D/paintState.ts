import type { BlendMode } from '../../types/editor';

/** Side of the square pieces layers are stored in, in texels */
export const TILE = 256;
export const PAINT_SIZES = [1024, 2048, 4096] as const;
export type PaintSize = (typeof PAINT_SIZES)[number];

/** One layer of paint on a model. Plain data: the pixels and strands are kept elsewhere under their ids. */
export interface PaintLayer {
  id: string;
  name: string;
  /** `texture` is paint on the surface, `strands` are strokes with a volume of their own */
  kind: 'texture' | 'strands';
  visible: boolean;
  locked: boolean;
  /** Strokes only change what is painted already */
  alphaLock: boolean;
  opacity: number;
  blendMode: BlendMode;
  /** Id of every tile that isn't empty, by "column,row" */
  tiles: Record<string, string>;
  /** Id of the set of strands */
  strands: string | null;
}

export interface ModelPaint {
  layoutId: string;
  size: PaintSize;
  /** Bottom first */
  layers: PaintLayer[];
  activeLayerId: string | null;
}

export const createPaintLayer = (kind: PaintLayer['kind'], name: string): PaintLayer => ({
  id: crypto.randomUUID(),
  name,
  kind,
  visible: true,
  locked: false,
  alphaLock: false,
  opacity: 1,
  blendMode: 'normal',
  tiles: {},
  strands: null,
});

export const isPaintEmpty = (paint: ModelPaint | null | undefined): boolean =>
  !paint?.layers.some((l) => l.strands || Object.keys(l.tiles).length > 0);

/** Which layer is selected doesn't count: picking another one is not an undo step. */
export const isSamePaint = (a: ModelPaint | null | undefined, b: ModelPaint | null | undefined): boolean => {
  const what = (p: ModelPaint | null | undefined) => (p?.layers.length ? JSON.stringify([p.size, p.layers]) : '');
  return what(a) === what(b);
};

/** Same order as in the engine, so both sides mean the same by a number */
const BLEND_CODES: Record<BlendMode, number> = {
  normal: 0, multiply: 1, screen: 2, overlay: 3, darken: 4, lighten: 5, 'color-dodge': 6, 'color-burn': 7,
  'hard-light': 8, 'soft-light': 9, difference: 10, exclusion: 11, 'pass-through': 0, 'linear-burn': 13,
  'add-glow': 14, 'color-dodge-glow': 15, divide: 16, 'vivid-light': 17, 'linear-light': 18, 'pin-light': 19,
  'hard-mix': 20, subtract: 21, 'darker-color': 22, 'lighter-color': 23, hue: 24, saturation: 25, color: 26,
  luminosity: 27,
};

export const blendCode = (mode: BlendMode): number => BLEND_CODES[mode] ?? 0;
