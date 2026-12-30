import { strFromU8, unzipSync } from 'fflate';
import {
  BristleSettings,
  BrushDynamics,
  CspAngleDynamicsMode,
  CspBrush,
  CspBrushCombineMode,
  CspDualBrushConfig,
  CspPaperTextureMode,
  CspSensorConfig,
  CspSubTip,
  CspTipFlipMode,
  DEFAULT_BRUSH_DYNAMICS,
  DualBrushCompositeMode,
  ImpastoSettings,
  NaturalPaintSettings,
  SurfaceTextureId,
  WatercolorSettings,
} from '../types/editor';
import { t } from '../i18n';
import { mokoBuiltinPaper, mokoBuiltinTip, mokoFiberPaper } from './mokoTips';
import { bytesToDataUrl } from './sutParser';

/**
 * Brushes of moko.art (`.mokobrushes`): a ZIP with `manifest.json` and PNG tips. The settings follow
 * Photoshop: percentages, a control plus jitter per property, and texture depth.
 */
export const MOKO_EXTENSION = '.mokobrushes';

/** Most files have no brush size (Moko keeps the current one), so those brushes start with this. */
const DEFAULT_SIZE = 60;
/** The built-in papers are coarser than Moko's own textures (matched by eye). */
const BUILTIN_PAPER_SCALE = 0.5;
/** Moko leaves the detail of color streaks out while it is at its default (matched by eye). */
const DEFAULT_STREAK_DETAIL = 50;
/** How much larger the second brush looks in Moko when it washes the paint out (matched by eye). */
const WASH_OUT_SIZE = 1.4;
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;

type Json = Record<string, unknown>;

export interface MokoBrushGroup {
  groupName: string;
  brushes: CspBrush[];
  skippedCount: number;
}

const obj = (v: unknown): Json | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const percent = (v: unknown, fallback: number): number => clamp(num(v, fallback) / 100, 0, 1);
const degrees = (v: number): number => ((v % 360) + 360) % 360;
/** `linearHeight` -> `linear-height` */
const kebab = (v: unknown): string =>
  str(v)
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/[\s_]+/g, '-')
    .toLowerCase();

const COMBINE_MODES: Partial<Record<string, CspBrushCombineMode>> = {
  ...Object.fromEntries(
    [
      'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn',
      'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color',
      'luminosity', 'linear-burn', 'linear-dodge', 'vivid-light', 'linear-light', 'pin-light',
      'hard-mix', 'subtract', 'divide', 'darker-color', 'lighter-color', 'behind', 'clear',
    ].map((mode) => [mode, mode as CspBrushCombineMode])
  ),
};

const TEXTURE_MODES: Partial<Record<string, CspPaperTextureMode>> = {
  multiply: 'multiply',
  subtract: 'subtract',
  darken: 'compare',
  overlay: 'overlay',
  'color-dodge': 'color-dodge',
  'color-burn': 'color-burn',
  'linear-burn': 'linear-burn',
  'hard-mix': 'hard-mix',
  height: 'height-linear',
  'linear-height': 'height-linear',
};

const DUAL_MODES: Partial<Record<string, DualBrushCompositeMode>> = {
  multiply: 'multiply',
  darken: 'darken',
  overlay: 'overlay',
  'color-dodge': 'color-dodge',
  'color-burn': 'color-burn-photoshop',
  'linear-burn': 'linear-burn',
  'hard-mix': 'hard-mix',
  subtract: 'subtract',
  // The second brush lets the paint through: soft where it is faint (matched by eye).
  height: 'multiply',
  'linear-height': 'height-photoshop',
};

/** Moko names its own textures but does not put them in the file: the closest built-in paper. */
const PAPERS: Array<[RegExp, SurfaceTextureId]> = [
  [/snow/, 'stipple-grain'],
  [/burlap|sack|jute/, 'coarse-burlap'],
  [/linen|canvas/, 'linen-canvas'],
  [/cotton|cloth|fabric/, 'fine-cotton'],
  [/watercolou?r|cold/, 'cold-press-watercolor'],
  [/gesso|plaster/, 'gesso-board'],
  [/sand/, 'sanded-pastel'],
  [/pencil|sketch|paper/, 'sketch-tooth'],
  [/noise|grain|stipple|dots/, 'stipple-grain'],
];

interface PaperTone {
  brightness: number;
  contrast: number;
}

/**
 * Moko's "Snow" is much lighter than the paper that replaces it, so the same brightness and contrast
 * would wipe out the stroke. Matched by eye to strokes painted in Moko.
 */
