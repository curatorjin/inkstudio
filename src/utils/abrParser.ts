import { zlibSync } from 'fflate';
import {
  BrushDynamics,
  CspAngleDynamicsMode,
  CspBrush,
  CspBrushCombineMode,
  CspDualBrushConfig,
  CspPaperTextureMode,
  CspSensorConfig,
  CspTipFlipMode,
  DEFAULT_BRUSH_DYNAMICS,
  DualBrushCompositeMode,
} from '../types/editor';
import { interpolate, t } from '../i18n';
import { AbrDescriptor, AbrFile, AbrValue, GrayImage, readAbrFile } from './abrFile';
import { ABR_IMPORT_WARNINGS } from './cspImportWarnings';
import { bytesToDataUrl } from './sutParser';

/**
 * Photoshop brushes (`.abr`) and tool presets (`.tpl`). The numbers follow what Photoshop paints: its renders were measured
 * and the engine repeats that math for brushes with `photoshopRules`.
 */
export const ABR_EXTENSION = '.abr';

/** The engine keeps tips up to this size, larger ones only cost memory. */
const MAX_TIP_SIDE = 1024;
const MAX_PATTERN_SIDE = 2048;
const DRAWN_TIP_SIDE = 256;
/** How long the parser may keep the window busy before it lets it draw again. */
const BUSY_MS = 40;

export interface AbrBrushGroup {
  groupName: string;
  brushes: CspBrush[];
  skippedCount: number;
  notes?: string[];
}

const obj = (v: AbrValue): AbrDescriptor | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) ? v : undefined;
const str = (v: AbrValue): string => (typeof v === 'string' ? v : '');
const num = (v: AbrValue, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const percent = (v: AbrValue, fallback: number): number => clamp(num(v, fallback) / 100, 0, 1);
/** Photoshop's angles turn counterclockwise, the document's y axis points down. */
const clockwise = (v: AbrValue): number => (((-num(v, 0) % 360) + 360) % 360) || 0;
/** Built-in names look like `$$$/Presets/Brushes/Soft=Soft`. */
const nameOf = (v: AbrValue): string =>
  str(v)
    .replace(/^\$\$\$\/[^=]*=/, '')
    .trim();

const COMBINE_MODES: Partial<Record<string, CspBrushCombineMode>> = {
  Drkn: 'darken',
  Mltp: 'multiply',
  CBrn: 'color-burn',
  linearBurn: 'linear-burn',
  darkerColor: 'darker-color',
  Lghn: 'lighten',
  Scrn: 'screen',
  CDdg: 'color-dodge',
  linearDodge: 'add-glow',
  lighterColor: 'lighter-color',
  Ovrl: 'overlay',
  SftL: 'soft-light',
  HrdL: 'hard-light',
  vividLight: 'vivid-light',
  linearLight: 'linear-light',
  pinLight: 'pin-light',
  hardMix: 'hard-mix',
  Dfrn: 'difference',
  Xclu: 'exclusion',
  blendSubtraction: 'subtract',
  Sbtr: 'subtract',
  blendDivide: 'divide',
  'H   ': 'hue',
  'Strt': 'saturation',
  'Clr ': 'color',
  Lmns: 'luminosity',
  Bhnd: 'behind',
  Cler: 'clear',
};

const TEXTURE_MODES: Partial<Record<string, CspPaperTextureMode>> = {
  Mltp: 'multiply',
  blendSubtraction: 'subtract',
  Sbtr: 'subtract',
  Drkn: 'compare',
  Ovrl: 'overlay',
  CDdg: 'color-dodge',
  CBrn: 'color-burn',
  linearBurn: 'linear-burn',
  hardMix: 'hard-mix',
  height: 'height',
  Hght: 'height',
  linearHeight: 'height-linear',
};

const DUAL_MODES: Partial<Record<string, DualBrushCompositeMode>> = {
  Mltp: 'multiply',
  blendSubtraction: 'subtract',
  Sbtr: 'subtract',
  Drkn: 'darken',
  Ovrl: 'overlay',
  CDdg: 'color-dodge',
  CBrn: 'color-burn-photoshop',
  linearBurn: 'linear-burn',
  hardMix: 'hard-mix',
  height: 'height',
  Hght: 'height',
  linearHeight: 'height-photoshop',
};

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function pngChunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < body.length + 8; i++) crc = CRC_TABLE[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(body.length + 8, ~crc >>> 0);
  return out;
}

