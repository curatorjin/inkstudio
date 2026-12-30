/**
 * A small vector painter for brush tips. Everything is computed on plain arrays, so a tip looks the
 * same on every system and needs no canvas paths.
 *
 * `tone` only matters for two-color tips: 0 is the main color, 1 the sub color.
 */
import { buildCachedRectPng, clamp01 } from './proceduralBrushTips';

export type Pt = [number, number];

const SUB_ROWS = 4;

/** A tone, or one that changes over the shape: light, folds, veins. */
export type Tone = number | ((x: number, y: number) => number);

export class TipPainter {
  readonly alpha: Float32Array;
  readonly tone: Float32Array;
  private readonly cover: Float32Array;
  /** The part of `cover` the last shape touched: left, top, right, bottom. */
  private box = [Infinity, Infinity, -1, -1];

  /** With `wrap`, shapes that leave the top come back at the bottom, for tips that repeat. */
  constructor(
    readonly width: number,
    readonly height: number,
    private readonly wrap = false
  ) {
    this.alpha = new Float32Array(width * height);
    this.tone = new Float32Array(width * height);
    this.cover = new Float32Array(width * height);
  }

  /** Fills a closed outline. */
  fill(outline: Pt[], tone: Tone = 0, opacity = 1): this {
    this.eachCopy((dy) => this.coverPolygon(outline, dy));
    return this.composite(tone, opacity);
  }

  erase(outline: Pt[]): this {
    this.eachCopy((dy) => this.coverPolygon(outline, dy));
    return this.composite(0, 1, true);
  }

  /** Draws a line with round ends; `width` may change along it (t from 0 to 1). */
  line(path: Pt[], width: number | ((t: number) => number), tone: Tone = 0, opacity = 1): this {
    const at = typeof width === 'number' ? () => width : width;
    const n = path.length - 1;
    this.eachCopy((dy) => {
      for (let i = 0; i < n; i++) {
        this.coverCapsule(path[i], path[i + 1], at(i / n) / 2, at((i + 1) / n) / 2, dy);
      }
    });
    return this.composite(tone, opacity);
  }

  /** Changes every pixel, for noise and soft shapes. */
  each(fn: (x: number, y: number, alpha: number, tone: number) => number): this {
    for (let y = 0, i = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++, i++) {
        this.alpha[i] = clamp01(fn(x + 0.5, y + 0.5, this.alpha[i], this.tone[i]));
      }
    }
    return this;
  }

  writeTo(data: Uint8ClampedArray, twoColor: boolean): void {
    for (let i = 0; i < this.alpha.length; i++) {
      if (this.alpha[i] <= 0.002) continue;
      const v = twoColor ? Math.round(clamp01(this.tone[i]) * 255) : 255;
      data[i * 4] = v;
      data[i * 4 + 1] = v;
      data[i * 4 + 2] = v;
      data[i * 4 + 3] = Math.round(clamp01(this.alpha[i]) * 255);
    }
  }

  private eachCopy(draw: (dy: number) => void): void {
    draw(0);
    if (!this.wrap) return;
    draw(-this.height);
    draw(this.height);
  }

  private touch(x0: number, y0: number, x1: number, y1: number): void {
    const b = this.box;
    this.box = [Math.min(b[0], x0), Math.min(b[1], y0), Math.max(b[2], x1), Math.max(b[3], y1)];
  }

  private composite(tone: Tone, opacity: number, erase = false): this {
    const [x0, y0, x1, y1] = this.box;
    this.box = [Infinity, Infinity, -1, -1];
    for (let y = y0; y <= y1; y++) this.compositeRow(y, x0, x1, tone, opacity, erase);
    return this;
  }

  private compositeRow(y: number, x0: number, x1: number, tone: Tone, opacity: number, erase: boolean): void {
    const { alpha, cover, width } = this;
    for (let i = y * width + x0; i <= y * width + x1; i++) {
      if (cover[i] <= 0) continue;
      const c = Math.min(1, cover[i]) * opacity;
      cover[i] = 0;
      if (erase) {
        alpha[i] *= 1 - c;
        continue;
      }
      const out = c + alpha[i] * (1 - c);
      const at = typeof tone === 'number' ? tone : clamp01(tone(i - y * width + 0.5, y + 0.5));
      this.tone[i] = (at * c + this.tone[i] * alpha[i] * (1 - c)) / out;
      alpha[i] = out;
    }
  }

  private coverPolygon(outline: Pt[], dy: number): void {
    const { width, height, cover } = this;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of outline) {
      minY = Math.min(minY, y + dy);
      maxY = Math.max(maxY, y + dy);
    }
    const from = Math.max(0, Math.floor(minY));
    const to = Math.min(height - 1, Math.ceil(maxY));
    if (to < from) return;
    const xs = outline.map((p) => p[0]);
    this.touch(
      Math.max(0, Math.floor(Math.min(...xs)) - 1), from,
      Math.min(width - 1, Math.ceil(Math.max(...xs)) + 1), to
    );
    // Every edge only visits the rows it crosses.
    const rows = (to - from + 1) * SUB_ROWS;
    const crossings: Array<Array<{ x: number; dir: number }> | undefined> = new Array(rows);
    const rowOf = (y: number) => (y + dy - from) * SUB_ROWS - 0.5;
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % outline.length];
      if (a[1] === b[1]) continue;
      const dir = b[1] > a[1] ? 1 : -1;
      const top = dir > 0 ? a : b;
      const bottom = dir > 0 ? b : a;
      const slope = (bottom[0] - top[0]) / (bottom[1] - top[1]);
      const last = Math.min(rows, Math.ceil(rowOf(bottom[1])));
      for (let r = Math.max(0, Math.ceil(rowOf(top[1]))); r < last; r++) {
        const y = from + (r + 0.5) / SUB_ROWS - dy;
        (crossings[r] ??= []).push({ x: top[0] + (y - top[1]) * slope, dir });
      }
    }
    for (let row = from; row <= to; row++) {
      for (let s = 0; s < SUB_ROWS; s++) {
        const hits = crossings[(row - from) * SUB_ROWS + s];
        if (!hits) continue;
        hits.sort((a, b) => a.x - b.x);
        let winding = 0;
        for (let i = 0; i + 1 < hits.length; i++) {
          winding += hits[i].dir;
          if (winding === 0) continue;
          const x0 = Math.max(0, hits[i].x);
          const x1 = Math.min(width, hits[i + 1].x);
          for (let x = Math.floor(x0); x < x1; x++) {
            cover[row * width + x] += (Math.min(x + 1, x1) - Math.max(x, x0)) / SUB_ROWS;
          }
        }
      }
    }
  }

  private coverCapsule(a: Pt, b: Pt, ra: number, rb: number, dy: number): void {
    const { width, height, cover } = this;
    const r = Math.max(ra, rb) + 1;
    const ay = a[1] + dy;
    const by = b[1] + dy;
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + r));
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0]) + r));
    if (y1 < y0 || x1 < x0) return;
    this.touch(x0, y0, x1, y1);
    const vx = b[0] - a[0];
    const vy = by - ay;
    const len2 = vx * vx + vy * vy || 1e-6;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - a[0];
        const py = y + 0.5 - ay;
        const t = clamp01((px * vx + py * vy) / len2);
        const dx = px - vx * t;
        const ey = py - vy * t;
        const c = clamp01(ra + (rb - ra) * t - Math.sqrt(dx * dx + ey * ey) + 0.5);
        const i = y * width + x;
        if (c > cover[i]) cover[i] = c;
      }
    }
  }
}