function standInTone(name: string, mode: CspPaperTextureMode, tone: PaperTone): PaperTone {
  if (!name.includes('snow')) return tone;
  return mode === 'height-linear'
    ? { brightness: tone.brightness - 5, contrast: 90 }
    : { brightness: 100 + tone.brightness * 0.35, contrast: tone.contrast * 0.2 };
}

/**
 * How much more or less paint the stand-in for "Impasto" takes than its depth says. Measured on
 * strokes painted in Moko: inverted, only its ridges catch paint; otherwise it fills up almost fully.
 */
function standInDepth(name: string, mode: CspPaperTextureMode, inverted: boolean): number {
  if (!name.includes('impasto') || mode !== 'height-linear') return 1;
  return inverted ? 0.75 : 1.2;
}

function curveOf(input: Json): [number, number][] | undefined {
  const points = list(input.curve).flatMap((p): [number, number][] =>
    Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])
      ? [[clamp(p[0], 0, 1), clamp(p[1], 0, 1)]]
      : []
  );
  return points.length >= 2 ? points : undefined;
}

/**
 * Brushes made after Clip Studio's rules give pressure, tilt and speed their own range and curve.
 * Without this a curve that falls with the pressure would be read as one that rises.
 */
function sensorOfInputs(inputs: Json): CspSensorConfig {
  const sensor: CspSensorConfig = {};
  const pressure = obj(inputs.pressure);
  if (pressure) {
    Object.assign(sensor, {
      usePressure: true,
      pressureMin: percent(pressure.minimum, 0),
      pressureCurve: curveOf(pressure),
    });
  }
  const tilt = obj(inputs.tilt);
  if (tilt) {
    const tiltCurve = curveOf(tilt);
    const tiltMin = clamp(num(tilt.minimum, 0) / 100, 0, 10);
    Object.assign(sensor, {
      useTilt: true,
      tiltMin,
      tiltMax: clamp(num(tilt.maximum, 100) / 100, tiltMin, 10),
      tiltCurve,
      // The engine already reads tilt curves from a flat pen to an upright one, as "reverse" does.
      invertTilt: Boolean(tilt.reverse) !== Boolean(tiltCurve),
    });
  }
  const speed = obj(inputs.speed);
  if (speed) {
    const min = percent(speed.minimum, 0);
    const max = num(speed.maximum, 100) / 100;
    // The engine stops at 100 %, so a higher maximum is reached that much earlier.
    const full = max > 1 && min < 1 ? (1 - min) / (max - min) : 1;
    Object.assign(sensor, {
      useVelocity: true,
      velocityMin: min,
      velocityCurve:
        curveOf(speed) ?? (full < 1 ? ([[0, 0], [full, 1], [1, 1]] as [number, number][]) : undefined),
      invertVelocity: Boolean(speed.reverse),
    });
  }
  return sensor;
}

/** Fade steps are dab counts; the engine fades over a distance. */
function sensorOf(
  dynamic: Json | undefined,
  stepPx: number,
  fallbackMin: number,
  withJitter = false
): CspSensorConfig | undefined {
  const min = percent(dynamic?.minimum, fallbackMin);
  const jitter = withJitter ? percent(dynamic?.jitter, 0) : 0;
  const inputs = obj(dynamic?.inputs);
  const sensor = inputs ? sensorOfInputs(inputs) : {};
  switch (inputs ? 'inputs' : kebab(dynamic?.control)) {
    case 'pressure':
      Object.assign(sensor, { usePressure: true, pressureMin: min });
      break;
    case 'tilt':
      Object.assign(sensor, { useTilt: true, tiltMin: min, tiltMax: 1 });
      break;
    case 'fade':
      Object.assign(sensor, {
        useDistance: true,
        distanceMin: min,
        distanceMaxPx: Math.max(1, num(dynamic?.fadeSteps, 25) * stepPx),
        invertDistance: true,
      });
      break;
  }
  if (jitter > 0) Object.assign(sensor, { useRandom: true, randomMin: 1 - jitter });
  return Object.keys(sensor).length > 0 ? sensor : undefined;
}

function angleModeOf(settings: Json, control: string): CspAngleDynamicsMode {
  switch (control) {
    case 'tilt':
      return 'tilt';
    case 'direction':
      return 'direction';
    case 'initial-direction':
      return 'initial-direction';
    case 'rotation':
    case 'twist':
      return 'twist';
    default:
      return settings.followDir ? 'direction' : 'none';
  }
}