/** PNG of one channel: black paint with that coverage, or plain gray. */
export function encodeGrayPng(image: GrayImage, as: 'coverage' | 'gray'): Uint8Array {
  const { width, height, data } = image;
  const channels = as === 'coverage' ? 2 : 1;
  const raw = new Uint8Array((width * channels + 1) * height);
  for (let y = 0, at = 0; y < height; y++) {
    at++;
    for (let x = 0; x < width; x++, at += channels) raw[at + channels - 1] = data[y * width + x];
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, as === 'coverage' ? 4 : 0], 8);
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlibSync(raw, { level: 4 })),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    png.set(part, at);
    at += part.length;
  }
  return png;
}

/** Shrinks a picture by averaging everything that falls into a pixel. */
function shrink(image: GrayImage, maxSide: number): GrayImage {
  const scale = maxSide / Math.max(image.width, image.height);
  if (scale >= 1) return image;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const half = new Float32Array(width * image.height);
  average(image.data, half, image.width, width, image.height, 1, image.width, width);
  const out = new Float32Array(width * height);
  average(half, out, image.height, height, width, width, 1, 1);
  return { width, height, data: Uint8Array.from(out, (v) => Math.round(v)) };
}

function average(
  src: ArrayLike<number>,
  dst: Float32Array,
  from: number,
  to: number,
  lines: number,
  step: number,
  srcLine: number,
  dstLine: number
): void {
  const size = from / to;
  for (let i = 0; i < to; i++) {
    const start = i * size;
    const end = Math.min(from, start + size);
    for (let line = 0; line < lines; line++) {
      let sum = 0;
      for (let k = Math.floor(start); k < end; k++) {
        sum += src[line * srcLine + k * step] * (Math.min(end, k + 1) - Math.max(start, k));
      }
      dst[line * dstLine + i * step] = sum / (end - start);
    }
  }
}

function mirror(image: GrayImage, flipX: boolean, flipY: boolean): GrayImage {
  if (!flipX && !flipY) return image;
  const { width, height } = image;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = flipY ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      data[y * width + x] = image.data[row * width + (flipX ? width - 1 - x : x)];
    }
  }
  return { width, height, data };
}

// ---------------------------------------------------------------------------
// Tips
// ---------------------------------------------------------------------------

interface Tip {
  dataUrl: string;
  width: number;
  height: number;
}

interface TipShape {
  tip?: Tip;
  size: number;
  hardness: number;
  roundness: number;
  angle: number;
  spacing: number;
  warning?: string;
}

/** Random numbers that repeat, so importing a file twice gives the same tip. */
function repeatableRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A tip made of soft dots inside an ellipse: bristles seen from below, or airbrush spatter. */
function dottedTip(
  count: number,
  radius: number,
  flatness: number,
  gather: number,
  seed: number
): GrayImage {
  const side = DRAWN_TIP_SIDE;
  const width = side;
  const height = Math.max(8, Math.round(side * flatness));
  const data = new Uint8Array(width * height);
  const random = repeatableRandom(seed);
  for (let n = 0; n < count; n++) {
    const angle = random() * Math.PI * 2;
    const reach = random() ** gather;
    const strength = 110 + random() * 145;
    const dot = Math.max(1, radius * (0.7 + random() * 0.6));
    const cx = width / 2 + Math.cos(angle) * reach * (width / 2 - dot - 1);
    const cy = height / 2 + Math.sin(angle) * reach * Math.max(0, height / 2 - dot - 1);
    for (let y = Math.max(0, Math.floor(cy - dot)); y <= Math.min(height - 1, cy + dot); y++) {
      for (let x = Math.max(0, Math.floor(cx - dot)); x <= Math.min(width - 1, cx + dot); x++) {
        const edge = clamp(dot + 0.5 - Math.hypot(x - cx, y - cy), 0, 1);
        const at = y * width + x;
        data[at] = Math.max(data[at], edge * strength);
      }
    }
  }
  return { width, height, data };
}

