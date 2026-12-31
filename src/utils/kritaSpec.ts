import type { KritaBrushSpec, KritaOption, KritaSensor, KritaTexture, KritaTip } from '../types/kritaBrush';

type Raw = Record<string, unknown>;
type CleanUrl = (value: unknown) => string | undefined;

const raw = (value: unknown): Raw =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
const num = (value: unknown, low: number, high: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;
const int = (value: unknown, low: number, high: number, fallback: number): number =>
  Math.round(num(value, low, high, fallback));
const flag = (value: unknown, fallback = false): boolean => (typeof value === 'boolean' ? value : fallback);
const word = (value: unknown, fallback: string): string =>
  typeof value === 'string' && /^[\w ().-]{1,64}$/.test(value) ? value : fallback;
/** Krita curve text: number pairs and point flags. */
const curve = (value: unknown): string =>
  typeof value === 'string' && value.length < 4000 && /^[\d.,;:e+\-\sa-z_]*$/i.test(value) ? value : '';
const list = (value: unknown, limit: number): unknown[] => (Array.isArray(value) ? value.slice(0, limit) : []);

function sensor(value: unknown): KritaSensor {
  const s = raw(value);
  return {
    id: word(s.id, 'pressure'),
    curve: curve(s.curve),
    length: int(s.length, -1, 1e6, 0),
    periodic: flag(s.periodic),
    angleOffset: num(s.angleOffset, -360, 360, 0),
    lockedAngle: flag(s.lockedAngle),
    fanCorners: flag(s.fanCorners),
    fanCornersStep: num(s.fanCornersStep, 0, 360, 0),
  };
}

function option(value: unknown): KritaOption {
  const o = raw(value);
  return {
    checked: flag(o.checked),
    useCurve: flag(o.useCurve, true),
    curveMode: int(o.curveMode, 0, 4, 0),
    value: num(o.value, -1000, 1000, 1),
    min: num(o.min, -1000, 1000, 0),
    max: num(o.max, -1000, 1000, 1),
    commonCurve: typeof o.commonCurve === 'string' ? curve(o.commonCurve) : undefined,
    sensors: list(o.sensors, 24).map(sensor),
  };
}

function tip(value: unknown, url: CleanUrl): KritaTip {
  const p = raw(value);
  return {
    auto: flag(p.auto, true),
    rect: flag(p.rect),
    generator: p.generator === 'soft' || p.generator === 'gauss' ? p.generator : 'default',
    ratio: num(p.ratio, 0, 1, 1),
    hfade: num(p.hfade, 0, 1, 1),
    vfade: num(p.vfade, 0, 1, 1),
    spikes: int(p.spikes, 2, 20, 2),
    antialias: flag(p.antialias),
    softnessCurve: curve(p.softnessCurve),
    randomness: num(p.randomness, 0, 1, 0),
    density: num(p.density, 0, 1, 1),
    images: list(p.images, 512).map(url).filter((u): u is string => Boolean(u)),
    application: int(p.application, 0, 3, 0),
    autoMidPoint: flag(p.autoMidPoint),
    midPoint: num(p.midPoint, 0, 255, 127),
    brightness: num(p.brightness, -1, 1, 0),
    contrast: num(p.contrast, -1, 1, 0),
    pipe: list(p.pipe, 8).map((r) => ({ rank: int(raw(r).rank, 1, 512, 1), mode: word(raw(r).mode, 'constant') })),
    spacing: num(p.spacing, 0.001, 100, 0.1),
    autoSpacing: flag(p.autoSpacing),
    autoSpacingCoeff: num(p.autoSpacingCoeff, 0.001, 100, 1),
    angle: num(p.angle, -100, 100, 0),
    size: num(p.size, 0.1, 10000, 20),
  };
}

function texture(value: unknown, url: CleanUrl): KritaTexture | undefined {
  const p = raw(value);
  const image = url(p.image);
  if (!image) return undefined;
  return {
    image,
    scale: num(p.scale, 0.001, 100, 1),
    brightness: num(p.brightness, -1, 1, 0),
    contrast: num(p.contrast, -100, 100, 1),
    neutralPoint: num(p.neutralPoint, 0, 1, 0.5),
    offsetX: int(p.offsetX, -1e6, 1e6, 0),
    offsetY: int(p.offsetY, -1e6, 1e6, 0),
    randomOffsetX: flag(p.randomOffsetX),
    randomOffsetY: flag(p.randomOffsetY),
    mode: int(p.mode, 0, 40, 0),
    soft: flag(p.soft),
    cutoffPolicy: int(p.cutoffPolicy, 0, 2, 0),
    cutoffLeft: int(p.cutoffLeft, 0, 255, 0),
    cutoffRight: int(p.cutoffRight, 0, 255, 255),
    invert: flag(p.invert),
  };
}

/** Krita settings read from a brush file: every field in range, pictures only as data URLs. */
export function sanitizeKritaSpec(value: unknown, url: CleanUrl, inner = false): KritaBrushSpec | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const b = value as Raw;
  const smudge = b.smudge ? raw(b.smudge) : null;
  const masking = b.masking && !inner ? raw(b.masking) : null;
  const maskBrush = masking ? sanitizeKritaSpec(masking.brush, url, true) : undefined;
  return {
    tip: tip(b.tip, url),
    options: Object.fromEntries(
      Object.entries(raw(b.options))
        .filter(([id]) => /^[\w/]{1,40}$/.test(id) && id !== '__proto__')
        .slice(0, 64)
        .map(([id, o]) => [id, option(o)])
    ),
    compositeOp: word(b.compositeOp, 'normal'),
    buildUp: flag(b.buildUp),
    isotropicSpacing: flag(b.isotropicSpacing),
    scatterX: flag(b.scatterX, true),
    scatterY: flag(b.scatterY, true),
    sharpnessAlign: flag(b.sharpnessAlign),
    sharpnessSoftness: int(b.sharpnessSoftness, 0, 100, 0),
    mirrorX: flag(b.mirrorX),
    mirrorY: flag(b.mirrorY),
    airbrushRate: num(b.airbrushRate, 0, 1000, 0),
    airbrushIgnoreSpacing: flag(b.airbrushIgnoreSpacing),
    colorSource: word(b.colorSource, 'plain'),
    precision: int(b.precision, 1, 5, 5),
    autoPrecision: flag(b.autoPrecision),
    texture: b.texture ? texture(b.texture, url) : undefined,
    smudge: smudge
      ? {
          dulling: flag(smudge.dulling),
          smearAlpha: flag(smudge.smearAlpha, true),
          newEngine: flag(smudge.newEngine),
          merged: flag(smudge.merged),
          thicknessMode: int(smudge.thicknessMode, 1, 2, 1),
        }
      : undefined,
    masking:
      masking && maskBrush
        ? {
            compositeOp: word(masking.compositeOp, 'multiply'),
            sizeCoeff: num(masking.sizeCoeff, 0, 1000, 1),
            opacity: num(masking.opacity, 0, 1, 1),
            flow: num(masking.flow, 0, 1, 1),
            brush: maskBrush,
          }
        : undefined,
  };
}
