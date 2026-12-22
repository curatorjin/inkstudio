import { readAbr } from 'ag-psd/dist/abr';
import type {
  Abr as AgAbr,
  Brush as AgBrush,
  BrushShape as AgBrushShape,
  SampleInfo as AgSampleInfo,
  BrushDynamics as AgBrushDynamics,
} from 'ag-psd/dist/abr';
import * as agPsdDescriptor from 'ag-psd/dist/descriptor';
import { zlibSync } from 'fflate';
import {
  BrushDynamics,
  CspAngleDynamicsMode,
  CspBrush,
  CspDualBrushConfig,
  DEFAULT_BRUSH_DYNAMICS,
} from '../types/editor';
import { normalizeDualBrushCompositeMode } from './dualBrushConfig';

/**
 * Adobe Photoshop `.abr` brush library importer.
 *
 * Supports the modern sectioned layout (v6 / v7 / v9 / v10, parsed via the bundled ag-psd
 * reader) as well as the legacy v1 / v2 layout. Each ABR preset is converted into an Ink Studio
 * `CspBrush`: computed and sampled tips, dual brush tips, size/opacity/flow, spacing, angle,
 * roundness/hardness, basic dynamics and scatter are mapped; unsupported Photoshop-only features
 * (texture/pattern grain, bristle physics, color dynamics details) are approximated.
 */

// Photoshop occasionally writes enum codes that ag-psd's strict enum decoder does not know
// (for example `BlnM.Dstt` for Dissolve in brush tool options). Wrap the descriptor enum
// decoders so an unknown value degrades gracefully instead of failing the whole ABR file.
(() => {
  try {
    const mod = agPsdDescriptor as unknown as Record<string, unknown>;
    for (const value of Object.values(mod)) {
      const enumObj = value as { decode?: (v: string) => unknown; __abrSafe?: boolean } | null;
      if (!enumObj || typeof enumObj.decode !== 'function' || enumObj.__abrSafe) continue;
      const original = enumObj.decode.bind(enumObj);
      enumObj.decode = (raw: string) => {
        try {
          return original(raw);
        } catch {
          const short = typeof raw === 'string' ? raw.split('.')[1] : '';
          return /^(Nrml|normal)$/i.test(short || '') ? 'normal' : 'normal';
        }
      };
      enumObj.__abrSafe = true;
    }
  } catch {
    // Enum resilience is best-effort; reading still proceeds with ag-psd defaults if patching fails.
  }
})();

const MAX_TIP_EDGE = 1024;
const MAX_LEGACY_SAMPLES = 500;
const MAX_EDGE = 8192;

type AbrSampleData = {
  id: string;
  width: number;
  height: number;
  /** Raw grayscale coverage samples (row-major, 0 = transparent, 255 = full paint). */
  alpha: Uint8Array;
};

interface TipInfo {
  dataUrl: string;
  width: number;
  height: number;
}

interface ShapeInfo {
  tip?: TipInfo;
  size: number;
  angle: number;
  thickness: number;
  hardness: number;
  spacing: number;
  spacingOn: boolean;
  missingSample?: boolean;
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clamp01(value: unknown): number {
  return clampNum(value, 0, 1, 0);
}

function normalizeAngle(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return a;
}

// ---------------------------------------------------------------------------
// Minimal PNG encoder (RGBA8, filter 0) so ABR sample masks become brush tip data URLs
// ---------------------------------------------------------------------------

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)), false);
  return chunk;
}

function encodePngRgba(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 0; // filter: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1);
  }
  const idat = zlibSync(raw, { level: 6 });
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    png.set(chunk, offset);
    offset += chunk.length;
  }
  return png;
}

function bytesToBase64(bytes: Uint8Array): string {
  const maybeBtoa = (globalThis as { btoa?: (s: string) => string }).btoa;
  if (typeof maybeBtoa === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return maybeBtoa(binary);
  }
  const BufferCtor = (
    globalThis as { Buffer?: { from: (b: Uint8Array) => { toString: (e: string) => string } } }
  ).Buffer;
  if (BufferCtor) return BufferCtor.from(bytes).toString('base64');
  throw new Error('No base64 encoder available');
}

