import { interpolate, t } from '../i18n';
import { CspBrush, DEFAULT_BRUSH_DYNAMICS } from '../types/editor';
import type { ProcreateBrushSpec, ProcreateGrain, ProcreateResponse, ProcreateShape } from '../types/procreateBrush';
import { PROCREATE_IMPORT_WARNINGS } from './cspImportWarnings';
import { decodePngRgba, encodePngRgba, isPng } from './kritaFile';
import { PlistValue, ProcreateBrushFiles, readProcreateArchive } from './procreateFile';
import { bytesToDataUrl } from './sutParser';

/**
 * Procreate brushes (`.brush`) and sets (`.brushset`). The scales of the settings were measured on
 * the stroke previews Procreate leaves inside its files, see `docs/brushes-procreate.md`.
 */
export const isProcreateFileName = (name: string): boolean => /\.(brush|brushset)$/i.test(name);

export interface ProcreateBrushGroup {
  groupName: string;
  brushes: CspBrush[];
  skippedCount: number;
  notes: string[];
}

/** How long the parser may keep the window busy before it lets it draw again. */
const BUSY_MS = 40;
/** Procreate counts spacing and grain in a square whose diagonal is the brush size. */
const UNIT = Math.SQRT2;
/** Canvas pixels of a brush at 100% size. Weak evidence: one brush named "7px" stores 0.0285. */
export const PROCREATE_FULL_SIZE = 256;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

class Settings {
  constructor(readonly raw: { [key: string]: PlistValue }) {}
  num = (key: string, fallback = 0): number => {
    const v = this.raw[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? Number(v) : fallback;
  };
  within = (key: string, lo: number, hi: number, fallback = 0): number => clamp(this.num(key, fallback), lo, hi);
  flag = (key: string, fallback = false): boolean => {
    const v = this.raw[key];
    return typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : fallback;
  };
  str = (key: string): string => {
    const v = this.raw[key];
    return typeof v === 'string' ? v : '';
  };
  /** Points of a pressure graph from left to right, empty when it is a straight line. */
  curve = (key: string): Array<[number, number]> => {
    const v = this.raw[key];
    const list = v && typeof v === 'object' && !Array.isArray(v) && 'points' in v ? v.points : null;
    if (!Array.isArray(list)) return [];
    const points = list
      .slice(0, 16)
      .map((p) => (typeof p === 'string' ? (p.match(/-?\d+(\.\d+)?(e-?\d+)?/gi) ?? []).map(Number) : []))
      .filter((p) => p.length === 2 && p.every(Number.isFinite))
      .map((p): [number, number] => [clamp(p[0], 0, 1), clamp(p[1], 0, 1)])
      .sort((a, b) => a[0] - b[0]);
    const straight = points.length === 2 && points.every(([x, y]) => Math.abs(x - y) < 1e-6);
    return straight || points.length < 2 ? [] : points;
  };
}

const MODES: Record<number, string> = {
  0: 'normal',
  1: 'multiply',
  2: 'screen',
  3: 'add',
  4: 'lighten',
  5: 'exclusion',
  6: 'difference',
  7: 'subtract',
  8: 'linearBurn',
  9: 'colorDodge',
  10: 'colorBurn',
  11: 'overlay',
  12: 'hardLight',
  13: 'color',
  14: 'luminosity',
  15: 'hue',
  16: 'saturation',
  17: 'softLight',
  18: 'behind',
  19: 'darken',
  20: 'hardMix',
  21: 'vividLight',
  22: 'linearLight',
  23: 'pinLight',
  24: 'lighterColor',
  25: 'darkerColor',
  26: 'divide',
  27: 'height',
  28: 'linearHeight',
  34: 'darken',
};

/** Newer modes have a number of their own next to the old one. */
function modeOf(s: Settings, key: string, extended: string, fallback: string): string {
  const old = s.num(key, -1);
  const more = s.num(extended, -1);
  return MODES[old > 0 ? old : more > 0 ? more : old] ?? fallback;
}

/** The plain round tips of Procreate's library, drawn by the engine. */
const ROUND_TIPS: Array<[RegExp, number]> = [
  [/^Brush-Preset-Hard\./i, 0],
  [/^Brush-Preset-Medium-Hard\./i, 0.3],
  [/^Brush-Preset-Medium\./i, 0.6],
  [/^Brush-Preset-Soft\./i, 1],
];

const MAX_SIDE = 2048;

/** How much smaller `pictureUrl` makes a picture of this width. */
function pictureShrink(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let [side, times] = [Math.max(view.getUint32(16), view.getUint32(20)), 1];
  while (side > MAX_SIDE) [side, times] = [side >> 1, times * 2];
  return times;
}

function pictureUrl(bytes: Uint8Array): string | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return bytesToDataUrl(bytes, 'image/jpeg');
  if (!isPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const plain = bytes[24] === 8 && Math.max(view.getUint32(16), view.getUint32(20)) <= MAX_SIDE;
  if (plain) return bytesToDataUrl(bytes);
  // Odd depths go through our own decoder, huge pictures get halved.
  let { width, height, data } = decodePngRgba(bytes);
  while (Math.max(width, height) > MAX_SIDE) {
    const [w, h] = [width >> 1, height >> 1];
    const half = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let k = 0; k < 4; k++) {
          const i = (y * 2 * width + x * 2) * 4 + k;
          half[(y * w + x) * 4 + k] = (data[i] + data[i + 4] + data[i + width * 4] + data[i + width * 4 + 4] + 2) >> 2;
        }
      }
    }
    [width, height, data] = [w, h, half];
  }
  return bytesToDataUrl(encodePngRgba({ width, height, data }));
}

