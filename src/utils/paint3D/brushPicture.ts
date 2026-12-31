import * as THREE from 'three';
import type { BrushSettings, CspBrushCombineMode, ToolType } from '../../types/editor';
import type { PressureCurveSettings } from '../../types/settings';
import { isNativeCanvasActive, renderNativeScratchpadPreview } from '../nativeEngineBridge';
import {
  hexToRgb01,
  renderScratchpadStrokes2D,
  SCRATCHPAD_MAX_BRUSH,
  SCRATCHPAD_MAX_SIDE,
  toNativeScratchpadStrokes,
  type ScratchpadSamplePoint,
} from '../scratchpadRenderer';
import type { StrokeMode } from './paintSurface';

export interface StrokeBrush {
  tool: ToolType;
  settings: BrushSettings;
  color: string;
  secondaryColor: string;
  pressureCurve: PressureCurveSettings | null;
  seed: number;
}

export interface StrokePicture {
  texture: THREE.DataTexture;
  /** What is painted: left, top, right, bottom in pixels of the frame. Null for an empty picture. */
  area: [number, number, number, number] | null;
}

/** Longest side while drawing, so that it keeps up with the pen. The finished stroke is twice as sharp. */
const LIVE_SIDE = 1024;
/** On a small canvas strokes are rendered up to this much finer than its pixels */
const MAX_SCALE = 4;

/** Everything about a brush that is measured in pixels of the canvas */
export function scaleBrush(settings: BrushSettings, scale: number): BrushSettings {
  const times = (value: number | undefined) => (value === undefined ? undefined : value * scale);
  const out: BrushSettings = {
    ...settings,
    size: settings.size * scale,
    dualSize: times(settings.dualSize),
    wetEdgeRadius: times(settings.wetEdgeRadius),
  };
  // With a reference size, the paper grows with the brush by itself
  if (!settings.paperTextureReferenceSize) out.paperTextureScale = (settings.paperTextureScale ?? 1) * scale;
  if (settings.dualBrushConfig?.size) {
    out.dualBrushConfig = { ...settings.dualBrushConfig, size: settings.dualBrushConfig.size * scale };
  }
  if (settings.taper) {
    out.taper = {
      ...settings.taper,
      ...(settings.taper.inLength !== undefined ? { inLength: settings.taper.inLength * scale } : {}),
      ...(settings.taper.outLength !== undefined ? { outLength: settings.taper.outLength * scale } : {}),
    };
  }
  for (const key of ['spray', 'dualSpray'] as const) {
    const spray = settings[key];
    if (spray) out[key] = { ...spray, particleSize: (spray.particleSize ?? 6) * scale };
  }
  return out;
}

export const strokeMode = (tool: ToolType, settings: BrushSettings): StrokeMode => {
  if (tool === 'eraser' || settings.isTransparentInk) return 'erase';
  const mode: CspBrushCombineMode = settings.brushCombineMode ?? 'normal';
  if (mode === 'clear') return 'erase';
  if (mode === 'behind') return 'behind';
  if (mode === 'compare-density') return 'density';
  if (mode === 'add') return 'add-glow';
  return mode === 'pass-through' ? 'normal' : mode;
};

/** Paints a stroke with the real brush on an empty sheet the size of the frame. Null if it could not be drawn. */
export async function drawStrokePicture(
  { tool, settings, color, secondaryColor, pressureCurve, seed }: StrokeBrush,
  points: readonly ScratchpadSamplePoint[],
  frame: { width: number; height: number },
  finished: boolean
): Promise<StrokePicture | null> {
  const longest = Math.max(frame.width, frame.height);
  // The engine doesn't take smaller sheets or larger brushes than its own limits
  const sharp = Math.min(MAX_SCALE, SCRATCHPAD_MAX_SIDE / longest, SCRATCHPAD_MAX_BRUSH / Math.max(1, settings.size));
  const scale = Math.max(32 / Math.min(frame.width, frame.height), finished ? sharp : Math.min(sharp, LIVE_SIDE / longest));
  const width = Math.min(SCRATCHPAD_MAX_SIDE, Math.max(32, Math.round(frame.width * scale)));
  const height = Math.min(SCRATCHPAD_MAX_SIDE, Math.max(32, Math.round(frame.height * scale)));
  const [sx, sy] = [width / frame.width, height / frame.height];
  const brush = scaleBrush(settings, scale);
  brush.color = color;
  // It has no ground to mix with here, and as an eraser it only says how much is taken away
  brush.isTransparentInk = false;
  brush.brushCombineMode = 'normal';
  const stroke = {
    id: 1,
    points: points.map((p) => ({ ...p, x: p.x * sx, y: p.y * sy })),
    color,
    followActiveColor: true,
    seed,
  };

  let pixels: Uint8ClampedArray | null = null;
  let [w, h] = [width, height];
  if (isNativeCanvasActive()) {
    const image = await renderNativeScratchpadPreview(
      tool === 'eraser' ? 'eraser' : 'brush',
      brush,
      color,
      secondaryColor,
      toNativeScratchpadStrokes([stroke], color),
      width,
      height,
      SCRATCHPAD_MAX_SIDE
    );
    if (image) [pixels, w, h] = [image.rgba, image.width, image.height];
  }
  if (!pixels) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    renderScratchpadStrokes2D(context, width, height, [stroke], brush, color, pressureCurve);
    pixels = context.getImageData(0, 0, width, height).data;
  }
  return toPicture(pixels, w, h, frame);
}

/** Alpha goes into the colors, or edges would darken when the picture is filtered. */
export function toPicture(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  frame: { width: number; height: number }
): StrokePicture {
  const out = new Uint8Array(width * height * 4);
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    // Textures start with their lowest row
    let to = (height - 1 - y) * width * 4;
    let from = y * width * 4;
    for (let x = 0; x < width; x++, from += 4, to += 4) {
      const a = pixels[from + 3];
      if (!a) continue;
      out[to] = Math.round((pixels[from] * a) / 255);
      out[to + 1] = Math.round((pixels[from + 1] * a) / 255);
      out[to + 2] = Math.round((pixels[from + 2] * a) / 255);
      out[to + 3] = a;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  const texture = new THREE.DataTexture(out, width, height);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  const [sx, sy] = [frame.width / width, frame.height / height];
  return {
    texture,
    area: right < 0 ? null : [(left - 1) * sx, (top - 1) * sy, (right + 2) * sx, (bottom + 2) * sy],
  };
}

export const strandColor = (color: string): [number, number, number] => hexToRgb01(color);
