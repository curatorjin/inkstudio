import { useMemo } from 'react';
import { useDocumentStore } from '../stores/useDocumentStore';
import { useUiStore } from '../stores/useUiStore';
import type { LengthUnit } from '../types/settings';
import { BRUSH_SIZE_PRESETS, stepBrushSizePreset } from './brushPresetManager';

const MM_PER_INCH = 25.4;
const DEFAULT_DPI = 300;

/** Pen widths in millimeters, from fine liners to broad brushes. */
const BRUSH_SIZE_PRESETS_MM = [
  0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8,
  10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 400, 500, 600, 700,
];

export interface LengthFormat {
  unit: LengthUnit;
  /** Pixels in the shown unit, as a plain number. */
  toUnit: (px: number) => number;
  toPx: (value: number) => number;
  /** For example `12px` or `0.51mm`. */
  format: (px: number) => string;
  /** Sizes are whole pixels in a list of pixels, and exact in millimeters. */
  roundPx: (px: number) => number;
  brushSizes: number[];
}

/** Sizes are stored in pixels. The unit and the resolution of the canvas only change what is shown. */
export function createLengthFormat(unit: LengthUnit, dpi?: number): LengthFormat {
  if (unit === 'px') {
    return {
      unit,
      toUnit: (px) => px,
      toPx: (value) => value,
      format: (px) => `${Math.round(px * 10) / 10}px`,
      roundPx: Math.round,
      brushSizes: BRUSH_SIZE_PRESETS,
    };
  }
  const pxPerMm = (dpi && dpi > 0 ? dpi : DEFAULT_DPI) / MM_PER_INCH;
  const toUnit = (px: number) => {
    const mm = px / pxPerMm;
    return Number(mm.toFixed(Math.abs(mm) < 10 ? 2 : 1));
  };
  const largest = BRUSH_SIZE_PRESETS[BRUSH_SIZE_PRESETS.length - 1];
  return {
    unit,
    toUnit,
    toPx: (value) => value * pxPerMm,
    format: (px) => `${toUnit(px)}mm`,
    roundPx: (px) => px,
    brushSizes: BRUSH_SIZE_PRESETS_MM.map((mm) => mm * pxPerMm).filter(
      (px) => px >= BRUSH_SIZE_PRESETS[0] && px <= largest
    ),
  };
}

export function getLengthFormat(): LengthFormat {
  return createLengthFormat(
    useUiStore.getState().appSettings.lengthUnit,
    useDocumentStore.getState().dimensions.dpi
  );
}

export function useLengthFormat(): LengthFormat {
  const unit = useUiStore((s) => s.appSettings.lengthUnit);
  const dpi = useDocumentStore((s) => s.dimensions.dpi);
  return useMemo(() => createLengthFormat(unit, dpi), [unit, dpi]);
}

/** The next smaller or larger size of a tool, from the list of the chosen unit. */
export function stepToolSize(size: number, direction: -1 | 1, min: number, max: number): number {
  const { brushSizes, roundPx } = getLengthFormat();
  return Math.max(min, Math.min(max, roundPx(stepBrushSizePreset(size, direction, brushSizes))));
}

/** Brush size after dragging `dx` screen pixels. A drag straight up or down keeps it. */
export function dragBrushSize(startSize: number, dx: number): number {
  if (dx === 0) return startSize;
  const raw = Math.max(0.5, startSize) * Math.exp(dx * 0.006) + dx * 0.15;
  const size = Math.max(0.5, Math.min(1000, raw));
  if (getLengthFormat().unit !== 'px') return size;
  return size < 10 ? Math.round(size * 10) / 10 : Math.round(size);
}