function readShape(s: Settings, file: Uint8Array | undefined, warnings: string[]): ProcreateShape {
  let image = file ? pictureUrl(file) : '';
  let softness = 0;
  if (!image) {
    image = '';
    const name = s.str('bundledShapePath');
    const round = ROUND_TIPS.find(([re]) => re.test(name));
    if (round) softness = round[1];
    else if (name || file) warnings.push(interpolate(PROCREATE_IMPORT_WARNINGS.missingTip, { name: pictureName(name) }));
  }
  const pair = (key: string): [number, number] => [s.within(`${key}Minimum`, 0, 1, 1), s.within(key, 0, 1, 1)];
  return {
    image,
    inverted: s.flag('shapeInverted'),
    softness,
    nearest: !s.flag('shapeFilter', true),
    rotation: s.within('shapeRotation', -1, 1),
    scatter: s.within('shapeScatter', 0, 2),
    count: Math.round(clamp(s.num('shapeCount') * 16, 1, 16)),
    countJitter: s.within('shapeCountJitter', 0, 1),
    randomised: s.flag('shapeRandomise'),
    flipX: s.flag('shapeFlipXJitter'),
    flipY: s.flag('shapeFlipYJitter'),
    azimuth: s.flag('shapeAzimuth'),
    roll: s.flag('shapeRoll'),
    roundnessJitter: s.within('jitterShapeRoundness', 0, 1),
    roundnessJitterX: s.within('jitterShapeRoundnessX', 0, 1),
    pressureRoundness: pair('dynamicsPressureShapeRoundness'),
    tiltRoundness: pair('dynamicsTiltShapeRoundness'),
  };
}

const pictureName = (path: string): string =>
  path
    .replace(/\.[^.]*$/, '')
    .replace(/^Brush-(Preset|Artery|Pocket)-/i, '')
    .replace(/[-_]+/g, ' ')
    .trim() || '?';