export function ellipse(cx: number, cy: number, rx: number, ry = rx, angle = 0, points = 48): Pt[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return Array.from({ length: points }, (_, i) => {
    const a = (i / points) * Math.PI * 2;
    const x = Math.cos(a) * rx;
    const y = Math.sin(a) * ry;
    return [cx + x * c - y * s, cy + x * s + y * c];
  });
}

/** Points along a cubic Bézier curve. */
export function curve(a: Pt, b: Pt, c: Pt, d: Pt, points = 24): Pt[] {
  return Array.from({ length: points + 1 }, (_, i) => {
    const t = i / points;
    const u = 1 - t;
    return [0, 1].map(
      (k) => u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * d[k]
    ) as Pt;
  });
}

/** Moves a shape drawn around 0,0 to its place. */
export function place(shape: Pt[], x: number, y: number, angle = 0, scale = 1): Pt[] {
  const c = Math.cos(angle) * scale;
  const s = Math.sin(angle) * scale;
  return shape.map(([px, py]) => [x + px * c - py * s, y + px * s + py * c]);
}

export interface TipOptions {
  /** Main color for tone 0, sub color for tone 1. */
  twoColor?: boolean;
  /** The tip repeats along its height. */
  wrap?: boolean;
  /**
   * Draws the same tile this many times below each other. The engine never repeats a ribbon tip
   * faster than every two brush widths, so a short tile has to repeat inside the picture.
   */
  repeat?: number;
}

export function paintTip(
  key: string,
  width: number,
  height: number,
  draw: (tip: TipPainter) => void,
  options: TipOptions = {}
): string {
  const repeat = options.repeat ?? 1;
  return buildCachedRectPng(`pack:${key}`, width, height * repeat, (data) => {
    const tip = new TipPainter(width, height, options.wrap);
    draw(tip);
    tip.writeTo(data, Boolean(options.twoColor));
    for (let i = 1; i < repeat; i++) data.copyWithin(width * height * 4 * i, 0, width * height * 4);
  });
}

/** A paper texture that repeats in both directions; 1 takes paint first, 0 last. */
export function paintPaper(
  key: string,
  size: number,
  heightAt: (u: number, v: number) => number
): string {
  return buildCachedRectPng(`pack-paper:${key}`, size, size, (data) => {
    for (let y = 0, i = 0; y < size; y++) {
      for (let x = 0; x < size; x++, i += 4) {
        const v = Math.round(clamp01(heightAt((x + 0.5) / size, (y + 0.5) / size)) * 255);
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
        data[i + 3] = 255;
      }
    }
  });
}
