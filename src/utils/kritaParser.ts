import { interpolate, t } from '../i18n';
import { CspBrush, DEFAULT_BRUSH_DYNAMICS } from '../types/editor';
import type { KritaBrushSpec, KritaOption, KritaSensor, KritaTexture, KritaTip } from '../types/kritaBrush';
import { KRITA_IMPORT_WARNINGS } from './cspImportWarnings';
import {
  decodeBase64,
  decodePngRgba,
  encodePngRgba,
  isGray,
  isPng,
  KritaPreset,
  KritaResource,
  parseXml,
  readBundle,
  readGbr,
  readGih,
  readKpp,
  readPat,
  readPngTexts,
  RgbaImage,
  TipFile,
  XmlElement,
} from './kritaFile';
import { bytesToDataUrl } from './sutParser';

/**
 * Krita brushes: presets (`.kpp`), bundles (`.bundle`) and GIMP tips (`.gbr`, `.gih`). Defaults and
 * old-version fixes follow Krita's own loaders; the engine then paints by Krita's math.
 */
export const KRITA_EXTENSIONS = ['.kpp', '.bundle', '.gbr', '.gih'];
export const isKritaFileName = (name: string): boolean => /\.(kpp|bundle|gbr|gih)$/i.test(name);

/** How long the parser may keep the window busy before it lets it draw again. */
const BUSY_MS = 40;
/** Krita draws vector tips this wide. */
const SVG_SIDE = 1000;
const LINE = '0,0;1,1;';

export interface KritaBrushGroup {
  groupName: string;
  brushes: CspBrush[];
  skippedCount: number;
  /** What the left out brushes were, ready to show. */
  notes: string[];
}

const ALPHA_MASK = 0;
const IMAGE_STAMP = 1;
const LIGHTNESS_MAP = 2;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Typed access to Krita's text settings. */
class Settings {
  constructor(
    private readonly map: Map<string, string>,
    private readonly prefix = ''
  ) {}
  under = (prefix: string): Settings => new Settings(this.map, this.prefix + prefix);
  has = (key: string): boolean => this.map.has(this.prefix + key);
  str = (key: string, fallback = ''): string => this.map.get(this.prefix + key) ?? fallback;
  num = (key: string, fallback = 0): number => {
    const text = this.map.get(this.prefix + key);
    if (text === undefined) return fallback;
    const v = parseFloat(text.replace(',', '.'));
    return Number.isFinite(v) ? v : 0;
  };
  int = (key: string, fallback = 0): number => Math.trunc(this.num(key, fallback));
  bool = (key: string, fallback = false): boolean => {
    const text = this.map.get(this.prefix + key);
    return text === undefined ? fallback : !['', '0', 'false'].includes(text.toLowerCase());
  };
}

const attribute = (el: XmlElement | undefined, key: string, fallback: number): number => {
  const text = el?.attributes.get(key);
  if (text === undefined) return fallback;
  const v = parseFloat(text.replace(',', '.'));
  return Number.isFinite(v) ? v : 0;
};

// ---------------------------------------------------------------------------
// Options with sensors
// ---------------------------------------------------------------------------

const SENSOR_LENGTH: Record<string, [string, number]> = {
  fade: ['length', 1000],
  distance: ['length', 30],
  time: ['duration', 30],
};

function readSensor(el: XmlElement): KritaSensor {
  const id = el.attributes.get('id') ?? 'pressure';
  const sensor: KritaSensor = { id, curve: el.children.find((c) => c.tag === 'curve')?.text.trim() || LINE };
  const length = SENSOR_LENGTH[id];
  if (length) {
    sensor.length = Math.trunc(attribute(el, length[0], length[1]));
    sensor.periodic = attribute(el, 'periodic', 0) !== 0;
  }
  if (id === 'drawingangle') {
    sensor.angleOffset = attribute(el, 'angleOffset', 0);
    sensor.lockedAngle = attribute(el, 'lockedAngleMode', 0) !== 0;
    sensor.fanCorners = attribute(el, 'fanCornersEnabled', 0) !== 0;
    sensor.fanCornersStep = attribute(el, 'fanCornersStep', 30);
  }
  return sensor;
}