const flipOf = (jitter: unknown): CspTipFlipMode => (jitter ? 'random' : 'none');

/** One light for every Moko brush: a layer keeps the light of its first stroke (matched by eye). */
const OIL_LIGHT = {
  depth: 0.72,
  gloss: 0.6,
  reliefContrast: 0.6,
  lightAzimuth: 225,
  lightElevation: 50,
};

/** Moko's oil paint ("natural"): the tip still shapes the dabs, the bristles comb the wet paint. */
function oilPaintOf(natural: Json): Partial<CspBrush> {
  const load = percent(natural.load, 50);
  const mix = percent(natural.mix, 50);
  const viscosity = percent(natural.viscosity, 50);
  const bristles = percent(natural.bristles, 50);
  const bristle: BristleSettings = {
    profile: natural.contact === 'round' ? 'round' : 'flat',
    count: Math.round(28 + bristles * 36),
    clumping: 0.35,
    stiffness: 0.6,
    length: 0.2 + percent(natural.length, 50) * 0.8,
    splay: 0,
    // How deep they comb: many fine bristles leave shallow grooves, no bristles leave none.
    irregularity: bristles > 0 ? 1 - bristles * 0.7 : 0,
    edgeRidge: 0,
  };
  const naturalPaint: NaturalPaintSettings = {
    enabled: true,
    spatialMixing: true,
    pigmentMixingStrength: 0.85,
    paintLoad: 1,
    depletionRate: (1 - load) * 0.4,
    wetness: mix,
    viscosity,
    autoClean: true,
    chargePerPressure: 0,
    // Thick paint skips over the canvas where the brush is dry, thin paint still runs into it.
    dryBrush: Math.min(1, percent(natural.dryness, 0) * viscosity * 1.3),
    granulation: 0,
  };
  const impasto: ImpastoSettings = {
    enabled: true,
    bristleRelief: 0.1 + load * 0.45,
    ...OIL_LIGHT,
  };
  return {
    renderMode: 'oil-stamp',
    bristle,
    naturalPaint,
    impasto,
    mixGroundColor: obj(natural.mixing)?.sampleAllLayers !== false,
    perceptualMixing: true,
    // "blend" only moves the paint already on the canvas, "paint-blend" adds its own.
    mixingMode: natural.mode === 'blend' ? 'smear' : 'blend',
    amountOfPaint: natural.mode === 'blend' ? 0 : 1 - mix * 0.6,
    densityOfPaint: 1,
    colorStretch: percent(natural.drag, 50),
  };
}

function watercolorOf(watercolor: Json): WatercolorSettings {
  return {
    enabled: true,
    water: percent(watercolor.water, 50),
    pigment: percent(watercolor.pigment, 100),
    spread: percent(watercolor.spread, 50),
    edge: percent(watercolor.edge, 50),
    pull: percent(watercolor.pull, 35),
    granulation: percent(watercolor.granulation, 30),
    paperScale: percent(watercolor.paperScale, 50),
  };
}