/** Square and triangle tips of the erodible pencils. */
function polygonTip(triangle: boolean): GrayImage {
  const side = DRAWN_TIP_SIDE;
  const data = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) {
    const reach = triangle ? (y + 1) / side : 1;
    for (let x = 0; x < side; x++) {
      data[y * side + x] = 255 * clamp((side / 2) * reach - Math.abs(x + 0.5 - side / 2) + 0.5, 0, 1);
    }
  }
  return { width: side, height: side, data };
}

/** The tips Photoshop bends or wears down while painting: here they keep the shape of a light touch. */
function physicalTip(brush: AbrDescriptor): { image?: GrayImage; hardness: number; roundness: number } {
  const shape = num(brush['Shp '], 0);
  if (brush._class === 'dBrush') {
    // These percentages are stored as fractions.
    const density = clamp(num(brush.Dnst, 0.5), 0.01, 1);
    const thickness = clamp(num(brush.thickness, 0.1), 0, 2);
    const flat = shape >= 5 ? 0.3 : 1;
    const count = Math.round((40 + density * 360) * Math.sqrt(flat));
    return {
      image: dottedTip(count, 2 + thickness * 10, flat, 0.55, shape + 11),
      hardness: 1,
      roundness: 1,
    };
  }
  if (num(brush.dtipsType, 0) === 1) {
    const granularity = percent(brush.dtipsAirbrushGranularity, 0);
    if (granularity < 0.01) {
      return { hardness: percent(brush.dtipsHardness, 0) * 0.5, roundness: 1 };
    }
    const count = clamp(Math.round(num(brush.dtipsAirbrushSplatCount, 100)), 5, 600);
    const dot = 1.5 + percent(brush.dtipsAirbrushSplatSize, 1) * 24;
    return { image: dottedTip(count, dot, 1, 0.9, 23), hardness: 1, roundness: 1 };
  }
  if (shape === 3 || shape === 4) return { image: polygonTip(shape === 4), hardness: 1, roundness: 1 };
  // A pointed tip touches with its middle first.
  const hardness = 0.4 + percent(brush.dtipsHardness, 100) * (shape === 0 ? 0.4 : 0.6);
  return { hardness, roundness: shape === 1 ? 0.3 : 1 };
}

type LoadTip = (id: string, flipX: boolean, flipY: boolean) => Tip | undefined;

function tipShapeOf(brush: AbrDescriptor, name: string, loadTip: LoadTip): TipShape {
  const shape: TipShape = {
    size: clamp(num(brush.Dmtr, 30), 1, 5000),
    hardness: percent(brush.Hrdn, 100),
    roundness: clamp(percent(brush.Rndn, 100), 0.05, 1),
    angle: clockwise(brush.Angl),
    // Without "Spacing" Photoshop paints a dab per pen event, which is close to a tight spacing.
    spacing: brush.Intr === false ? 0.05 : clamp(num(brush.Spcn, 25) / 100, 0.01, 10),
  };
  if (brush._class === 'sampledBrush') {
    shape.tip = loadTip(str(brush.sampledData), brush.flipX === true, brush.flipY === true);
    if (!shape.tip) shape.warning = interpolate(ABR_IMPORT_WARNINGS.missingTip, { name });
  } else if (brush._class !== 'computedBrush') {
    const { image, hardness, roundness } = physicalTip(brush);
    if (image) shape.tip = tipFromImage(image);
    shape.hardness = hardness;
    shape.roundness *= roundness;
    shape.warning = ABR_IMPORT_WARNINGS.physicalTip;
  }
  return shape;
}