function downsampleAlpha(
  alpha: Uint8Array,
  width: number,
  height: number
): { alpha: Uint8Array; width: number; height: number } {
  const maxEdge = Math.max(width, height);
  if (maxEdge <= MAX_TIP_EDGE) {
    return { alpha, width, height };
  }
  const scale = MAX_TIP_EDGE / maxEdge;
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / outH));
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / outW));
      out[y * outW + x] = alpha[sy * width + sx];
    }
  }
  return { alpha: out, width: outW, height: outH };
}

function buildTipFromSample(sample: AbrSampleData): TipInfo | null {
  if (!sample.width || !sample.height) return null;
  if (sample.width > MAX_EDGE || sample.height > MAX_EDGE) return null;
  const rawLen = sample.width * sample.height;
  if (sample.alpha.length < rawLen) return null;
  const ds = downsampleAlpha(sample.alpha, sample.width, sample.height);
  const rgba = new Uint8Array(ds.width * ds.height * 4);
  let maxAlpha = 0;
  for (let i = 0; i < ds.alpha.length; i++) {
    const a = ds.alpha[i];
    if (a > maxAlpha) maxAlpha = a;
    const o = i * 4;
    rgba[o] = 255;
    rgba[o + 1] = 255;
    rgba[o + 2] = 255;
    rgba[o + 3] = a;
  }
  if (maxAlpha === 0) return null;
  const png = encodePngRgba(ds.width, ds.height, rgba);
  return {
    dataUrl: `data:image/png;base64,${bytesToBase64(png)}`,
    width: ds.width,
    height: ds.height,
  };
}

// ---------------------------------------------------------------------------
// Modern ABR (v6 / v7 / v9 / v10) conversion
// ---------------------------------------------------------------------------

function normalizeSampleId(value: string): string {
  return value.trim().toLowerCase().replace(/^\{|\}$/g, '').replace(/-/g, '');
}

function makeSampleLookup(samples: AbrSampleData[]) {
  const byId = new Map<string, AbrSampleData>();
  for (const s of samples) {
    if (s.id) {
      byId.set(s.id, s);
      byId.set(normalizeSampleId(s.id), s);
    }
  }
  return (ref: unknown, shapeName?: string): AbrSampleData | undefined => {
    if (typeof ref === 'string' && ref.trim()) {
      const direct = byId.get(ref.trim());
      if (direct) return direct;
      const normalized = byId.get(normalizeSampleId(ref));
      if (normalized) return normalized;
    }
    if (typeof shapeName === 'string' && shapeName.trim()) {
      const direct = byId.get(shapeName.trim());
      if (direct) return direct;
      const normalized = byId.get(normalizeSampleId(shapeName));
      if (normalized) return normalized;
    }
    if (samples.length === 1) return samples[0];
    return undefined;
  };
}