function readGrain(s: Settings, file: Uint8Array | undefined, warnings: string[]): ProcreateGrain | undefined {
  const image = file ? pictureUrl(file) : null;
  if (!image) {
    const name = s.str('bundledGrainPath');
    if ((name || file) && !/Blank/i.test(name)) {
      warnings.push(interpolate(PROCREATE_IMPORT_WARNINGS.missingGrain, { name: pictureName(name) }));
    }
    return undefined;
  }
  return {
    image,
    inverted: s.flag('textureInverted'),
    nearest: !s.flag('textureFilter', true),
    texturized: s.num('textureApplication') === 1,
    movement: s.within('textureMovement', 0, 1, 1),
    // Halved pictures cover as much canvas as before.
    scale: s.within('textureScale', 0.002, 16, 1) * (file && isPng(file) ? pictureShrink(file) : 1),
    zoom: s.within('textureZoom', 0, 1, 1),
    rotation: s.within('textureRotation', -1, 1),
    depth: s.within('grainDepth', 0, 1, 1),
    depthMinimum: s.within('grainDepthMinimum', 0, 1),
    depthJitter: s.within('grainDepthJitter', 0, 1),
    offsetJitter: s.flag('textureOffsetJitter', true),
    mode: modeOf(s, 'grainBlendMode', 'grainBlendModeExtended', 'multiply'),
    brightness: s.within('textureBrightness', -1, 1),
    contrast: s.within('textureContrast', -1, 1),
  };
}

function renderingOf(s: Settings): string {
  const modulated = s.flag('renderingModulatedTransfer');
  if (s.flag('renderingRecursiveMixing')) return modulated ? 'uniformBlending' : 'intenseBlending';
  if (s.flag('renderingMaxTransfer')) return modulated ? 'uniformGlaze' : 'lightGlaze';
  return modulated ? 'heavyGlaze' : 'intenseGlaze';
}

