/**
 * Building blocks of the brush pack (`brushPack.ts`, `decorationPack.ts`): the settings that make
 * paint break up on paper, run in water or stay thick and wet.
 */
import { DEFAULT_BRUSH_DYNAMICS } from '../types/editor';
import type {
  BrushCategory,
  BrushDynamics,
  BrushSettings,
  CspSpraySettings,
  DualBrushCompositeMode,
  SurfaceTextureId,
} from '../types/editor';
import type { BuiltinBrushDefinition } from './presetBrushes';
import { getSurfaceTextureDataUrl } from './proceduralBrushTips';

export type Tip = () => string;
type Color = 'slate' | 'amber' | 'sky' | 'cyan' | 'violet' | 'emerald' | 'pink' | 'rose';

const BADGE: Record<Color, Pick<BuiltinBrushDefinition, 'badgeBg' | 'badgeText' | 'badgeBorder'>> = {
  slate: { badgeBg: 'bg-slate-500/15', badgeText: 'text-slate-300', badgeBorder: 'border-slate-500/30' },
  amber: { badgeBg: 'bg-amber-500/15', badgeText: 'text-amber-300', badgeBorder: 'border-amber-500/30' },
  sky: { badgeBg: 'bg-sky-500/15', badgeText: 'text-sky-300', badgeBorder: 'border-sky-500/30' },
  cyan: { badgeBg: 'bg-cyan-500/15', badgeText: 'text-cyan-300', badgeBorder: 'border-cyan-500/30' },
  violet: { badgeBg: 'bg-violet-500/15', badgeText: 'text-violet-300', badgeBorder: 'border-violet-500/30' },
  emerald: { badgeBg: 'bg-emerald-500/15', badgeText: 'text-emerald-300', badgeBorder: 'border-emerald-500/30' },
  pink: { badgeBg: 'bg-pink-500/15', badgeText: 'text-pink-300', badgeBorder: 'border-pink-500/30' },
  rose: { badgeBg: 'bg-rose-500/15', badgeText: 'text-rose-300', badgeBorder: 'border-rose-500/30' },
};

const LOOK: Partial<Record<BrushCategory, { color: Color; icon: BuiltinBrushDefinition['icon'] }>> = {
  sketch: { color: 'slate', icon: 'pencil' },
  brush: { color: 'amber', icon: 'paintbrush' },
  blend: { color: 'sky', icon: 'droplets' },
  watercolor: { color: 'cyan', icon: 'droplets' },
  texture: { color: 'violet', icon: 'sparkles' },
  'deco-background': { color: 'emerald', icon: 'sparkles' },
  'deco-clothing': { color: 'pink', icon: 'sparkles' },
  'deco-effect': { color: 'rose', icon: 'sparkles' },
};

export function brush(
  category: BrushCategory,
  id: string,
  name: string,
  badge: string,
  desc: string,
  settings: Partial<BrushSettings>,
  parts: Partial<BuiltinBrushDefinition> = {}
): BuiltinBrushDefinition {
  const look = LOOK[category]!;
  return {
    id,
    category,
    name,
    badge,
    ...BADGE[look.color],
    desc,
    icon: look.icon,
    ...parts,
    settings: {
      minSizeFactor: 1,
      opacity: 1,
      flow: 1,
      hardness: 1,
      antiAlias: 2,
      spacing: 0.05,
      stabilization: 6,
      usePressure: true,
      smoothing: true,
      useGpu: true,
      ...settings,
    },
  };
}

export const pressure = (pressureMin: number) => ({ usePressure: true, pressureMin });
export const dynamics = (d: Partial<BrushDynamics>): BrushDynamics => ({ ...DEFAULT_BRUSH_DYNAMICS, ...d });
/** Every stamp gets its own slightly different color. */
export const colorVariety = (hue: number, saturation: number, brightness: number): Partial<BrushDynamics> => ({
  colorJitterEnabled: true,
  colorJitterPerStroke: false,
  hueJitter: hue,
  saturationJitter: saturation,
  brightnessJitter: brightness,
});

export const paper = (id: SurfaceTextureId): Partial<BuiltinBrushDefinition> => ({
  paperTextureGenerator: () => getSurfaceTextureDataUrl(id),
});
/** Dry media that catches the peaks of the paper and fills it with pressure. */
export const tooth = (id: SurfaceTextureId, amount: number, scale: number, contrast: number): Partial<BrushSettings> => ({
  surfaceTextureId: id,
  grainMappingMode: 'canvas-locked',
  grain: amount,
  textureDensity: amount,
  paperTextureMode: 'height',
  paperTextureEmphasizeDensity: true,
  paperTextureApplyEachPlot: true,
  paperTextureScale: scale,
  paperTextureContrast: contrast,
});
/** The pattern decides where paint goes, the density of the stroke how much of it. */
export const pattern = (scale: number): Partial<BrushSettings> => ({
  grainMappingMode: 'canvas-locked',
  grain: 1,
  textureDensity: 1,
  paperTextureMode: 'hard-mix',
  paperTextureEmphasizeDensity: false,
  paperTextureApplyEachPlot: false,
  paperTextureScale: scale,
});