function pngSize(png: Uint8Array): { width: number; height: number } | null {
  if (png.length < 24 || png[0] !== 0x89 || png[1] !== 0x50) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

type ReadTip = (path: unknown, isColor?: boolean) => CspSubTip | undefined;

function parseDual(dual: Json, tip: CspSubTip | undefined): CspDualBrushConfig {
  const scatter = num(obj(dual.scatterDynamics)?.jitter, num(dual.scatter, 0)) / 100;
  const count = clamp(Math.round(num(dual.count, 1)), 1, 10);
  return {
    enabled: true,
    compositeMode: DUAL_MODES[kebab(dual.blend)] ?? 'multiply',
    linkSizeWithMain: true,
    sizeRatio: clamp(num(dual.sizeRatio, 1), 0.05, 8),
    spacing: clamp(num(dual.spacing, 25) / 100, 0.01, 4),
    hardness: percent(dual.hardness, 100),
    thickness: clamp(percent(dual.roundness, 100), 0.05, 1),
    thicknessVertical: false,
    density: 1,
    angle: degrees(num(dual.baseAngle, 0)),
    angleDynamics: 'none',
    flipH: flipOf(dual.flip),
    flipV: flipOf(dual.flip),
    scatter,
    tipDataUrl: tip?.dataUrl,
    isColorTip: false,
    isDualToneTip: false,
    dynamics: {
      ...DEFAULT_BRUSH_DYNAMICS,
      scatter,
      scatterBothAxes: Boolean(dual.bothAxes),
      count,
      angleJitter: percent(dual.angleJitter, 0),
    },
  };
}

function parseBrush(
  entry: Json,
  readTip: ReadTip,
  readPattern: (source: string) => string | undefined
): CspBrush {
  const s = obj(entry.settings)!;
  const dyn = obj(s.dynamics) ?? {};
  const d = (name: string) => obj(dyn[name]);

  const isColorTip = Boolean(str(s.tipColor)) && s.tipColor !== 'mask';
  const tip = readTip(entry.tip, isColorTip) ?? mokoBuiltinTip(str(s.tip));
  const nozzles = obj(s.nozzles);
  const subTips = nozzles?.enabled
    ? list(entry.nozzles)
        .map((n) => readTip(typeof n === 'string' ? n : (obj(n)?.tip ?? obj(n)?.file), isColorTip))
        .filter((t): t is CspSubTip => Boolean(t))
    : [];

  const texture = obj(s.texture);
  const size = clamp(num(s.size, DEFAULT_SIZE), 1, 5000);
  // Photoshop spaces dabs by the short side of the tip, the engine by its extent along the stroke.
  const aspect = tip ? Math.min(tip.width, tip.height) / Math.max(tip.width, tip.height) : 1;
  const spacing = clamp(
    (num(s.spacing, 25) / 100) * (s.spacingBasis === 'shortSide' ? Math.sqrt(aspect) : 1),
    0.01,
    4
  );
  const sensor = (name: string, min: number, jitter = false) =>
    sensorOf(d(name), spacing * size, min, jitter);

  const sizeSensor = sensor('size', num(s.minSize, 0));
  const angle = d('angle');
  const angleMode = angleModeOf(s, kebab(angle?.control));

  const color = obj(s.colorDyn);
  const jitterOf = (name: string) => percent(color?.[name], 0);
  const dynamics: BrushDynamics = {
    ...DEFAULT_BRUSH_DYNAMICS,
    sizeJitter: percent(d('size')?.jitter, num(s.sizeJit, 0)),
    angleJitter: percent(angle?.jitter, num(s.angleJit, 0)),
    roundnessJitter: percent(d('roundness')?.jitter, 0),
    flowJitter: percent(d('flow')?.jitter, num(s.flowJit, 0)),
    scatter: clamp(num(d('scatter')?.jitter, num(s.scatter, 0)) / 100, 0, 4),
    scatterBothAxes: Boolean(s.bothAxes),
    count: clamp(Math.round(num(s.count, 1)), 1, 10),
    ...(angleMode === 'tilt'
      ? {
          tiltAngleOffset: clamp(num(angle?.tiltAngleOffset, 0), -360, 360),
          tiltFollowsDirection: Boolean(s.followDir),
        }
      : {}),
    ...(color
      ? {
          colorJitterEnabled: true,
          colorJitterPerStroke: color.perTip === false,
          foregroundBackgroundJitter: jitterOf('fgBgJitter'),
          hueJitter: jitterOf('hueJitter'),
          saturationJitter: jitterOf('satJitter'),
          brightnessJitter: jitterOf('briJitter'),
          // A jitter angle alone also means streaks; without either every dab gets its own color.
          colorStreakDetail: clamp(
            num(color.streakDetail, typeof color.jitterAngle === 'number' ? DEFAULT_STREAK_DETAIL : 0),
            0,
            100
          ),
          colorStreakAngle: clamp(num(color.jitterAngle, 0), -360, 360),
          saturationShift: clamp(num(color.purity, 0) / 100, -1, 1),
        }
      : {}),
  };

  const pressureYs = list(s.pressureCurve).filter((y): y is number => typeof y === 'number');
  const pressureCurve =
    pressureYs.length >= 2
      ? pressureYs.map((y, i): [number, number] => [i / (pressureYs.length - 1), clamp(y, 0, 1)])
      : undefined;

  const natural = obj(s.natural);
  const oil = natural?.enabled && natural.kind === 'oil' ? natural : undefined;

  const watercolor = obj(s.watercolor);

  // Wet paint runs into the paper, so its texture shows less (matched by eye).
  const wetFactor = watercolor ? 1 - percent(watercolor.spread, 50) * 0.3 : 1;

  const dual = obj(s.dual);
  const dualTip = dual ? readTip(entry.dualTip) : undefined;
  const dualConfig = dual ? parseDual(dual, dualTip) : undefined;
  // With buildup the paint is solid, and the second brush washes it out again like water would.
  const washesOut = Boolean(s.buildup) && dualConfig?.compositeMode === 'height-photoshop';

  const paperMode = TEXTURE_MODES[kebab(texture?.blend)] ?? 'multiply';
  // Photoshop's height modes subtract the texture, the engine subtracts what is dark in it.
  const paperInverted = Boolean(texture?.invert) !== (paperMode === 'height-linear');
  const textureName = `${str(texture?.name)} ${str(texture?.source)}`.toLowerCase();
  const filePaper = texture ? readPattern(str(texture.source)) : undefined;
  const paperTexture = filePaper ?? (texture ? mokoBuiltinPaper(textureName, Boolean(s.watercolor)) : undefined);
  const depthFactor = filePaper
    ? 1
    : standInDepth(textureName, paperMode, Boolean(texture?.invert));
  const fileTone: PaperTone = {
    brightness:
      num(texture?.brightness, 0) *
      (texture?.invert && texture.adjustBeforeInvert === false ? -1 : 1),
    contrast: num(texture?.contrast, 0),
  };
  // The stand-in for wet paper is already as soft as it should look.
  const tone = !paperTexture
    ? standInTone(textureName, paperMode, fileTone)
    : watercolor && !filePaper
      ? { brightness: fileTone.brightness * 0.3, contrast: fileTone.contrast * 0.6 }
      : fileTone;

  const paperOnDual = Boolean(washesOut && texture && texture.eachTip === false);
  if (dualConfig && washesOut) {
    dualConfig.compositeMode = 'subtract';
    dualConfig.sizeRatio = clamp((dualConfig.sizeRatio ?? 1) * WASH_OUT_SIZE, 0.05, 8);
    // Scatter counts in dab sizes: larger dabs must not fly further.
    if (dualConfig.scatter) dualConfig.scatter /= WASH_OUT_SIZE;
    if (dualConfig.dynamics) dualConfig.dynamics.scatter /= WASH_OUT_SIZE;
    if (texture && paperOnDual) {
      // The paper only shows where the paint is washed out, solid paint covers it.
      dualConfig.paperTexture = filePaper ?? mokoFiberPaper();
      dualConfig.paper = {
        density: percent(texture.depth, 100) * 0.65,
        brightness: 25,
        mode: 'multiply',
        mappingMode: 'canvas-locked',
        scale: clamp(num(texture.scale, 100) / 100, 0.05, 10),
        rotate: degrees(-num(texture.rotation, 0)),
        applyEachPlot: false,
      };
    }
  }

  return {
    id: `csp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    name: str(entry.name).trim() || 'Moko',
    ...(s.eraser ? { category: 'eraser' as const } : {}),
    badge: 'MOKO',
    desc: 'Moko Brush',
    tipDataUrl: tip?.dataUrl ?? subTips[0]?.dataUrl,
    tipWidth: tip?.width ?? subTips[0]?.width,
    tipHeight: tip?.height ?? subTips[0]?.height,
    isColorTip,
    isDualToneTip: false,
    subTips: subTips.length > 1 ? subTips : undefined,
    subTipOrder: subTips.length > 1 && str(nozzles?.mode) === 'random' ? 'random' : 'sequential',
    secondaryTipDataUrl: dualTip?.dataUrl,
    secondaryTipWidth: dualTip?.width,
    secondaryTipHeight: dualTip?.height,
    size,
    minSizeFactor: sizeSensor?.usePressure ? (sizeSensor.pressureMin ?? 0) : 1,
    opacity: Math.max(0.01, percent(s.opacity, 100)),
    flow: Math.max(0.01, percent(s.flow, 100)),
    // The strokes follow the same rules as Clip Studio's: opacity caps the stroke, dabs carry flow.
    cspRules: true,
    adjustDensityByGap: false,
    blendTipsMode: 'normal',
    brushCombineMode: COMBINE_MODES[kebab(s.blendMode)],
    spacing,
    hardness: percent(s.hardness, 100),
    thickness: clamp(percent(s.roundness, 100), 0.05, 1),
    thicknessVertical: false,
    thicknessSensor: sensor('roundness', num(s.minRoundness, 25)),
    angle: degrees(num(s.baseAngle, 0)),
    angleDynamics: angleMode,
    flipH: flipOf(s.flipXJit),
    flipV: flipOf(s.flipYJit),
    antiAlias: s.pixelEdges ? 0 : 2,
    usePressure: Boolean(sizeSensor?.usePressure),
    // This flag widens the dabs with the tilt; turning the tip with the pen works without it.
    useTilt: false,
    sizeSensor,
    opacitySensor: sensor('opacity', num(s.minOpacity, 0), true),
    densitySensor: sensor('flow', num(s.minFlow, 0)),
    smoothing: true,
    stabilization: clamp(Math.round(num(s.stabilizer, 0) / 2), 0, 50),
    sharpCorners: true,
    pressureCurve,
    pressureCurveGamma: clamp(num(s.gamma, 1), 0.2, 5),
    colorMixing: false,
    perceptualMixing: false,
    wetEdge: s.wetEdges ? 0.6 : 0,
    ...(texture && !paperOnDual
      ? {
          paperTexture,
          surfaceTextureId: paperTexture
            ? undefined
            : (PAPERS.find(([words]) => words.test(textureName))?.[1] ?? 'rough-pastel'),
          grainMappingMode: 'canvas-locked' as const,
          textureDensity: Math.min(1, percent(texture.depth, 100) * depthFactor * wetFactor),
          textureDensitySensor: sensorOf(
            obj(texture.depthDynamics),
            spacing * size,
            num(texture.minDepth, 0),
            true
          ),
          paperTextureMode: paperMode,
          paperTextureScale: clamp(
            (num(texture.scale, 100) / 100) * (paperTexture ? 1 : BUILTIN_PAPER_SCALE),
            0.05,
            10
          ),
          // Moko's angles turn counterclockwise, the document's y axis points down.
          paperTextureRotate: degrees(-num(texture.rotation, 0)),
          paperTextureReferenceSize: texture.followSize
            ? clamp(num(texture.referenceSize, size), 1, 5000)
            : undefined,
          paperTextureBrightness: clamp(tone.brightness, -100, 100),
          paperTextureContrast: clamp(tone.contrast, -100, 100),
          paperTextureInverted: paperInverted,
          paperTextureApplyEachPlot: texture.eachTip !== false,
        }
      : {}),
    dualBrush: Boolean(dualConfig),
    dualBrushConfig: dualConfig,
    dualBrushCompositeMode: dualConfig?.compositeMode,
    dynamics,
    ...(oil && !s.eraser ? oilPaintOf(oil) : {}),
    ...(watercolor && !s.eraser ? { watercolor: watercolorOf(watercolor) } : {}),
    importedAt: Date.now(),
    importSource: `moko:${str(entry.id) || str(entry.name)}`,
  };
}

/** Reads every brush of a `.mokobrushes` file, grouped the way Moko grouped them. */
export function parseMokoBrushes(
  fileBuffer: ArrayBuffer | Uint8Array,
  fileName = `Brushes${MOKO_EXTENSION}`
): MokoBrushGroup[] {
  const bytes = fileBuffer instanceof Uint8Array ? fileBuffer : new Uint8Array(fileBuffer);
  let files: Record<string, Uint8Array>;
  let manifest: Json | undefined;
  try {
    let total = 0;
    files = unzipSync(bytes, {
      filter: (f) => {
        total += f.originalSize;
        return total <= MAX_UNPACKED_BYTES;
      },
    });
    manifest = obj(JSON.parse(strFromU8(files['manifest.json'])));
  } catch {
    manifest = undefined;
  }
  if (!manifest || manifest.format !== 'mokobrush-brushes') {
    throw new Error(t('This is not a Moko brush file.'));
  }

  const readTip: ReadTip = (path, isColor = false) => {
    const png = files[str(path)];
    const dims = png && pngSize(png);
    if (!dims) return undefined;
    return { dataUrl: bytesToDataUrl(png, 'image/png'), ...dims, isColor, isDualToneTip: false };
  };
  const readPattern = (source: string): string | undefined => {
    const pattern = list(manifest.patterns)
      .map(obj)
      .find((p) => p && source && [p.id, p.source].includes(source));
    const path = pattern && Object.values(pattern).find((v) => typeof v === 'string' && files[v]);
    return path ? readTip(path)?.dataUrl : undefined;
  };

  const fallbackName = fileName.replace(/\.mokobrushes$/i, '').trim() || 'Moko';
  const groups = new Map<string, MokoBrushGroup>();
  for (const raw of list(manifest.brushes)) {
    const entry = obj(raw);
    const groupName = str(entry?.group).trim() || fallbackName;
    let group = groups.get(groupName);
    if (!group) groups.set(groupName, (group = { groupName, brushes: [], skippedCount: 0 }));
    if (entry && obj(entry.settings)) group.brushes.push(parseBrush(entry, readTip, readPattern));
    else group.skippedCount++;
  }
  return [...groups.values()];
}
