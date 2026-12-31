/**
 * Krita's own brush settings, kept next to the ordinary fields of an imported brush. The engine
 * mirrors them in `crates/ink-engine/src/krita/spec.rs`. Size, opacity, flow, spacing, angle and
 * roundness stay in the ordinary fields, so they can be edited.
 */
export interface KritaSensor {
  id: string;
  curve: string;
  length?: number;
  periodic?: boolean;
  angleOffset?: number;
  lockedAngle?: boolean;
  fanCorners?: boolean;
  fanCornersStep?: number;
}

export interface KritaOption {
  checked: boolean;
  useCurve: boolean;
  curveMode: number;
  value: number;
  min: number;
  max: number;
  commonCurve?: string;
  sensors: KritaSensor[];
}

export interface KritaTip {
  auto: boolean;
  rect: boolean;
  generator: 'default' | 'soft' | 'gauss';
  ratio: number;
  hfade: number;
  vfade: number;
  spikes: number;
  antialias: boolean;
  softnessCurve: string;
  randomness: number;
  density: number;
  /** PNG data URLs; texture keys once they are on the way to the engine. */
  images: string[];
  /** 0 mask, 1 color stamp, 2 lightness map, 3 gradient map. */
  application: number;
  autoMidPoint: boolean;
  midPoint: number;
  brightness: number;
  contrast: number;
  pipe: Array<{ rank: number; mode: string }>;
  spacing: number;
  autoSpacing: boolean;
  autoSpacingCoeff: number;
  /** Radians. */
  angle: number;
  size: number;
}

export interface KritaTexture {
  image: string;
  scale: number;
  brightness: number;
  contrast: number;
  neutralPoint: number;
  offsetX: number;
  offsetY: number;
  randomOffsetX: boolean;
  randomOffsetY: boolean;
  mode: number;
  soft: boolean;
  cutoffPolicy: number;
  cutoffLeft: number;
  cutoffRight: number;
  invert: boolean;
}

export interface KritaBrushSpec {
  tip: KritaTip;
  options: Record<string, KritaOption>;
  compositeOp: string;
  buildUp: boolean;
  isotropicSpacing: boolean;
  scatterX: boolean;
  scatterY: boolean;
  sharpnessAlign: boolean;
  sharpnessSoftness: number;
  mirrorX: boolean;
  mirrorY: boolean;
  /** Dabs per second, 0 without airbrush. */
  airbrushRate: number;
  airbrushIgnoreSpacing: boolean;
  colorSource: string;
  precision: number;
  autoPrecision: boolean;
  texture?: KritaTexture;
  smudge?: { dulling: boolean; smearAlpha: boolean; newEngine: boolean; merged: boolean; thicknessMode: number };
  masking?: {
    compositeOp: string;
    sizeCoeff: number;
    opacity: number;
    flow: number;
    brush: KritaBrushSpec;
  };
}