function readOption(s: Settings, id: string, checkable = true, min = 0, max = 1): KritaOption {
  const source = s.str(`${id}Sensor`);
  const root = source ? parseXml(source) : null;
  let sensors: KritaSensor[] = [];
  let common = LINE;
  if (root && source.includes('sensorslist')) {
    sensors = root.children.filter((c) => c.tag === 'ChildSensor').map(readSensor);
    common = sensors[sensors.length - 1]?.curve ?? LINE;
  } else if (root) {
    sensors = [readSensor(root)];
    common = sensors[0].curve;
  }
  // Presets of Krita 2 keep the curve apart from the sensor.
  if (!source.includes('curve')) {
    const custom = s.bool(`Custom${id}`);
    common = custom ? s.str(`Curve${id}`, LINE) || LINE : LINE;
    for (const sensor of sensors) sensor.curve = common;
    // Krita leaves its default pressure sensor on next to the one of such a preset.
    if (custom && sensors.length > 0 && !sensors.some((sensor) => sensor.id === 'pressure')) {
      sensors.unshift({ id: 'pressure', curve: common });
    }
  }
  if (sensors.length === 0) sensors = [{ id: 'pressure', curve: common }];
  return {
    checked: !checkable || s.bool(`Pressure${id}`),
    useCurve: s.bool(`${id}UseCurve`, true),
    curveMode: s.int(`${id}curveMode`),
    value: s.num(`${id}Value`, max),
    min,
    max,
    commonCurve: s.bool(`${id}UseSameCurve`, true) ? s.str(`${id}commonCurve`, common) || LINE : undefined,
    sensors,
  };
}

function readOptions(s: Settings, smudge: boolean, masking: boolean): Record<string, KritaOption> {
  const options: Record<string, KritaOption> = {
    Opacity: readOption(s, 'Opacity', masking),
    Flow: readOption(s, 'Flow', masking),
    Scatter: readOption(s, 'Scatter', true, 0, 5),
    Softness: readOption(s, 'Softness', true, 0.1, 1),
  };
  const plain = ['Size', 'Ratio', 'Rotation', 'Spacing', 'Mirror', 'Sharpness', 'Darken', 'Mix', 'h', 's', 'v'];
  for (const id of [...plain, 'Rate', 'Texture/Strength/', 'LightnessStrength']) options[id] = readOption(s, id);
  if (s.has('Scattering/Amount') && !s.has('ScatterValue')) options.Scatter.value = s.num('Scattering/Amount');
  if (s.has('Sharpness/factor') && !s.has('SharpnessValue')) options.Sharpness.value = s.num('Sharpness/factor');
  if (smudge) {
    for (const id of ['SmudgeRate', 'ColorRate', 'Gradient', 'PaintThickness']) options[id] = readOption(s, id);
    const radius = readOption(s, 'SmudgeRadius', true, 0, 3);
    if (s.int('SmudgeRadiusVersion', 1) < 2) radius.value /= 100;
    radius.max = s.bool('SmudgeRateUseNewEngine') ? 1 : 3;
    radius.value = Math.min(radius.value, radius.max);
    options.SmudgeRadius = radius;
  }
  return options;
}

// ---------------------------------------------------------------------------
// Tips and patterns
// ---------------------------------------------------------------------------

interface LoadedTip extends Omit<TipFile, 'images'> {
  images: string[];
  /** Longest side of the first image. */
  side: number;
}

const toDataUrl = (image: RgbaImage): string => bytesToDataUrl(encodePngRgba(image), 'image/png');

/** Draws a picture the browser knows (`svg`, `jpg`, `webp`, …). */
async function drawPicture(bytes: Uint8Array, mime: string, width?: number): Promise<RgbaImage> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('unknown picture'));
    image.src = bytesToDataUrl(bytes, mime);
  });
  const natural = { w: image.naturalWidth || 1000, h: image.naturalHeight || 1000 };
  const canvas = document.createElement('canvas');
  canvas.width = width ?? natural.w;
  canvas.height = width ? Math.max(1, Math.trunc((natural.h * width) / natural.w)) : natural.h;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('unknown picture');
  if (width) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: new Uint8Array(data.buffer) };
}

const MIME: Record<string, string> = {
  svg: 'image/svg+xml',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
};
const extensionOf = (name: string): string => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
const baseName = (name: string): string => name.replace(/^.*[\\/]/, '');

