import type { ProcreateBrushSpec, ProcreateGrain, ProcreateResponse, ProcreateShape } from '../types/procreateBrush';

type Raw = Record<string, unknown>;
type CleanUrl = (value: unknown) => string | undefined;

const raw = (value: unknown): Raw =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
const num = (value: unknown, low: number, high: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;
const flag = (value: unknown, fallback = false): boolean => (typeof value === 'boolean' ? value : fallback);
const word = (value: unknown, fallback: string): string =>
  typeof value === 'string' && /^[A-Za-z]{1,32}$/.test(value) ? value : fallback;
const numbers = (value: unknown, count: number, low: number, high: number, fallback: number): number[] =>
  Array.from({ length: count }, (_, i) => num(Array.isArray(value) ? value[i] : undefined, low, high, fallback));

function curve(value: unknown): Array<[number, number]> {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 32)
    .map((p) => numbers(p, 2, 0, 1, 0) as [number, number])
    .sort((a, b) => a[0] - b[0]);
}

function response(value: unknown): ProcreateResponse {
  const r = raw(value);
  return { amount: num(r.amount, -1, 1, 0), curve: curve(r.curve) };
}

function shape(value: unknown, url: CleanUrl): ProcreateShape {
  const s = raw(value);
  const pair = (v: unknown) => numbers(v, 2, 0, 1, 1) as [number, number];
  return {
    image: url(s.image) ?? '',
    inverted: flag(s.inverted),
    softness: num(s.softness, 0, 1, 0),
    nearest: flag(s.nearest),
    rotation: num(s.rotation, -1, 1, 0),
    scatter: num(s.scatter, 0, 2, 0),
    count: Math.round(num(s.count, 1, 16, 1)),
    countJitter: num(s.countJitter, 0, 1, 0),
    randomised: flag(s.randomised),
    flipX: flag(s.flipX),
    flipY: flag(s.flipY),
    azimuth: flag(s.azimuth),
    roll: flag(s.roll),
    roundnessJitter: num(s.roundnessJitter, 0, 1, 0),
    roundnessJitterX: num(s.roundnessJitterX, 0, 1, 0),
    pressureRoundness: pair(s.pressureRoundness),
    tiltRoundness: pair(s.tiltRoundness),
  };
}

function grain(value: unknown, url: CleanUrl): ProcreateGrain | undefined {
  const g = raw(value);
  const image = url(g.image);
  if (!image) return undefined;
  return {
    image,
    inverted: flag(g.inverted),
    nearest: flag(g.nearest),
    texturized: flag(g.texturized),
    movement: num(g.movement, 0, 1, 1),
    scale: num(g.scale, 0.002, 64, 1),
    zoom: num(g.zoom, 0, 1, 1),
    rotation: num(g.rotation, -1, 1, 0),
    depth: num(g.depth, 0, 1, 1),
    depthMinimum: num(g.depthMinimum, 0, 1, 0),
    depthJitter: num(g.depthJitter, 0, 1, 0),
    offsetJitter: flag(g.offsetJitter),
    mode: word(g.mode, 'multiply'),
    brightness: num(g.brightness, -1, 1, 0),
    contrast: num(g.contrast, -1, 1, 0),
  };
}

/** Procreate settings read from a brush file: every field in range, pictures only as data URLs. */
export function sanitizeProcreateSpec(value: unknown, url: CleanUrl, inner = false): ProcreateBrushSpec | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const b = value as Raw;
  const [taper, wet, color] = [raw(b.taper), raw(b.wet), raw(b.color)];
  const dual = b.dual && !inner ? raw(b.dual) : null;
  const dualBrush = dual ? sanitizeProcreateSpec(dual.brush, url, true) : undefined;
  const unit = (v: unknown, fallback = 0) => num(v, 0, 1, fallback);
  const both = (v: unknown) => num(v, -1, 1, 0);
  return {
    shape: shape(b.shape, url),
    grain: grain(b.grain, url),
    taper: {
      start: unit(taper.start),
      end: unit(taper.end),
      size: unit(taper.size),
      opacity: unit(taper.opacity),
      tip: unit(taper.tip),
    },
    wet: {
      dilution: unit(wet.dilution),
      charge: num(wet.charge, -1, 1, 1),
      attack: unit(wet.attack),
      pull: unit(wet.pull),
      grade: both(wet.grade),
      blur: unit(wet.blur),
      blurJitter: unit(wet.blurJitter),
      wetnessJitter: unit(wet.wetnessJitter),
    },
    color: {
      stamp: numbers(color.stamp, 5, -1, 1, 0),
      stroke: numbers(color.stroke, 5, -1, 1, 0),
      pressure: numbers(color.pressure, 4, -1, 1, 0),
      tilt: numbers(color.tilt, 4, -1, 1, 0),
      roll: numbers(color.roll, 4, -1, 1, 0),
    },
    spacingJitter: num(b.spacingJitter, 0, 10, 0),
    jitterLateral: num(b.jitterLateral, 0, 14, 0),
    jitterLinear: num(b.jitterLinear, 0, 14, 0),
    fallOff: unit(b.fallOff),
    rendering: word(b.rendering, 'lightGlaze'),
    wetEdges: unit(b.wetEdges),
    burntEdges: unit(b.burntEdges),
    burntMode: word(b.burntMode, 'multiply'),
    blendMode: word(b.blendMode, 'normal'),
    alphaThreshold: num(b.alphaThreshold, -1, 1, -1),
    speedSize: both(b.speedSize),
    speedOpacity: both(b.speedOpacity),
    speedSpacing: num(b.speedSpacing, 0, 10, 0),
    jitterSize: unit(b.jitterSize),
    jitterOpacity: unit(b.jitterOpacity),
    pressureCurve: curve(b.pressureCurve),
    pressureSize: response(b.pressureSize),
    pressureOpacity: response(b.pressureOpacity),
    pressureFlow: response(b.pressureFlow),
    pressureBleed: response(b.pressureBleed),
    tiltAngle: unit(b.tiltAngle),
    tiltOpacity: both(b.tiltOpacity),
    tiltGradation: unit(b.tiltGradation),
    tiltBleed: both(b.tiltBleed),
    tiltSize: both(b.tiltSize),
    dual:
      dual && dualBrush
        ? {
            mode: word(dual.mode, 'normal'),
            size: num(dual.size, 0.001, 100, 1),
            spacing: num(dual.spacing, 0, 10, 0.1),
            flow: unit(dual.flow, 1),
            opacity: unit(dual.opacity, 1),
            angle: num(dual.angle, -100, 100, 0),
            roundness: num(dual.roundness, 0.01, 1, 1),
            brush: dualBrush,
          }
        : undefined,
  };
}