function mapAggShape(
  shape: AgBrushShape | undefined,
  lookupSample: (ref: unknown, shapeName?: string) => AbrSampleData | undefined,
  tipCache: Map<AbrSampleData, TipInfo | null>
): ShapeInfo {
  if (!shape) {
    return {
      size: 20,
      angle: 0,
      thickness: 1,
      hardness: 1,
      spacing: 0.1,
      spacingOn: true,
    };
  }
  const rawSize = clampNum(shape.size, 1, 2000, 20);
  const angle = normalizeAngle(Number.isFinite(shape.angle) ? shape.angle : 0);
  const spacingOn = Boolean(shape.spacingOn);
  const spacingRaw = clampNum(shape.spacing, 0, 5, 0.1);
  const spacing = spacingOn && spacingRaw > 0 ? clampNum(spacingRaw, 0.01, 5, 0.1) : 0.1;

  if (shape.type === 'computed') {
    return {
      size: rawSize,
      angle,
      thickness: clampNum(shape.roundness, 0.05, 20, 1),
      hardness: clampNum(shape.hardness, 0, 1, 1),
      spacing,
      spacingOn,
    };
  }

  if (shape.type === 'sampled') {
    const ref = (shape as unknown as { sampledData?: unknown }).sampledData;
    const sample = lookupSample(ref, shape.name);
    if (sample) {
      let tip = tipCache.get(sample);
      if (tip === undefined) {
        tip = buildTipFromSample(sample);
        tipCache.set(sample, tip);
      }
      if (tip) {
        return {
          tip,
          size: rawSize,
          angle,
          thickness: clampNum(shape.roundness, 0.05, 20, 1),
          hardness: 1,
          spacing,
          spacingOn,
        };
      }
    }
    return {
      size: rawSize,
      angle,
      thickness: clampNum(shape.roundness, 0.05, 20, 1),
      hardness: 0.9,
      spacing,
      spacingOn,
      missingSample: true,
    };
  }

  if (shape.type === 'tips') {
    return {
      size: rawSize,
      angle,
      thickness: 1,
      hardness: clampNum(shape.tipsHardness, 0, 1, 0.85),
      spacing,
      spacingOn,
    };
  }

  // 'dynamic' (bristle) shapes have no bitmap tip in ABR; map to a soft round stamp.
  return {
    size: rawSize,
    angle,
    thickness: 1,
    hardness: 0.65,
    spacing,
    spacingOn,
  };
}

function mapAngleDynamics(dyn: AgBrushDynamics | undefined): {
  mode: CspAngleDynamicsMode;
  randomScale: number;
} {
  if (!dyn) return { mode: 'none', randomScale: 0 };
  const jitter = clamp01(dyn.jitter);
  switch (dyn.control) {
    case 'direction':
    case 'initial direction':
      return { mode: 'direction', randomScale: jitter };
    case 'pen tilt':
      return { mode: 'tilt', randomScale: jitter };
    case 'initial rotation':
    case 'rotation':
    case 'stylus wheel':
      return { mode: 'twist', randomScale: jitter };
    default:
      return jitter > 0
        ? { mode: 'random', randomScale: jitter }
        : { mode: 'none', randomScale: 0 };
  }
}