function tipFromImage(image: GrayImage): Tip {
  const small = shrink(image, MAX_TIP_SIDE);
  return {
    dataUrl: bytesToDataUrl(encodeGrayPng(small, 'coverage'), 'image/png'),
    width: small.width,
    height: small.height,
  };
}

// ---------------------------------------------------------------------------
// Dynamics
// ---------------------------------------------------------------------------

/** "Control" of a property (`bVTy`). */
const enum Control {
  Off = 0,
  Fade = 1,
  Pressure = 2,
  Tilt = 3,
  InitialDirection = 5,
  Direction = 6,
  InitialRotation = 7,
  Rotation = 8,
}

interface Pose {
  pressure?: number;
}

const controlOf = (dynamic: AbrDescriptor | undefined): number => num(dynamic?.bVTy, 0);

/** Random share that is left once the property has a minimum. */
const jitterOf = (dynamic: AbrDescriptor | undefined, min: number): number =>
  percent(dynamic?.jitter, 0) * (1 - min);

/**
 * The property runs from its minimum to its full value with the pen. Fade steps count dabs, the
 * engine fades over a distance.
 */
function sensorOf(
  dynamic: AbrDescriptor | undefined,
  min: number,
  stepPx: number,
  pose: Pose,
  withJitter = false
): CspSensorConfig | undefined {
  const sensor: CspSensorConfig = {};
  switch (controlOf(dynamic)) {
    case Control.Fade:
      sensor.useDistance = true;
      sensor.distanceMin = min;
      sensor.distanceMaxPx = Math.max(1, num(dynamic?.fStp, 25) * stepPx);
      sensor.invertDistance = true;
      break;
    case Control.Pressure:
      sensor.usePressure = true;
      sensor.pressureMin = min;
      if (pose.pressure !== undefined) {
        // The brush pose holds the pressure still.
        sensor.pressureMin = 0;
        const held = min + (1 - min) * pose.pressure;
        sensor.pressureCurve = [
          [0, held],
          [1, held],
        ];
      }
      break;
    case Control.Tilt:
      sensor.useTilt = true;
      sensor.tiltMin = min;
      sensor.tiltMax = 1;
      break;
  }
  const jitter = withJitter ? jitterOf(dynamic, min) : 0;
  if (jitter > 0) {
    sensor.useRandom = true;
    sensor.randomMin = 1 - jitter;
  }
  return Object.keys(sensor).length > 0 ? sensor : undefined;
}

function angleModeOf(dynamic: AbrDescriptor | undefined): CspAngleDynamicsMode {
  switch (controlOf(dynamic)) {
    case Control.Tilt:
      return 'tilt';
    case Control.InitialDirection:
      return 'initial-direction';
    case Control.Direction:
      return 'direction';
    case Control.InitialRotation:
    case Control.Rotation:
      return 'twist';
    default:
      return 'none';
  }
}

const flipOf = (on: AbrValue): CspTipFlipMode => (on === true ? 'random' : 'none');

const scatterOf = (dynamic: AbrDescriptor | undefined): number =>
  // 100 % reaches half a brush size to each side.
  clamp(num(dynamic?.jitter, 0) / 200, 0, 5);

/** The scatter settings, which the second brush has too. */
function scatterDynamics(
  source: AbrDescriptor,
  stepPx: number,
  pose: Pose
): Partial<BrushDynamics> {
  if (source.useScatter !== true) return {};
  const scatter = obj(source.scatterDynamics);
  const count = obj(source.countDynamics);
  return {
    scatter: scatterOf(scatter),
    scatterBothAxes: source.bothAxes === true,
    scatterSensor: sensorOf(scatter, percent(scatter?.['Mnm '], 0), stepPx, pose),
    count: clamp(Math.round(num(source['Cnt '], 1)), 1, 16),
    countJitter: percent(count?.jitter, 0),
    countSensor: sensorOf(count, percent(count?.['Mnm '], 0), stepPx, pose),
  };
}