async function readTipFile({ bytes, fileName }: KritaResource): Promise<TipFile> {
  const extension = extensionOf(fileName);
  const name = baseName(fileName).replace(/\.[^.]*$/, '');
  if (extension === 'gih') return readGih(bytes);
  if (isPng(bytes)) {
    const image = decodePngRgba(bytes);
    const spacing = parseFloat(readPngTexts(bytes).get('brush_spacing') ?? '');
    return {
      name,
      spacing: Number.isFinite(spacing) ? spacing : undefined,
      images: [image],
      colored: !isGray(image.data),
      pipe: [],
    };
  }
  if (extension === 'svg') {
    const image = await drawPicture(bytes, MIME.svg, SVG_SIDE);
    for (let i = 0; i < image.data.length; i += 4) {
      const gray = (image.data[i] * 11 + image.data[i + 1] * 16 + image.data[i + 2] * 5) >> 5;
      image.data.fill(gray, i, i + 3);
    }
    return { name, images: [image], colored: false, pipe: [] };
  }
  return readGbr(bytes);
}

async function readPatternFile({ bytes, fileName }: KritaResource): Promise<RgbaImage> {
  if (isPng(bytes)) return decodePngRgba(bytes);
  const mime = MIME[extensionOf(fileName)];
  return mime ? drawPicture(bytes, mime) : readPat(bytes);
}

/** Finds and decodes every tip and pattern once, however many brushes share it. */
class Library {
  private readonly tips = new Map<KritaResource, Promise<LoadedTip | undefined>>();
  private readonly patterns = new Map<KritaResource, Promise<string | undefined>>();
  constructor(private readonly resources: KritaResource[]) {}

  /** By checksum first, then by name, like Krita. */
  find(kind: 'brushes' | 'patterns', own: KritaResource[], md5: string, fileName: string): KritaResource | undefined {
    const all = [...own, ...this.resources].filter((r) => r.type === kind);
    const name = baseName(fileName).toLowerCase();
    return (
      (md5 ? all.find((r) => r.md5?.toLowerCase() === md5.toLowerCase()) : undefined) ??
      (name ? all.find((r) => baseName(r.fileName).toLowerCase() === name) : undefined)
    );
  }

  tip(resource: KritaResource): Promise<LoadedTip | undefined> {
    let tip = this.tips.get(resource);
    if (!tip) {
      tip = readTipFile(resource).then(
        (file) => ({
          ...file,
          images: file.images.map(toDataUrl),
          side: Math.max(file.images[0].width, file.images[0].height),
        }),
        (error) => {
          console.warn('[krita]', resource.fileName, error);
          return undefined;
        }
      );
      this.tips.set(resource, tip);
    }
    return tip;
  }

  pattern(resource: KritaResource): Promise<string | undefined> {
    let pattern = this.patterns.get(resource);
    if (!pattern) {
      pattern = readPatternFile(resource).then(toDataUrl, (error) => {
        console.warn('[krita]', resource.fileName, error);
        return undefined;
      });
      this.patterns.set(resource, pattern);
    }
    return pattern;
  }
}

function autoTip(size: number): KritaTip {
  return {
    auto: true,
    rect: false,
    generator: 'default',
    ratio: 1,
    hfade: 1,
    vfade: 1,
    spikes: 2,
    antialias: true,
    softnessCurve: '',
    randomness: 0,
    density: 1,
    images: [],
    application: ALPHA_MASK,
    autoMidPoint: false,
    midPoint: 127,
    brightness: 0,
    contrast: 0,
    pipe: [],
    spacing: 0.1,
    autoSpacing: true,
    autoSpacingCoeff: 0.8,
    angle: 0,
    size,
  };
}

function imageTip(file: LoadedTip): KritaTip {
  return {
    ...autoTip(file.side),
    auto: false,
    images: file.images,
    pipe: file.images.length > 1 ? file.pipe : [],
    application: file.colored ? IMAGE_STAMP : ALPHA_MASK,
    spacing: file.spacing ?? 0.25,
    autoSpacing: false,
    autoSpacingCoeff: 1,
  };
}

function applicationOf(el: XmlElement, colored: boolean): number {
  const legacy = (asMask: boolean) => (colored && !asMask ? IMAGE_STAMP : ALPHA_MASK);
  const asMask = attribute(el, 'ColorAsMask', 1) !== 0;
  if (el.attributes.has('preserveLightness')) {
    return attribute(el, 'preserveLightness', 0) !== 0 ? LIGHTNESS_MAP : legacy(asMask);
  }
  if (el.attributes.has('brushApplication')) return clamp(attribute(el, 'brushApplication', 0), 0, 3);
  return legacy(el.attributes.has('ColorAsMask') && asMask);
}

