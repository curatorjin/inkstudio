/**
 * Procreate's own brush settings, kept next to the ordinary fields of an imported brush. The engine
 * mirrors them in `crates/ink-engine/src/procreate/spec.rs`. Size, opacity, flow, spacing, angle
 * and roundness stay in the ordinary fields, so they can be edited.
 */
export interface ProcreateShape {
  /** PNG data URL (texture key on the way to the engine), empty for a round tip. */
  image: string;
  inverted: boolean;
  softness: number;
  nearest: boolean;
  rotation: number;
  scatter: number;
  count: number;
  countJitter: number;
  randomised: boolean;
  flipX: boolean;
  flipY: boolean;
  azimuth: boolean;
  roll: boolean;
  roundnessJitter: number;
  roundnessJitterX: number;
  /** Roundness at no and at full pressure. */
  pressureRoundness: [number, number];
  tiltRoundness: [number, number];
}

export interface ProcreateGrain {
  image: string;
  inverted: boolean;
  nearest: boolean;
  texturized: boolean;
  movement: number;
  scale: number;
  zoom: number;
  rotation: number;
  depth: number;
  depthMinimum: number;
  depthJitter: number;
  offsetJitter: boolean;
  mode: string;
  brightness: number;
  contrast: number;
}

export interface ProcreateResponse {
  amount: number;
  curve: Array<[number, number]>;
}

export interface ProcreateBrushSpec {
  shape: ProcreateShape;
  grain?: ProcreateGrain;
  taper: { start: number; end: number; size: number; opacity: number; tip: number };
  wet: {
    dilution: number;
    charge: number;
    attack: number;
    pull: number;
    grade: number;
    blur: number;
    blurJitter: number;
    wetnessJitter: number;
  };
  color: {
    /** Hue, saturation, lightness, darkness, second color. */
    stamp: number[];
    stroke: number[];
    /** Hue, saturation, brightness, second color. */
    pressure: number[];
    tilt: number[];
    roll: number[];
  };
  spacingJitter: number;
  jitterLateral: number;
  jitterLinear: number;
  fallOff: number;
  rendering: string;
  wetEdges: number;
  burntEdges: number;
  burntMode: string;
  blendMode: string;
  /** Below 0 when off. */
  alphaThreshold: number;
  speedSize: number;
  speedOpacity: number;
  speedSpacing: number;
  jitterSize: number;
  jitterOpacity: number;
  pressureCurve: Array<[number, number]>;
  pressureSize: ProcreateResponse;
  pressureOpacity: ProcreateResponse;
  pressureFlow: ProcreateResponse;
  pressureBleed: ProcreateResponse;
  tiltAngle: number;
  tiltOpacity: number;
  tiltGradation: number;
  tiltBleed: number;
  tiltSize: number;
  dual?: {
    mode: string;
    /** Size against the main brush. */
    size: number;
    spacing: number;
    flow: number;
    opacity: number;
    /** Radians. */
    angle: number;
    roundness: number;
    brush: ProcreateBrushSpec;
  };
}