// ---------------------------------------------------------------------------
// Texture, second brush, tools
// ---------------------------------------------------------------------------

interface Paper {
  dataUrl: string;
  /** Paper pixels per pixel of `dataUrl`. */
  scale: number;
}
type LoadPaper = (id: string, name: string) => Paper | undefined;

/**
 * Depth of the texture under the pen. The height modes dig deeper the harder one presses. All others
 * work the other way round in Photoshop: full pressure presses the paint into the paper and leaves
 * only the minimum depth of texture.
 */
function textureDepthOf(
  source: AbrDescriptor,
  mode: CspPaperTextureMode,
  stepPx: number,
  pose: Pose
): { depth: number; sensor?: CspSensorConfig } {
  const depth = percent(source.textureDepth, 100);
  const dynamic = obj(source.textureDepthDynamics);
  if (source.TxtC !== true || !dynamic) return { depth };
  const min = percent(source.minimumDepth, 0);
  const control = controlOf(dynamic);
  const controlled = [Control.Fade, Control.Pressure, Control.Tilt].includes(control);
  if (!controlled || mode === 'height' || mode === 'height-linear') {
    return { depth, sensor: sensorOf(dynamic, controlled ? min : 0, stepPx, pose, true) };
  }
  const deepest = min + Math.max(0, depth - min) * (1 - min);
  const least = deepest > 0 ? clamp(min / deepest, 0, 1) : 0;
  const sensor = sensorOf(dynamic, least, stepPx, pose, true);
  if (!sensor) return { depth: deepest };
  if (control === Control.Pressure) {
    const at = pose.pressure;
    sensor.pressureMin = 0;
    sensor.pressureCurve = [
      [0, at === undefined ? 1 : 1 - (1 - least) * at],
      [1, at === undefined ? least : 1 - (1 - least) * at],
    ];
  } else if (control === Control.Tilt) {
    sensor.invertTilt = true;
  } else {
    sensor.invertDistance = false;
  }
  return { depth: deepest, sensor };
}

function textureOf(
  source: AbrDescriptor,
  stepPx: number,
  pose: Pose,
  loadPaper: LoadPaper,
  warnings: string[]
): Partial<CspBrush> {
  const pattern = obj(source.Txtr);
  if (source.useTexture !== true || !pattern) return {};
  const name = nameOf(pattern['Nm  ']);
  const paper = loadPaper(str(pattern.Idnt), name);
  if (!paper) {
    warnings.push(interpolate(ABR_IMPORT_WARNINGS.missingPattern, { name: name || '?' }));
    return {};
  }
  const mode = TEXTURE_MODES[str(source.textureBlendMode)] ?? 'multiply';
  const { depth, sensor } = textureDepthOf(source, mode, stepPx, pose);
  return {
    paperTexture: paper.dataUrl,
    grainMappingMode: 'canvas-locked',
    textureDensity: depth,
    textureDensitySensor: sensor,
    paperTextureMode: mode,
    paperTextureScale: clamp((num(source.textureScale, 100) / 100) * paper.scale, 0.05, 20),
    paperTextureBrightness: clamp(num(source.textureBrightness, 0), -150, 150),
    paperTextureContrast: clamp(num(source.textureContrast, 0), -50, 100),
    paperTextureInverted: source.InvT === true,
    paperTextureApplyEachPlot: source.TxtC === true,
  };
}