async function readTip(s: Settings, preset: KritaPreset, library: Library, warnings: string[]): Promise<KritaTip> {
  const el = parseXml(s.str('brush_definition'));
  const type = el?.attributes.get('type') ?? '';
  const common = {
    angle: attribute(el ?? undefined, 'angle', 0),
    autoSpacing: attribute(el ?? undefined, 'useAutoSpacing', 0) !== 0,
    autoSpacingCoeff: attribute(el ?? undefined, 'autoSpacingCoeff', 1),
  };
  if (el && type === 'auto_brush') {
    const mask = el.children.find((c) => c.tag === 'MaskGenerator');
    const id = mask?.attributes.get('id') ?? 'default';
    return {
      ...autoTip(attribute(mask, mask?.attributes.has('radius') ? 'radius' : 'diameter', 1)),
      ...common,
      rect: (mask?.attributes.get('type') ?? 'circle') !== 'circle',
      generator: id === 'default' || id === 'soft' ? id : 'gauss',
      ratio: attribute(mask, 'ratio', 1),
      hfade: attribute(mask, 'hfade', 0),
      vfade: attribute(mask, 'vfade', 0),
      spikes: Math.trunc(attribute(mask, 'spikes', 2)),
      antialias: attribute(mask, 'antialiasEdges', 0) !== 0,
      softnessCurve: mask?.attributes.get('softness_curve') ?? '',
      randomness: attribute(el, 'randomness', 0),
      density: attribute(el, 'density', 1),
      spacing: attribute(el, 'spacing', 1),
    };
  }
  if (el && type.startsWith('kis_text')) {
    warnings.push(KRITA_IMPORT_WARNINGS.textTip);
    return autoTip(40);
  }
  const fileName = el?.attributes.get('filename') || s.str('requiredBrushFile');
  const resource = library.find('brushes', preset.resources, el?.attributes.get('md5sum') ?? '', fileName);
  const file = resource && (await library.tip(resource));
  if (!el || !file) {
    if (fileName) {
      warnings.push(interpolate(KRITA_IMPORT_WARNINGS.missingTip, { name: baseName(fileName) }));
    }
    return autoTip(40);
  }
  const old = attribute(el, 'AdjustmentVersion', 1) < 2 && !el.attributes.has('AutoAdjustMidPoint');
  let midPoint = Math.trunc(attribute(el, 'AdjustmentMidPoint', 127));
  let brightness = attribute(el, 'BrightnessAdjustment', 0);
  let contrast = attribute(el, 'ContrastAdjustment', 0);
  if (old) {
    midPoint = clamp(127 + (midPoint - 127) * 2, 0, 255);
    brightness *= 2;
    contrast *= 2;
    if (contrast < 0) contrast = 1 / (1 - contrast) - 1;
  }
  const scale = attribute(el, 'scale', 1) * ((el.attributes.get('BrushVersion') ?? '1') === '1' ? 2 : 1);
  return {
    ...imageTip(file),
    ...common,
    application: applicationOf(el, file.colored),
    autoMidPoint: attribute(el, 'AutoAdjustMidPoint', 0) !== 0,
    midPoint,
    brightness,
    contrast,
    spacing: Math.max(0.02, attribute(el, 'spacing', 0.25)),
    size: file.side * scale,
  };
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function readTexture(
  s: Settings,
  preset: KritaPreset,
  library: Library,
  erase: boolean,
  smudge: boolean,
  warnings: string[]
): Promise<KritaTexture | undefined> {
  const p = s.under('Texture/Pattern/');
  if (!p.bool('Enabled')) return undefined;
  let md5 = p.str('PatternMD5Sum');
  if (!md5 && p.str('PatternMD5')) {
    try {
      md5 = hexOf(decodeBase64(p.str('PatternMD5')));
    } catch {
      md5 = '';
    }
  }
  const fileName = p.str('PatternFileName') || p.str('Name');
  const linked = library.find('patterns', preset.resources, md5, fileName);
  let image = linked && (await library.pattern(linked));
  if (!image && p.str('Pattern')) {
    try {
      image = toDataUrl(decodePngRgba(decodeBase64(p.str('Pattern'))));
    } catch {
      image = undefined;
    }
  }
  if (!image) {
    warnings.push(interpolate(KRITA_IMPORT_WARNINGS.missingPattern, { name: baseName(fileName) || '?' }));
    return undefined;
  }
  const mode = p.int('TexturingMode');
  return {
    image,
    scale: p.num('Scale', 1),
    brightness: p.num('Brightness'),
    contrast: p.num('Contrast', 1),
    neutralPoint: p.num('NeutralPoint', 0.5),
    offsetX: p.int('OffsetX'),
    offsetY: p.int('OffsetY'),
    randomOffsetX: p.bool('isRandomOffsetX'),
    randomOffsetY: p.bool('isRandomOffsetY'),
    // The smudge engine has no lightness and gradient textures.
    mode: smudge && (mode === 2 || mode === 3) ? 1 : clamp(mode, 0, 15),
    soft: p.bool('UseSoftTexturing'),
    cutoffPolicy: p.int('CutoffPolicy'),
    cutoffLeft: p.int('CutoffLeft'),
    cutoffRight: p.int('CutoffRight', 255),
    invert: p.bool('Invert') !== (p.bool('AutoInvertOnErase') && erase),
  };
}

// ---------------------------------------------------------------------------
// Whole brushes
// ---------------------------------------------------------------------------

/** Names Krita knows but cannot paint with: it uses the normal mode, and so does the engine. */
const UNKNOWN_MODES = new Set([
  'colorize',
  'in',
  'out',
  'clear',
  'plus',
  'minus',
  'displace',
  'nocomposition',
  'pass through',
  'undefined',
  'dodge_hdr',
  'hard_mix_hdr',
  'hard_overlay_hdr',
  'vivid_light_hdr',
]);
const PLAIN_COLOR = new Set(['plain', 'gradient', 'uniform_random', 'total_random']);

async function readSpec(
  s: Settings,
  preset: KritaPreset,
  library: Library,
  smudge: boolean,
  masking: boolean,
  warnings: string[]
): Promise<KritaBrushSpec> {
  const tip = await readTip(s, preset, library, warnings);
  const erase = s.bool('EraserMode');
  let compositeOp = erase ? 'erase' : s.str('CompositeOp', 'normal') || 'normal';
  if (UNKNOWN_MODES.has(compositeOp)) {
    warnings.push(interpolate(KRITA_IMPORT_WARNINGS.blendMode, { name: compositeOp }));
    compositeOp = 'normal';
  }
  let colorSource = s.str('ColorSource/Type', 'plain') || 'plain';
  if (!PLAIN_COLOR.has(colorSource)) {
    warnings.push(KRITA_IMPORT_WARNINGS.patternColor);
    colorSource = 'plain';
  }
  const spec: KritaBrushSpec = {
    tip,
    options: readOptions(s, smudge, masking),
    compositeOp,
    buildUp: s.int('PaintOpAction', 1) === 1,
    isotropicSpacing: s.bool('Spacing/Isotropic'),
    scatterX: s.bool('Scattering/AxisX', true),
    scatterY: s.bool('Scattering/AxisY', true),
    sharpnessAlign: s.bool('Sharpness/alignoutline'),
    sharpnessSoftness:
      s.has('Sharpness/factor') && !s.has('SharpnessValue')
        ? Math.trunc(s.num('Sharpness/factor') * 100)
        : s.int('Sharpness/softness'),
    mirrorX: s.bool('HorizontalMirrorEnabled'),
    mirrorY: s.bool('VerticalMirrorEnabled'),
    airbrushRate: s.bool('PaintOpSettings/isAirbrushing') ? s.num('PaintOpSettings/rate', 20) : 0,
    airbrushIgnoreSpacing: s.bool('PaintOpSettings/ignoreSpacing'),
    colorSource,
    precision: clamp(s.int('KisPrecisionOption/precisionLevel', 5), 1, 5),
    autoPrecision: s.bool('KisPrecisionOption/AutoPrecisionEnabled'),
    texture: await readTexture(s, preset, library, erase, smudge, warnings),
  };
  if (smudge) {
    spec.smudge = {
      dulling: s.int('SmudgeRateMode') === 1,
      smearAlpha: s.bool('SmudgeRateSmearAlpha', true),
      newEngine: s.bool('SmudgeRateUseNewEngine'),
      merged: s.bool('MergedPaint'),
      thicknessMode: s.int('PaintThicknessThicknessMode', 1),
    };
  }
  // Krita leaves the second tip out of brushes that build up.
  if (!masking && !smudge && !spec.buildUp && s.bool('MaskingBrush/Enabled')) {
    const inner = s.under('MaskingBrush/Preset/');
    const brush = await readSpec(inner, preset, library, false, true, warnings);
    spec.masking = {
      compositeOp: s.str('MaskingBrush/MaskingCompositeOp', 'multiply') || 'multiply',
      sizeCoeff: s.bool('MaskingBrush/UseMasterSize', true)
        ? s.num('MaskingBrush/MasterSizeCoeff', 1)
        : brush.tip.size / Math.max(tip.size, 0.01),
      opacity: brush.options.Opacity.value,
      flow: brush.options.Flow.value,
      brush,
    };
  }
  return spec;
}

const usesPressure = (o: KritaOption): boolean =>
  o.checked && o.useCurve && o.sensors.some((sensor) => sensor.id === 'pressure');

/** The brush as the app stores it; `spec` carries what only Krita knows. */
function brushOf(name: string, spec: KritaBrushSpec, warnings: string[]): CspBrush {
  const { tip, options } = spec;
  return {
    id: `csp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    name,
    badge: 'KRITA',
    desc: 'Krita Brush',
    tipDataUrl: tip.images[0],
    isColorTip: tip.application === IMAGE_STAMP,
    isDualToneTip: false,
    size: clamp(tip.size, 0.5, 5000),
    minSizeFactor: 0,
    opacity: clamp(options.Opacity.value, 0.01, 1),
    flow: clamp(options.Flow.value, 0.01, 1),
    spacing: tip.spacing,
    hardness: tip.auto ? clamp((tip.hfade + tip.vfade) / 2, 0, 1) : 1,
    thickness: clamp(tip.auto ? tip.ratio : 1, 0.05, 1),
    // Krita's angles turn counterclockwise, the document's y axis points down.
    angle: (((-tip.angle * 180) / Math.PI) % 360 + 360) % 360,
    antiAlias: 2,
    usePressure: usesPressure(options.Size),
    useTilt: false,
    smoothing: true,
    stabilization: 0,
    sharpCorners: true,
    colorMixing: false,
    perceptualMixing: false,
    dynamics: { ...DEFAULT_BRUSH_DYNAMICS },
    krita: spec,
    ...(spec.compositeOp === 'erase' ? { category: 'eraser' as const } : {}),
    importWarnings: warnings.length > 0 ? [...new Set(warnings)] : undefined,
    importedAt: Date.now(),
    importSource: `krita:${name}`,
  };
}

/** Krita's other brush engines that still paint with an ordinary tip. */
const OTHER_ENGINES: Record<string, string> = {
  spraybrush: 'Spray',
  hairybrush: 'Bristle',
  sketchbrush: 'Sketch',
  hatchingbrush: 'Hatching',
  curvebrush: 'Curve',
  roundmarker: 'Quick Brush',
  deformbrush: 'Deform',
  filter: 'Filter',
  duplicate: 'Clone',
  gridbrush: 'Grid',
  experimentbrush: 'Shape',
  dynabrush: 'Dyna',
  particlebrush: 'Particle',
  tangentnormal: 'Tangent Normal',
  mypaintbrush: 'MyPaint',
};
const PORTED = new Set(['paintbrush', 'colorsmudge']);

async function presetBrush(preset: KritaPreset, library: Library): Promise<CspBrush | string> {
  const s = new Settings(preset.settings);
  const name = preset.name.replace(/_/g, ' ').trim() || 'Krita';
  if (!PORTED.has(preset.paintop)) {
    const engine = OTHER_ENGINES[preset.paintop] ?? (preset.paintop || '?');
    return interpolate(t(KRITA_IMPORT_WARNINGS.otherEngine), { name, engine });
  }
  const warnings: string[] = [];
  const spec = await readSpec(s, preset, library, preset.paintop === 'colorsmudge', false, warnings);
  return brushOf(name, spec, warnings);
}

/** A bare tip becomes a pen with it: pressure drives the size, like Krita's basic brush. */
async function tipBrush(fileName: string, bytes: Uint8Array, library: Library): Promise<CspBrush> {
  const file = await library.tip({ type: 'brushes', fileName, bytes });
  if (!file) throw new Error(t('This Krita brush file is damaged.'));
  const options = readOptions(new Settings(new Map([['PressureSize', 'true']])), false, false);
  for (const id of ['Opacity', 'Flow']) options[id].useCurve = false;
  const spec: KritaBrushSpec = {
    tip: imageTip(file),
    options,
    compositeOp: 'normal',
    buildUp: false,
    isotropicSpacing: false,
    scatterX: true,
    scatterY: true,
    sharpnessAlign: false,
    sharpnessSoftness: 0,
    mirrorX: false,
    mirrorY: false,
    airbrushRate: 0,
    airbrushIgnoreSpacing: false,
    colorSource: 'plain',
    precision: 5,
    autoPrecision: false,
  };
  return brushOf(file.name || baseName(fileName).replace(/\.[^.]*$/, ''), spec, []);
}

/** Reads presets and tips picked together: the tips serve the presets instead of becoming brushes. */
export async function parseKritaFiles(files: Array<{ name: string; bytes: Uint8Array }>): Promise<KritaBrushGroup[]> {
  const isTip = (name: string) => /\.(gbr|gih)$/i.test(name);
  const presets = files.filter((f) => !isTip(f.name));
  const tips = files.filter((f) => isTip(f.name));
  const shared = tips.map((f): KritaResource => ({ type: 'brushes', fileName: f.name, bytes: f.bytes }));
  const groups: KritaBrushGroup[] = [];
  for (const file of presets.length > 0 ? presets : tips) {
    for (const group of await parseKritaFile(file.bytes, file.name, shared)) {
      const same = groups.find((g) => g.groupName === group.groupName);
      if (same) {
        same.brushes.push(...group.brushes);
        same.skippedCount += group.skippedCount;
        same.notes.push(...group.notes);
      } else groups.push(group);
    }
  }
  return groups;
}

/** Reads a Krita preset, a bundle of them, or a GIMP tip. `shared`: tips that came along. */
export async function parseKritaFile(
  fileBuffer: ArrayBuffer | Uint8Array,
  fileName: string,
  shared: KritaResource[] = []
): Promise<KritaBrushGroup[]> {
  const bytes = fileBuffer instanceof Uint8Array ? fileBuffer : new Uint8Array(fileBuffer);
  const extension = extensionOf(fileName);
  const group: KritaBrushGroup = { groupName: 'Krita', brushes: [], skippedCount: 0, notes: [] };
  if (extension === 'gbr' || extension === 'gih') {
    group.brushes.push(await tipBrush(fileName, bytes, new Library([])));
    return [group];
  }
  let files: Array<{ fileName: string; bytes: Uint8Array }> = [{ fileName, bytes }];
  let library = new Library(shared);
  if (extension === 'bundle') {
    let bundle;
    try {
      bundle = readBundle(bytes);
    } catch (error) {
      console.warn('[krita]', error);
      throw new Error(t('This Krita brush file is damaged.'));
    }
    group.groupName = bundle.title || baseName(fileName).replace(/\.bundle$/i, '').replace(/_/g, ' ').trim() || 'Krita';
    files = bundle.presets;
    library = new Library([...bundle.resources, ...shared]);
    if (files.length === 0) {
      // Bundles of tips alone still bring usable brushes.
      for (const tip of bundle.resources.filter((r) => r.type === 'brushes')) {
        try {
          group.brushes.push(await tipBrush(tip.fileName, tip.bytes, library));
        } catch {
          group.skippedCount++;
        }
      }
    }
  }
  let busySince = Date.now();
  for (const file of files) {
    let result: CspBrush | string;
    try {
      result = await presetBrush(readKpp(file.bytes, file.fileName), library);
    } catch (error) {
      console.warn('[krita]', file.fileName, error);
      if (files.length === 1 && extension === 'kpp') throw new Error(t('This Krita brush file is damaged.'));
      result = interpolate(t(KRITA_IMPORT_WARNINGS.damaged), { name: file.fileName });
    }
    if (typeof result === 'string') {
      group.skippedCount++;
      group.notes.push(result);
    } else group.brushes.push(result);
    if (Date.now() - busySince > BUSY_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      busySince = Date.now();
    }
  }
  return [group];
}
