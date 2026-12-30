/**
 * Non-destructive composition guides (`View > Composition Guides`): rule of thirds, golden ratio
 * lines or a golden spiral, one at a time, fitted to the canvas, drawn as an SVG overlay in
 * document space.
 *
 * The guide is a way of looking at the artwork, not a part of it: each open tab has its own for
 * the session, and it is never saved, synced or recorded in the history.
 *
 * The guides are the ones of the crop tool (`CropGridMode`), with its line positions.
 */

import type { CropGridMode } from './canvasResizeCrop';

/** Canvas corner the golden spiral converges on. */
export type SpiralCorner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left';

/**
 * How the golden rectangle of the spiral meets the canvas: stretched over all of it, or kept
 * exact and sized by the canvas width or height.
 */
export type SpiralFit = 'stretch' | 'width' | 'height';

export const SPIRAL_FITS: readonly SpiralFit[] = ['stretch', 'width', 'height'];

type CompositionGuideType = Exclude<CropGridMode, 'none'>;

export interface CompositionGuideSettings {
  visible: boolean;
  /** The one guide that is drawn; the spiral options are kept for when it returns. */
  type: CompositionGuideType;
  spiral: { corner: SpiralCorner; fit: SpiralFit };
}

export interface CompositionGuidePatch {
  visible?: boolean;
  type?: CompositionGuideType;
  spiral?: Partial<CompositionGuideSettings['spiral']>;
}

export const SPIRAL_CORNERS: readonly SpiralCorner[] = [
  'top-left',
  'top-right',
  'bottom-right',
  'bottom-left',
];

export const DEFAULT_COMPOSITION_GUIDES: CompositionGuideSettings = {
  visible: false,
  type: 'thirds',
  spiral: { corner: 'top-right', fit: 'stretch' },
};

export const PHI = (1 + Math.sqrt(5)) / 2;

export interface GoldenSpiral {
  /** Ends of the quarter arcs of the spiral, from the outer canvas corner inward. */
  points: Array<[number, number]>;
  /** Whether the arcs turn clockwise on screen. */
  clockwise: boolean;
  /** Edges of the successive squares, as `[x1, y1, x2, y2]`. */
  squares: Array<[number, number, number, number]>;
}

/** Squares smaller than this fraction of the short side are not subdivided further. */
const SPIRAL_MIN_SQUARE = 1 / 200;

/**
 * Golden spiral with its squares on a `width` x `height` canvas.
 *
 * It is the Fibonacci spiral of the composition books: a quarter arc inside each square, tangent
 * to its sides, so the curve never leaves the canvas. It is built in a golden rectangle whose
 * long side follows the long side of the canvas.
 *
 * With `stretch` that rectangle is scaled independently on each axis to fill the canvas, so on a
 * canvas that is not 1:1.618 the squares become rectangles and the arcs elliptical. With `width`
 * or `height` it stays an exact golden rectangle spanning that side of the canvas, pushed against
 * the corner the spiral converges on. Along the other side it either leaves part of the canvas
 * free or runs past it, for the caller to clip; its outline is then part of `squares`.
 */
export function computeGoldenSpiral(
  width: number,
  height: number,
  corner: SpiralCorner,
  fit: SpiralFit = 'stretch'
): GoldenSpiral {
  const empty: GoldenSpiral = { points: [], clockwise: false, squares: [] };
  if (!(width > 0) || !(height > 0)) return empty;

  if (fit !== 'stretch') {
    const ratio = height > width ? 1 / PHI : PHI;
    const w = fit === 'width' ? width : height * ratio;
    const h = fit === 'width' ? width / ratio : height;
    const dx = corner.endsWith('left') ? 0 : width - w;
    const dy = corner.startsWith('top') ? 0 : height - h;
    const fitted = computeGoldenSpiral(w, h, corner);
    return {
      points: fitted.points.map(([px, py]) => [px + dx, py + dy]),
      clockwise: fitted.clockwise,
      squares: [
        ...fitted.squares,
        [0, 0, w, 0],
        [w, 0, w, h],
        [w, h, 0, h],
        [0, h, 0, 0],
      ].map(([x1, y1, x2, y2]) => [x1 + dx, y1 + dy, x2 + dx, y2 + dy]),
    };
  }

  // Golden rectangle PHI x 1, y pointing down. Squares are cut off the left, bottom, right and
  // top in turn; the arc enters each one at a corner and leaves at the opposite one.
  let x = 0;
  let y = 0;
  let w = PHI;
  let h = 1;
  const unitSquares: GoldenSpiral['squares'] = [];
  const unitPoints: GoldenSpiral['points'] = [[0, 0]];
  for (let side = 0; Math.min(w, h) >= SPIRAL_MIN_SQUARE; side = (side + 1) % 4) {
    if (side === 0) {
      unitSquares.push([x + h, y, x + h, y + h]);
      unitPoints.push([x + h, y + h]);
      x += h;
      w -= h;
    } else if (side === 1) {
      unitSquares.push([x, y + h - w, x + w, y + h - w]);
      unitPoints.push([x + w, y + h - w]);
      h -= w;
    } else if (side === 2) {
      unitSquares.push([x + w - h, y, x + w - h, y + h]);
      unitPoints.push([x + w - h, y]);
      w -= h;
    } else {
      unitSquares.push([x, y + w, x + w, y + w]);
      unitPoints.push([x, y + w]);
      y += w;
      h -= w;
    }
  }

  // Normalised, the spiral closes in near the top right, turning counter-clockwise; a portrait
  // canvas swaps the axes, which moves that near the bottom left. Mirror from there to reach the
  // requested corner. The swap and each mirror reverse the turn.
  const portrait = height > width;
  const flipX = corner.endsWith('left') === !portrait;
  const flipY = corner.startsWith('bottom') === !portrait;
  const place = (ux: number, uy: number): [number, number] => {
    let u = ux / PHI;
    let v = uy;
    if (portrait) [u, v] = [v, u];
    if (flipX) u = 1 - u;
    if (flipY) v = 1 - v;
    return [u * width, v * height];
  };

  return {
    points: unitPoints.map(([px, py]) => place(px, py)),
    clockwise: (portrait !== flipX) !== flipY,
    squares: unitSquares.map(([x1, y1, x2, y2]) => [...place(x1, y1), ...place(x2, y2)]),
  };
}

/**
 * SVG path of the spiral curve, one arc per quarter turn.
 *
 * Each quarter is a quarter of an axis-aligned ellipse (a circle unless the spiral is stretched),
 * so its radii are the spans between its two ends.
 */
export function goldenSpiralPath({ points, clockwise }: GoldenSpiral): string {
  return points
    .map(([px, py], i) => {
      if (i === 0) return `M${px} ${py}`;
      const [sx, sy] = points[i - 1];
      return `A${Math.abs(px - sx)} ${Math.abs(py - sy)} 0 0 ${clockwise ? 1 : 0} ${px} ${py}`;
    })
    .join('');
}