function dualOf(
  source: AbrDescriptor | undefined,
  mainSize: number,
  pose: Pose,
  loadTip: LoadTip,
  warnings: string[]
): CspDualBrushConfig | undefined {
  const brush = obj(source?.Brsh);
  if (source?.useDualBrush !== true || !brush) return undefined;
  const shape = tipShapeOf(brush, nameOf(brush['Nm  ']) || '?', loadTip);
  if (shape.warning) warnings.push(shape.warning);
  const dynamics: BrushDynamics = {
    ...DEFAULT_BRUSH_DYNAMICS,
    ...scatterDynamics(source, shape.spacing * shape.size, pose),
  };
  return {
    enabled: true,
    compositeMode: DUAL_MODES[str(source.BlnM)] ?? 'multiply',
    linkSizeWithMain: true,
    sizeRatio: clamp(shape.size / mainSize, 0.01, 50),
    spacing: shape.spacing,
    hardness: shape.hardness,
    thickness: shape.roundness,
    thicknessVertical: false,
    density: 1,
    angle: shape.angle,
    angleDynamics: 'none',
    flipH: flipOf(source.Flip),
    flipV: flipOf(source.Flip),
    scatter: dynamics.scatter,
    tipDataUrl: shape.tip?.dataUrl,
    isColorTip: false,
    isDualToneTip: false,
    dynamics,
  };
}

/** What the smudge tool, the mixer brush, the pencil and the eraser add to the plain brush. */
function toolOf(tool: AbrDescriptor | undefined): Partial<CspBrush> {
  switch (tool?._class) {
    case 'ErTl':
      return { category: 'eraser' };
    case 'PcTl':
      return { antiAlias: 0 };
    case 'SmTl':
      return {
        category: 'blend',
        colorMixing: true,
        perceptualMixing: false,
        mixingMode: 'smear',
        amountOfPaint: 0,
        densityOfPaint: 1,
        colorStretch: percent(tool['Prs '], 50),
        mixGroundColor: tool.SmdS === true,
      };
    case 'MixB': {
      const wetness = percent(tool.wetness, 50);
      return {
        colorMixing: true,
        perceptualMixing: false,
        mixingMode: 'blend',
        amountOfPaint: 1 - wetness * percent(tool.mix, 50),
        densityOfPaint: Math.max(0.05, percent(tool.dryness, 75)),
        colorStretch: wetness,
        mixGroundColor: tool.sampleAllLayers === true,
      };
    }
    default:
      return {};
  }
}

// ---------------------------------------------------------------------------
// Brush
// ---------------------------------------------------------------------------