function readSpec(files: ProcreateBrushFiles, warnings: string[], inner = false): ProcreateBrushSpec {
  const s = new Settings(files.settings);
  const response = (key: string, curve: string, lo: number): ProcreateResponse => ({
    amount: s.within(key, lo, 1),
    curve: s.curve(curve),
  });
  const signed = (...keys: string[]) => keys.map((k) => s.within(k, -1, 1));
  const sharp = s.num('taperVersion', 1) !== 0;
  if (!inner && s.num('metallicAmount') > 0) warnings.push(PROCREATE_IMPORT_WARNINGS.material);
  if (!inner && s.num('dynamicsMix') > 0) warnings.push(PROCREATE_IMPORT_WARNINGS.wet);
  if (!inner && s.flag('blendGammaCorrect')) warnings.push(PROCREATE_IMPORT_WARNINGS.luminance);
  const spec: ProcreateBrushSpec = {
    shape: readShape(s, files.shape, warnings),
    grain: readGrain(s, files.grain, warnings),
    taper: {
      start: s.within('pencilTaperStartLength', 0, 1),
      end: s.within('pencilTaperEndLength', 0, 1),
      size: s.within('pencilTaperSize', 0, 1),
      opacity: s.within('pencilTaperOpacity', 0, 1),
      tip: sharp ? s.within('pencilTaperShape', 0, 1) : 0,
    },
    wet: {
      dilution: s.within('dynamicsMix', 0, 1),
      charge: s.within('dynamicsLoad', 0, 1, 0.5),
      attack: s.within('dynamicsPressureMix', 0, 1),
      pull: s.within('dynamicsWetAccumulation', 0, 1, 0.75),
      grade: s.within('dynamicsMixSoftening', -1, 1),
      blur: s.within('dynamicsBlur', 0, 1),
      blurJitter: s.within('dynamicsBlurJitter', 0, 1),
      wetnessJitter: s.within('dynamicsWetnessJitter', 0, 1),
    },
    color: {
      stamp: signed(
        'dynamicsJitterHue',
        'dynamicsJitterSaturation',
        'dynamicsJitterLightness',
        'dynamicsJitterDarkness',
        'jitterSecondary'
      ),
      stroke: signed(
        'dynamicsJitterStrokeHue',
        'dynamicsJitterStrokeSaturation',
        'dynamicsJitterStrokeLightness',
        'dynamicsJitterStrokeDarkness',
        'jitterStrokeSecondary'
      ),
      pressure: signed(
        'dynamicsPressureHue',
        'dynamicsPressureSaturation',
        'dynamicsPressureBrightness',
        'dynamicsPressureSecondaryColor'
      ),
      tilt: signed('dynamicsTiltHue', 'dynamicsTiltSaturation', 'dynamicsTiltBrightness', 'dynamicsTiltSecondaryColor'),
      roll: signed('dynamicsRollHue', 'dynamicsRollSaturation', 'dynamicsRollBrightness', 'dynamicsRollSecondaryColor'),
    },
    spacingJitter: s.within('plotSpacingJitter', 0, 10),
    jitterLateral: s.within('plotJitter', 0, 14),
    jitterLinear: s.within('plotJitterLongitudinal', 0, 14),
    fallOff: s.within('dynamicsFalloff', 0, 1),
    rendering: renderingOf(s),
    wetEdges: s.within('wetEdgesAmount', 0, 1),
    burntEdges: s.within('burntEdgesAmount', 0, 1),
    burntMode: modeOf(s, 'burntEdgesBlendMode', 'burntEdgesBlendModeExtended', 'multiply'),
    blendMode: modeOf(s, 'blendMode', 'extendedBlend2', 'normal'),
    alphaThreshold: s.flag('alphaThreshold') ? s.within('alphaThresholdAmount', 0, 1) : -1,
    speedSize: s.within('dynamicsSpeedSize', -1, 1),
    speedOpacity: s.within('dynamicsSpeedOpacity', -1, 1),
    speedSpacing: s.within('plotSpacingSpeed', 0, 10),
    jitterSize: s.within('dynamicsJitterSize', 0, 1),
    jitterOpacity: s.within('dynamicsJitterOpacity', 0, 1),
    pressureCurve: s.curve('dynamicsPressureOverall'),
    pressureSize: response('dynamicsPressureSize', 'dynamicsPressureSizeCurve', -1),
    pressureOpacity: response('dynamicsPressureOpacityTransfer', 'dynamicsPressureTransferModulationCurve', 0),
    pressureFlow: response('dynamicsPressureOpacity', 'dynamicsPressureOpacityCurve', -1),
    pressureBleed: response('dynamicsPressureBleed', 'dynamicsPressureBleedCurve', 0),
    tiltAngle: s.within('dynamicsTiltAngle', 0, 1),
    tiltOpacity: s.within('dynamicsTiltOpacity', 0, 1),
    tiltGradation: s.within('dynamicsTiltGradation', 0, 1),
    tiltBleed: s.within('dynamicsTiltBleed', 0, 1),
    tiltSize: s.within('dynamicsTiltSize', 0, 1),
  };
  if (files.dual && !inner) {
    const second = new Settings(files.dual.settings);
    spec.dual = {
      mode: modeOf(s, 'dualBlendMode', 'dualBlendModeExtended', 'normal'),
      size: clamp(sizeOf(second) / Math.max(sizeOf(s), 0.001), 0.01, 100),
      spacing: spacingOf(second),
      flow: second.within('dynamicsGlazedFlow', 0, 1, 1),
      opacity: clamp(second.num('paintOpacity', 1), 0, 1),
      angle: second.num('shapeAngle'),
      roundness: second.within('shapeRoundness', 0.05, 1, 1),
      brush: readSpec(files.dual, warnings, true),
    };
  }
  return spec;
}

/** Where the size slider was left, in shares of the full size. */
function sizeOf(s: Settings): number {
  const least = Math.max(0, s.num('minSize'));
  const most = Math.max(least, s.num('maxSize', 1));
  return least + (most - least) * s.within('paintSize', 0, 1, 0.5);
}

const spacingOf = (s: Settings): number => clamp(s.num('plotSpacing') * UNIT, 0.001, 10);