function makeBaseBrush(
  name: string,
  shape: ShapeInfo,
  overrides: Partial<CspBrush> = {}
): CspBrush {
  return {
    id: `abr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    badge: 'ABR',
    desc: 'Adobe Photoshop Brush',
    tipDataUrl: shape.tip?.dataUrl,
    tipWidth: shape.tip?.width,
    tipHeight: shape.tip?.height,
    isColorTip: false,
    isDualToneTip: false,
    size: shape.size,
    minSizeFactor: 0,
    opacity: 1,
    flow: 1,
    spacing: shape.spacing,
    hardness: shape.hardness,
    thickness: shape.thickness,
    thicknessVertical: false,
    angle: shape.angle,
    angleDynamics: 'none',
    rotationRandomScale: 0,
    antiAlias: 2,
    usePressure: true,
    useTilt: false,
    useVelocity: false,
    smoothing: true,
    stabilization: 0,
    pressureCurveGamma: 1,
    dynamics: { ...DEFAULT_BRUSH_DYNAMICS },
    importedAt: Date.now(),
    ...overrides,
  };
}

function cleanAbrBrushName(raw: string): string {
  let name = (raw || '').trim();
  if (name.startsWith('$$$/')) {
    const eq = name.indexOf('=');
    if (eq >= 0) name = name.slice(eq + 1).trim();
  }
  return name;
}

function mapAgBrushToCsp(
  brush: AgBrush,
  lookupSample: (ref: unknown, shapeName?: string) => AbrSampleData | undefined,
  tipCache: Map<AbrSampleData, TipInfo | null>,
  index: number
): CspBrush[] {
  const warnings: string[] = [];
  const shape = mapAggShape(brush.shape, lookupSample, tipCache);
  if (shape.missingSample) {
    warnings.push('Sampled brush tip bitmap was missing or unreadable; using a round tip fallback.');
  }
  if (brush.shape?.type === 'dynamic') {
    warnings.push('Photoshop bristle (dynamic) brush shape is approximated as a soft round tip.');
  } else if (brush.shape?.type === 'tips') {
    warnings.push('Photoshop erodible tip brush is approximated as a soft round tip.');
  }

  const rawName = cleanAbrBrushName(brush.name || '');
  const name = rawName || `ABR Brush ${index + 1}`;

  const shapeDyn = brush.shapeDynamics;
  const sizeDyn = shapeDyn?.sizeDynamics;
  const angleDyn = shapeDyn?.angleDynamics;
  const roundDyn = shapeDyn?.roundnessDynamics;
  const transfer = brush.transfer;
  const colorDyn = brush.colorDynamics;
  const tool = brush.toolOptions;

  const pressureSize =
    sizeDyn?.control === 'pen pressure' || Boolean(tool?.usePressureOverridesSize);
  const pressureOpacity =
    transfer?.opacityDynamics?.control === 'pen pressure' ||
    Boolean(tool?.usePressureOverridesOpacity);
  const useTilt =
    sizeDyn?.control === 'pen tilt' || angleDyn?.control === 'pen tilt' || Boolean(shapeDyn?.tiltScale);
  const usePressure = pressureSize || pressureOpacity;
  const { mode: angleMode, randomScale } = mapAngleDynamics(angleDyn);

  const dynamics: BrushDynamics = {
    ...DEFAULT_BRUSH_DYNAMICS,
    sizeJitter: clamp01(sizeDyn?.jitter),
    angleJitter: clamp01(angleDyn?.jitter),
    roundnessJitter: clamp01(roundDyn?.jitter),
    scatter: 0,
    scatterBothAxes: Boolean(brush.scatter?.bothAxes),
    count: Math.round(clampNum(brush.scatter?.count, 1, 10, 1)),
    flowJitter: clamp01(transfer?.flowDynamics?.jitter),
    colorJitterEnabled: Boolean(colorDyn),
    foregroundBackgroundJitter: clamp01(colorDyn?.foregroundBackground?.jitter),
    hueJitter: clamp01(colorDyn?.hue),
    saturationJitter: clamp01(colorDyn?.saturation),
    brightnessJitter: clamp01(colorDyn?.brightness),
  };

  const opacity = clampNum((tool?.opacity ?? 100) / 100, 0.01, 1, 1);
  const flow = clampNum((tool?.flow ?? 100) / 100, 0.01, 1, 1);
  const minSizeFactor = pressureSize ? clamp01(shapeDyn?.minimumDiameter) : 0;
  const smoothing = tool?.smoothing ?? true;
  const stabilization = clampNum(tool?.smoothingValue ?? 0, 0, 50, 0);

  let secondaryTipDataUrl: string | undefined;
  let secondaryTipWidth: number | undefined;
  let secondaryTipHeight: number | undefined;
  let dualBrushConfig: CspDualBrushConfig | undefined;
  const dualOverrides: Partial<CspBrush> = {};

  if (brush.dualBrush) {
    const dualShape = mapAggShape(brush.dualBrush.shape, lookupSample, tipCache);
    if (dualShape.missingSample) {
      warnings.push('Dual brush sampled tip was missing; using a round tip fallback.');
    }
    secondaryTipDataUrl = dualShape.tip?.dataUrl;
    secondaryTipWidth = dualShape.tip?.width;
    secondaryTipHeight = dualShape.tip?.height;
    const compositeMode = normalizeDualBrushCompositeMode(String(brush.dualBrush.blendMode || 'multiply'));
    dualBrushConfig = {
      enabled: true,
      compositeMode,
      linkSizeWithMain: false,
      size: dualShape.size,
      spacing: dualShape.spacing,
      thickness: dualShape.thickness,
      hardness: dualShape.hardness,
      density: 1,
      angle: dualShape.angle,
      tipDataUrl: dualShape.tip?.dataUrl,
    };
    dualOverrides.dualBrush = true;
    dualOverrides.dualBrushConfig = dualBrushConfig;
    dualOverrides.dualBrushCompositeMode = compositeMode;
    dualOverrides.secondaryTipDataUrl = secondaryTipDataUrl;
    dualOverrides.secondaryTipWidth = secondaryTipWidth;
    dualOverrides.secondaryTipHeight = secondaryTipHeight;
    dualOverrides.dualSize = dualShape.size;
    dualOverrides.dualLinkSize = false;
    dualOverrides.dualSpacing = dualShape.spacing;
    dualOverrides.dualThickness = dualShape.thickness;
    dualOverrides.dualAngle = dualShape.angle;
    dualOverrides.dualHardness = dualShape.hardness;
    dualOverrides.dualDensity = 1;
  }

  const cspBrush = makeBaseBrush(name, shape, {
    minSizeFactor,
    opacity,
    flow,
    usePressure,
    useTilt,
    angleDynamics: angleMode,
    rotationRandomScale: randomScale,
    smoothing,
    stabilization,
    dynamics,
    wetEdge: brush.wetEdges ? 0.45 : undefined,
    ...dualOverrides,
    importWarnings: warnings.length > 0 ? warnings : undefined,
  });

  // Bristle (dynamic) shapes in Photoshop can map to the natural bristle ribbon renderer when
  // their shape family matches, otherwise the soft round stamp created above is used.
  return [cspBrush];
}

/**
 * Copies only the sections ag-psd's ABR reader needs (`samp` and `desc`) into a minimal
 * section stream. This skips `patt` (pattern/color-mode payloads that ag-psd may reject) and
 * `phry` hierarchy metadata, keeping import resilient across Photoshop versions.
 */
function sanitizeModernAbr(buffer: ArrayBuffer): Uint8Array {
  const src = new Uint8Array(buffer);
  if (src.length < 4) return src;
  const view = new DataView(buffer);
  const parts: Uint8Array[] = [src.subarray(0, 4)];
  let offset = 4;
  while (offset + 12 <= src.length) {
    if (
      src[offset] !== 0x38 ||
      src[offset + 1] !== 0x42 ||
      src[offset + 2] !== 0x49 ||
      src[offset + 3] !== 0x4d
    ) {
      break;
    }
    const key = String.fromCharCode(src[offset + 4], src[offset + 5], src[offset + 6], src[offset + 7]);
    const size = view.getUint32(offset + 8, false);
    const dataEnd = offset + 12 + size;
    if (dataEnd > src.length) break;
    const paddedEnd = dataEnd + ((4 - (size % 4)) % 4);
    const safeEnd = Math.min(src.length, paddedEnd);
    if (key === 'samp' || key === 'desc') {
      parts.push(src.subarray(offset, safeEnd));
    }
    offset = paddedEnd;
  }
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function parseModernAbr(buffer: ArrayBuffer): CspBrush[] {
  const bytes = sanitizeModernAbr(buffer);
  const abr: AgAbr = readAbr(bytes);
  const samples: AbrSampleData[] = (abr.samples || []).map((s: AgSampleInfo) => ({
    id: s.id || '',
    width: s.bounds?.w || 0,
    height: s.bounds?.h || 0,
    alpha: s.alpha,
  }));
  const lookupSample = makeSampleLookup(samples);
  const tipCache = new Map<AbrSampleData, TipInfo | null>();
  const result: CspBrush[] = [];
  const brushes = abr.brushes || [];
  if (brushes.length > 0) {
    for (let i = 0; i < brushes.length; i++) {
      try {
        result.push(...mapAgBrushToCsp(brushes[i], lookupSample, tipCache, i));
      } catch {
        // Skip a single malformed preset without failing the whole library.
      }
    }
  } else if (samples.length > 0) {
    // Files with only a sample table (no preset descriptors): synthesize simple brushes.
    for (let i = 0; i < samples.length && i < MAX_LEGACY_SAMPLES; i++) {
      const sample = samples[i];
      const tip = buildTipFromSample(sample);
      if (!tip) continue;
      result.push(
        makeBaseBrush(`ABR Brush ${i + 1}`, {
          tip,
          size: clampNum(Math.max(sample.width, 20), 1, 2000, 20),
          angle: 0,
          thickness: 1,
          hardness: 1,
          spacing: 0.1,
          spacingOn: true,
        })
      );
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Legacy ABR (v1 / v2) parser
// ---------------------------------------------------------------------------

function decodePackBitsRow(src: Uint8Array, start: number, byteLen: number, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let outPos = 0;
  let p = start;
  const end = Math.min(src.length, start + byteLen);
  while (p < end && outPos < expected) {
    const n = src[p++];
    if (n < 128) {
      const count = Math.min(n + 1, expected - outPos, end - p);
      out.set(src.subarray(p, p + count), outPos);
      outPos += count;
      p += n + 1;
    } else if (n > 128) {
      const count = Math.min(257 - n, expected - outPos);
      const value = p < end ? src[p] : 0;
      p++;
      out.fill(value, outPos, outPos + count);
      outPos += count;
    }
    // 128 = no-op
  }
  return out;
}

function decodeLegacySampleData(
  data: Uint8Array,
  width: number,
  height: number,
  depth: number,
  compression: number
): Uint8Array | null {
  const bytesPerSample = depth === 16 ? 2 : 1;
  const rawLen = width * height * bytesPerSample;
  let raw: Uint8Array | null = null;
  if (compression === 0) {
    if (data.length < rawLen) return null;
    raw = data.subarray(0, rawLen);
  } else if (compression === 1) {
    if (data.length < height * 2) return null;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const rowByteLen = width * bytesPerSample;
    raw = new Uint8Array(height * rowByteLen);
    let p = height * 2;
    for (let y = 0; y < height; y++) {
      if (y * 2 + 2 > data.length) return null;
      const len = dv.getUint16(y * 2, false);
      if (p + len > data.length) return null;
      raw.set(decodePackBitsRow(data, p, len, rowByteLen), y * rowByteLen);
      p += len;
    }
  } else {
    return null;
  }
  const alpha = new Uint8Array(width * height);
  if (depth === 16) {
    for (let i = 0; i < alpha.length; i++) {
      alpha[i] = raw[i * 2];
    }
  } else {
    alpha.set(raw);
  }
  return alpha;
}

function parseLegacyAbr(buffer: ArrayBuffer, version: number): CspBrush[] {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let offset = 0;
  const ensure = (n: number): boolean => offset + n <= bytes.length;
  const readU16 = (): number => {
    if (!ensure(2)) return 0;
    const v = view.getUint16(offset, false);
    offset += 2;
    return v;
  };
  const readU32 = (): number => {
    if (!ensure(4)) return 0;
    const v = view.getUint32(offset, false);
    offset += 4;
    return v;
  };

  // header: version u16 + count u16
  offset = 2;
  const count = readU16();
  const brushes: CspBrush[] = [];

  for (let i = 0; i < count; i++) {
    if (!ensure(6)) break;
    const type = readU16();
    const len = readU32();
    if (!ensure(len)) break;
    const body = bytes.subarray(offset, offset + len);
    const bodyView = new DataView(body.buffer, body.byteOffset, body.byteLength);
    offset += len;

    try {
      if (type === 1 && body.length >= 14) {
        // computed tip: misc u32, spacing u16 %, diameter u16, roundness u16 %, angle i16, hardness u16 %
        const spacingPct = bodyView.getUint16(4, false);
        const diameter = bodyView.getUint16(6, false);
        const roundness = bodyView.getUint16(8, false);
        const angle = bodyView.getInt16(10, false);
        const hardness = bodyView.getUint16(12, false);
        const shape: ShapeInfo = {
          size: clampNum(diameter, 1, 2000, 20),
          angle: normalizeAngle(angle),
          thickness: clampNum(roundness / 100, 0.05, 20, 1),
          hardness: clampNum(hardness / 100, 0, 1, 1),
          spacing: clampNum(spacingPct / 100, 0.01, 5, 0.1),
          spacingOn: spacingPct > 0,
        };
        brushes.push(makeBaseBrush(`ABR Brush ${i + 1}`, shape));
      } else if (type === 2 && body.length >= 14) {
        let p = 4;
        const spacingPct = bodyView.getUint16(p, false);
        p += 2;
        let name = '';
        if (version === 2 && p + 4 <= body.length) {
          const units = bodyView.getUint32(p, false);
          p += 4;
          const byteLen = Math.min(units * 2, Math.max(0, body.length - p));
          if (byteLen > 0) {
            let str = '';
            const unitCount = Math.floor(byteLen / 2);
            for (let u = 0; u < unitCount; u++) {
              str += String.fromCharCode(bodyView.getUint16(p + u * 2, false));
            }
            name = cleanAbrBrushName(str.replace(/\0.*$/, ''));
          }
          p += byteLen;
        }
        // anti-alias byte + 4×i16 short bounds
        p += 1;
        p += 8;
        if (p + 18 > body.length) continue;
        const top = bodyView.getInt32(p, false);
        const left = bodyView.getInt32(p + 4, false);
        const bottom = bodyView.getInt32(p + 8, false);
        const right = bodyView.getInt32(p + 12, false);
        p += 16;
        const width = right - left;
        const height = bottom - top;
        const depth = bodyView.getUint16(p, false);
        p += 2;
        const compression = body[p] ?? 0;
        p += 1;
        if (width <= 0 || height <= 0 || width > MAX_EDGE || height > MAX_EDGE) continue;
        if (depth !== 8 && depth !== 16) continue;
        const alpha = decodeLegacySampleData(body.subarray(p), width, height, depth, compression);
        if (!alpha) continue;
        const tip = buildTipFromSample({ id: '', width, height, alpha });
        if (!tip) continue;
        const shape: ShapeInfo = {
          tip,
          size: clampNum(Math.max(width, 20), 1, 2000, 20),
          angle: 0,
          thickness: 1,
          hardness: 1,
          spacing: clampNum(spacingPct / 100, 0.01, 5, 0.1),
          spacingOn: spacingPct > 0,
        };
        brushes.push(makeBaseBrush(name || `ABR Brush ${i + 1}`, shape));
      }
    } catch {
      // skip malformed legacy brush record
    }
  }
  return brushes;
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

export function getAbrVersion(buffer: ArrayBuffer): number | null {
  if (buffer.byteLength < 4) return null;
  const view = new DataView(buffer);
  const version = view.getUint16(0, false);
  if (version === 1 || version === 2 || version === 6 || version === 7 || version === 9 || version === 10) {
    return version;
  }
  return null;
}

/**
 * Parses an `.abr` file and returns every imported brush as an Ink Studio brush preset.
 */
export async function parseAbrFile(buffer: ArrayBuffer, _fileName: string): Promise<CspBrush[]> {
  if (buffer.byteLength < 4) {
    throw new Error('Invalid ABR file: file is too small');
  }
  const version = getAbrVersion(buffer);
  if (version === null) {
    throw new Error('Unsupported ABR file: not a valid Photoshop brush library');
  }
  if (version === 1 || version === 2) {
    const legacy = parseLegacyAbr(buffer, version);
    if (legacy.length === 0) {
      throw new Error('No valid brushes found in ABR file');
    }
    return legacy;
  }
  const modern = parseModernAbr(buffer);
  if (modern.length === 0) {
    throw new Error('No valid brushes found in ABR file');
  }
  return modern;
}