function parseBrush(
  source: AbrDescriptor,
  brush: AbrDescriptor,
  loadTip: LoadTip,
  loadPaper: LoadPaper
): CspBrush {
  const name = nameOf(source['Nm  ']) || 'Photoshop';
  const warnings: string[] = [];
  const shape = tipShapeOf(brush, name, loadTip);
  if (shape.warning) warnings.push(shape.warning);
  const { size, spacing } = shape;
  const aspect = shape.tip
    ? Math.min(shape.tip.width, shape.tip.height) / Math.max(shape.tip.width, shape.tip.height)
    : 1;
  const stepPx = spacing * size * Math.min(aspect, shape.roundness);

  const pose: Pose =
    source.useBrushPose === true && source.overridePosePressure === true
      ? { pressure: percent(source.brushPosePressure, 100) }
      : {};
  const tool = obj(source.toolOptions);

  const useShape = source.useTipDynamics === true;
  const sizeDynamic =
    (useShape ? obj(source.szVr) : undefined) ??
    (tool?.usePressureOverridesSize === true ? { bVTy: Control.Pressure } : undefined);
  const minSize = percent(source.minimumDiameter, 0);
  const sizeSensor = sensorOf(sizeDynamic, minSize, stepPx, pose);
  const angleDynamic = useShape ? obj(source.angleDynamics) : undefined;
  const angleSensor = sensorOf(angleDynamic, 0, stepPx, pose);
  const roundDynamic = useShape ? obj(source.roundnessDynamics) : undefined;
  const minRound = percent(source.minimumRoundness, 25);

  const usePaint = source.usePaintDynamics === true;
  const flowDynamic = usePaint ? obj(source.prVr) : undefined;
  const minFlow = percent(flowDynamic?.['Mnm '], 0);
  const opacityDynamic =
    (usePaint ? obj(source.opVr) : undefined) ??
    (tool?.usePressureOverridesOpacity === true ? { bVTy: Control.Pressure } : undefined);

  const useColor = source.useColorDynamics === true;
  const colorDynamic = useColor ? obj(source.clVr) : undefined;
  const colorSensor = sensorOf(colorDynamic, percent(colorDynamic?.['Mnm '], 0), stepPx, pose);

  const dynamics: BrushDynamics = {
    ...DEFAULT_BRUSH_DYNAMICS,
    sizeJitter: jitterOf(sizeDynamic, minSize),
    // Half a turn to each side is reached at 50 %.
    angleJitter: Math.min(1, percent(angleDynamic?.jitter, 0) * 2),
    roundnessJitter: jitterOf(roundDynamic, minRound),
    flowJitter: jitterOf(flowDynamic, minFlow),
    ...scatterDynamics(source, stepPx, pose),
    ...(useColor
      ? {
          colorJitterEnabled: true,
          colorJitterPerStroke: source.colorDynamicsPerTip === false,
          foregroundBackgroundJitter: percent(colorDynamic?.jitter, 0),
          foregroundBackgroundControl: colorSensor ? true : undefined,
          subColorMixSensor: colorSensor,
          hueJitter: percent(source['H   '], 0),
          saturationJitter: percent(source.Strt, 0),
          brightnessJitter: percent(source.Brgh, 0),
          saturationShift: clamp(num(source.purity, 0) / 100, -1, 1),
        }
      : {}),
  };

  const dual = dualOf(obj(source.dualBrush), size, pose, loadTip, warnings);
  const angleMode = angleModeOf(angleDynamic);

  return {
    id: `csp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    name,
    badge: 'ABR',
    desc: 'Photoshop Brush',
    tipDataUrl: shape.tip?.dataUrl,
    tipWidth: shape.tip?.width,
    tipHeight: shape.tip?.height,
    isColorTip: false,
    isDualToneTip: false,
    secondaryTipDataUrl: dual?.tipDataUrl,
    size,
    minSizeFactor: sizeSensor?.usePressure ? (sizeSensor.pressureMin ?? 0) : 1,
    opacity: Math.max(0.01, percent(tool?.Opct, 100)),
    flow: Math.max(0.01, percent(tool?.flow, 100)),
    // Like in Clip Studio, the opacity caps the stroke and the dabs carry the flow.
    cspRules: true,
    photoshopRules: true,
    tipNoise: source.Nose === true ? true : undefined,
    adjustDensityByGap: false,
    blendTipsMode: 'normal',
    brushCombineMode: COMBINE_MODES[str(tool?.['Md  '])],
    spacing,
    hardness: shape.hardness,
    thickness: shape.roundness,
    thicknessVertical: false,
    thicknessSensor: sensorOf(roundDynamic, minRound, stepPx, pose),
    angle: shape.angle,
    angleDynamics: angleMode,
    angleSensor: angleMode === 'none' ? angleSensor : undefined,
    flipH: flipOf(useShape && source.flipX),
    flipV: flipOf(useShape && source.flipY),
    antiAlias: 2,
    usePressure: Boolean(sizeSensor?.usePressure),
    // This flag widens the dabs with the tilt; turning the tip with the pen works without it.
    useTilt: false,
    sizeSensor,
    opacitySensor: sensorOf(
      opacityDynamic,
      percent(opacityDynamic?.['Mnm '], 0),
      stepPx,
      pose,
      true
    ),
    densitySensor: sensorOf(flowDynamic, minFlow, stepPx, pose),
    smoothing: true,
    stabilization:
      tool?.smoothing === true ? clamp(Math.round(num(tool.smoothingValue, 0) / 2), 0, 50) : 0,
    sharpCorners: true,
    colorMixing: false,
    perceptualMixing: false,
    wetEdge: source.Wtdg === true ? 1 : 0,
    ...textureOf(source, stepPx, pose, loadPaper, warnings),
    dualBrush: Boolean(dual),
    dualBrushConfig: dual,
    dualBrushCompositeMode: dual?.compositeMode,
    dynamics,
    ...toolOf(tool),
    importWarnings: warnings.length > 0 ? [...new Set(warnings)] : undefined,
    importedAt: Date.now(),
    importSource: `abr:${name}`,
  };
}

/** Decodes every tip and pattern once, however many brushes share it. */
function loadersFor(file: AbrFile): { loadTip: LoadTip; loadPaper: LoadPaper } {
  const tips = new Map<string, Tip>();
  const papers = new Map<string, Paper>();
  return {
    loadTip: (id, flipX, flipY) => {
      const image = file.tips.get(id);
      if (!image) return undefined;
      const key = `${Number(flipX)}${Number(flipY)}${id}`;
      let tip = tips.get(key);
      if (!tip) tips.set(key, (tip = tipFromImage(mirror(image, flipX, flipY))));
      return tip;
    },
    loadPaper: (id, name) => {
      const pattern =
        file.patterns.get(id) ??
        (name ? [...file.patterns.values()].find((p) => nameOf(p.name) === name) : undefined);
      if (!pattern) return undefined;
      let paper = papers.get(pattern.id);
      if (!paper) {
        const image = shrink(pattern.image, MAX_PATTERN_SIDE);
        paper = {
          dataUrl: bytesToDataUrl(encodeGrayPng(image, 'gray'), 'image/png'),
          scale: pattern.image.width / image.width,
        };
        papers.set(pattern.id, paper);
      }
      return paper;
    },
  };
}

/** Reads every brush of an `.abr` or `.tpl` file, grouped the way Photoshop grouped them. */
export async function parseAbrFile(
  fileBuffer: ArrayBuffer | Uint8Array,
  fileName = `Brushes${ABR_EXTENSION}`
): Promise<AbrBrushGroup[]> {
  const bytes = fileBuffer instanceof Uint8Array ? fileBuffer : new Uint8Array(fileBuffer);
  let file: AbrFile | null = null;
  try {
    file = readAbrFile(bytes);
  } catch (error) {
    console.warn('[abr]', error);
  }
  const isToolFile = /\.tpl$/i.test(fileName);
  if (!file) {
    throw new Error(
      isToolFile ? t('This .tpl file does not hold Photoshop tool presets.') : t('This is not a Photoshop brush file.')
    );
  }

  const { loadTip, loadPaper } = loadersFor(file);
  const fallbackName = fileName.replace(/\.(abr|tpl)$/i, '').trim() || 'Photoshop';
  const groups = new Map<string, AbrBrushGroup>();
  const groupOf = (name: string): AbrBrushGroup => {
    let group = groups.get(name);
    if (!group) groups.set(name, (group = { groupName: name, brushes: [], skippedCount: 0 }));
    return group;
  };
  let busySince = Date.now();
  for (const [i, source] of file.brushes.entries()) {
    const group = groupOf(nameOf(file.groups[i]) || fallbackName);
    const brush = obj(source.Brsh);
    if (brush) group.brushes.push(parseBrush(source, brush, loadTip, loadPaper));
    else group.skippedCount++;
    if (Date.now() - busySince > BUSY_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      busySince = Date.now();
    }
  }
  if (file.skippedCount > 0) groupOf(fallbackName).skippedCount += file.skippedCount;
  const otherTools = [...new Set((file.otherTools ?? []).map(nameOf).filter(Boolean))];
  if (file.otherTools?.length) {
    const group = groupOf(fallbackName);
    group.skippedCount += file.otherTools.length;
    const names = otherTools.slice(0, 3).join(', ') + (otherTools.length > 3 ? '…' : '');
    group.notes = [t('Only brushes can be imported from tool presets, these are other tools: {names}.', { names })];
  }
  return [...groups.values()];
}