export const wash = (water: number, spread: number, edge: number, granulation: number, pull = 0.6): Partial<BrushSettings> => ({
  colorMixing: false,
  watercolor: { enabled: true, water, pigment: 1, spread, edge, pull, granulation, paperScale: 0.5 },
});

export const variants = (make: (variant: number) => Tip, count = 3, size = 512): Partial<BuiltinBrushDefinition> => ({
  subTipGenerators: Array.from({ length: count }, (_, i) => make(i)),
  subTipDimensions: { width: size, height: size },
});

/** The dabs carry the paint, opacity only limits the stroke, so textures build up like real media. */
export const media: Partial<BrushSettings> = { cspRules: true, adjustDensityByGap: false, sharpCorners: true };

/** Dry paint on rough paper: light pressure only reaches the peaks, firm pressure fills it. */
export const bite = (depth: number, minDepth: number, scale: number, contrast = 0, brightness = 0): Partial<BrushSettings> => ({
  grainMappingMode: 'canvas-locked',
  grain: depth,
  textureDensity: depth,
  textureDensitySensor: { usePressure: true, pressureMin: minDepth },
  paperTextureMode: 'height-linear',
  paperTextureApplyEachPlot: true,
  paperTextureScale: scale,
  paperTextureContrast: contrast,
  paperTextureBrightness: brightness,
});

/** A second brush that eats pieces out of the first one. */
export const eaten = (
  compositeMode: DualBrushCompositeMode,
  sizeRatio: number,
  spacing: number,
  scatter: number,
  count = 1
): Partial<BrushSettings> => ({
  dualBrush: true,
  dualBrushCompositeMode: compositeMode,
  dualBrushConfig: {
    enabled: true,
    compositeMode,
    linkSizeWithMain: true,
    sizeRatio,
    spacing,
    hardness: 1,
    density: 1,
    flipH: 'random',
    flipV: 'random',
    scatter,
    dynamics: { ...DEFAULT_BRUSH_DYNAMICS, scatter, scatterBothAxes: true, count, angleJitter: 1 },
  },
});

/** Thick wet paint shaped by the tip: it picks up what lies below and keeps a relief. */
export const wetOil = (o: { load: number; mix: number; relief: number; bristles: number; drag: number }): Partial<BrushSettings> => ({
  renderMode: 'oil-stamp',
  colorMixing: true,
  perceptualMixing: true,
  mixingMode: 'blend',
  amountOfPaint: 1 - o.mix * 0.6,
  densityOfPaint: 1,
  colorStretch: o.drag,
  bristle: {
    profile: 'flat', count: Math.round(28 + o.bristles * 36), clumping: 0.35, stiffness: 0.6, length: 0.7,
    splay: 0, irregularity: o.bristles > 0 ? 1 - o.bristles * 0.6 : 0, edgeRidge: 0,
  },
  naturalPaint: {
    enabled: true, spatialMixing: true, pigmentMixingStrength: 0.85, paintLoad: 1,
    depletionRate: (1 - o.load) * 0.4, wetness: o.mix, viscosity: 0.7, autoClean: true,
    chargePerPressure: 0, dryBrush: 0.1, granulation: 0,
  },
  impasto: {
    enabled: true, bristleRelief: o.relief, depth: 0.75, gloss: 0.45, reliefContrast: 0.6,
    lightAzimuth: 225, lightElevation: 48,
  },
});

/** Stamps scattered around the stroke. */
export const scattered = (
  size: number,
  particleSize: number,
  density: number,
  spray: Partial<CspSpraySettings> = {}
): Partial<BrushSettings> => ({
  size,
  subTipOrder: 'random',
  stabilization: 2,
  spray: {
    enabled: true,
    size,
    particleSize,
    density,
    bias: 0,
    linkSize: true,
    directionDynamics: 'random',
    directionRandom: 1,
    ...spray,
  },
});

/** One continuous band along the stroke. */
export const band = (size: number): Partial<BrushSettings> => ({
  size,
  isRibbon: true,
  usePressure: false,
  stabilization: 16,
});