function brushOf(files: ProcreateBrushFiles): CspBrush {
  const s = new Settings(files.settings);
  const warnings: string[] = [];
  const spec = readSpec(files, warnings);
  const name = s.str('name').trim() || 'Procreate';
  const smooth = Math.max(
    s.num('plotSmoothing'),
    s.num('plotMovingAverageStabilization'),
    s.num('plotFFTSmoothingAmount')
  );
  return {
    id: `csp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    name,
    badge: 'PROCREATE',
    desc: 'Procreate Brush',
    tipDataUrl: spec.shape.image || undefined,
    isColorTip: false,
    isDualToneTip: false,
    size: clamp(sizeOf(s) * PROCREATE_FULL_SIZE, 1, 5000),
    minSizeFactor: 0,
    opacity: clamp(s.num('paintOpacity', 1), 0.01, 1),
    flow: clamp(s.num('dynamicsGlazedFlow', s.num('dynamicsGlazeFlow', 1)), 0.01, 1),
    spacing: spacingOf(s),
    hardness: 1 - spec.shape.softness,
    thickness: s.within('shapeRoundness', 0.05, 1, 1),
    angle: ((((s.num('shapeAngle') * 180) / Math.PI) % 360) + 360) % 360,
    antiAlias: 2,
    usePressure: [spec.pressureSize, spec.pressureOpacity, spec.pressureFlow, spec.pressureBleed].some(
      (r) => r.amount !== 0
    ),
    useTilt: false,
    smoothing: true,
    stabilization: Math.round(clamp(smooth, 0, 1) * 30),
    sharpCorners: true,
    colorMixing: false,
    perceptualMixing: false,
    dynamics: { ...DEFAULT_BRUSH_DYNAMICS },
    procreate: spec,
    importWarnings: warnings.length > 0 ? [...new Set(warnings)] : undefined,
    importedAt: Date.now(),
    importSource: `procreate:${name}`,
  };
}

/** Characters of brush pictures to collect before they are handed to `store`. */
const STORE_CHARS = 16 * 1024 * 1024;

const pictureChars = ({ shape, grain, dual }: ProcreateBrushSpec): number =>
  shape.image.length + (grain?.image.length ?? 0) + (dual ? pictureChars(dual.brush) : 0);

/**
 * Reads a Procreate brush or a whole set. `store` gets the brushes in small batches while the file
 * is read, and what it returns is kept in their place.
 */
export async function parseProcreateFile(
  fileBuffer: ArrayBuffer | Uint8Array,
  fileName: string,
  store: (brushes: CspBrush[]) => Promise<CspBrush[]> = async (brushes) => brushes
): Promise<ProcreateBrushGroup[]> {
  const bytes = fileBuffer instanceof Uint8Array ? fileBuffer : new Uint8Array(fileBuffer);
  let archive;
  try {
    archive = readProcreateArchive(bytes);
  } catch (error) {
    console.warn('[procreate]', error);
    throw new Error(t('This Procreate brush file is damaged.'));
  }
  const single = /\.brush$/i.test(fileName);
  const base = (fileName.split(/[\\/]/).pop() ?? '').replace(/\.(brush|brushset)$/i, '').replace(/_/g, ' ').trim();
  const group: ProcreateBrushGroup = {
    groupName: single ? 'Procreate' : archive.name || base || 'Procreate',
    brushes: [],
    skippedCount: archive.damaged,
    notes: [],
  };
  let batch: CspBrush[] = [];
  let batchChars = 0;
  const flush = async () => {
    if (batch.length > 0) group.brushes.push(...(await store(batch)));
    batch = [];
    batchChars = 0;
  };
  let busySince = Date.now();
  for (const files of archive.brushes) {
    try {
      const brush = brushOf(files);
      batch.push(brush);
      batchChars += pictureChars(brush.procreate!);
    } catch (error) {
      console.warn('[procreate]', error);
      group.skippedCount++;
      const name = typeof files.settings.name === 'string' ? files.settings.name : '?';
      group.notes.push(interpolate(t(PROCREATE_IMPORT_WARNINGS.damaged), { name }));
    }
    if (batchChars > STORE_CHARS) await flush();
    if (Date.now() - busySince > BUSY_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      busySince = Date.now();
    }
  }
  await flush();
  if (group.brushes.length === 0 && group.skippedCount > 0) throw new Error(t('This Procreate brush file is damaged.'));
  return [group];
}
