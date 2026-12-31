import { interpolate, t } from '../i18n';
import { CspBrush, DEFAULT_BRUSH_DYNAMICS } from '../types/editor';
import type { MyPaintBrushSpec, MyPaintSetting } from '../types/mypaintBrush';
import { MYPAINT_IMPORT_WARNINGS } from './cspImportWarnings';
import { sanitizeMyPaintSpec } from './mypaintSpec';

/**
 * MyPaint brushes (`.myb`). Version 3 is JSON, the older ones are lines of text like
 * `opaque 0.86 | pressure (0.0 -0.86), (1.0 0.0)`.
 */
export const isMyPaintFileName = (name: string): boolean => /\.myb$/i.test(name);

export interface MyPaintBrushGroup {
  groupName: string;
  brushes: CspBrush[];
  skippedCount: number;
  notes: string[];
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type RawSettings = Record<string, { base: unknown; inputs: Record<string, unknown> }>;

/** Settings of old files that have another name now, and what their numbers are multiplied by. */
const RENAMED: Record<string, [name: string, scale: number]> = {
  color_hue: ['change_color_h', 64 / 360],
  color_saturation: ['change_color_hsv_s', 128 / 256],
  color_value: ['change_color_v', 128 / 256],
  speed_slowness: ['speed1_slowness', 1],
  change_color_s: ['change_color_hsv_s', 1],
  stroke_treshold: ['stroke_threshold', 1],
};

function readPoints(text: string, version: number): Array<[number, number]> {
  const numbers = (text.match(/-?\d+(\.\d*)?(e[-+]?\d+)?/gi) ?? []).map(Number);
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    // The first version leaves the starting point out and pads the list with zeros.
    if (version <= 1 && numbers[i] === 0) break;
    pairs.push([numbers[i], numbers[i + 1]]);
  }
  return version <= 1 ? [[0, 0], ...pairs] : pairs;
}

function readOldText(text: string): RawSettings | null {
  const out: RawSettings = {};
  let version = 1;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const space = line.search(/\s/);
    if (!line || line.startsWith('#') || space < 0) continue;
    const key = line.slice(0, space);
    if (key === 'version') {
      version = Number(line.slice(space));
      if (version !== 1 && version !== 2) return null;
      continue;
    }
    const [name, scale] = RENAMED[key] ?? [key, 1];
    const [base, ...curves] = line.slice(space).split('|');
    const value = Number(base.trim());
    // Names, colors and other text
    if (!base.trim() || !Number.isFinite(value)) continue;
    const inputs: Record<string, unknown> = {};
    for (const part of curves) {
      const [, input, points] = /^\s*(\w+)\s+(.*)$/.exec(part) ?? [];
      if (input) inputs[input] = readPoints(points, version).map(([x, y]) => [x, y * scale]);
    }
    out[name] = { base: value * scale, inputs };
  }
  return out;
}

function readJson(text: string): RawSettings | null {
  const file = JSON.parse(text) as { version?: unknown; settings?: unknown } | null;
  if (!file || typeof file !== 'object' || typeof file.settings !== 'object' || !file.settings) return null;
  if (typeof file.version === 'number' && file.version !== 3) return null;
  return Object.fromEntries(
    Object.entries(file.settings as Record<string, { base_value?: unknown; inputs?: unknown } | null>).map(
      ([name, s]) => [name, { base: s?.base_value, inputs: (s?.inputs ?? {}) as Record<string, unknown> }]
    )
  );
}

function readSpec(bytes: Uint8Array): MyPaintBrushSpec | undefined {
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').trimStart();
  const settings = text.startsWith('{') ? readJson(text) : readOldText(text);
  const spec = sanitizeMyPaintSpec({ settings });
  // Every MyPaint brush has a size.
  return spec?.settings.radius_logarithmic ? spec : undefined;
}

function brushOf(name: string, spec: MyPaintBrushSpec): CspBrush {
  const of = (key: string): MyPaintSetting | undefined => spec.settings[key];
  const base = (key: string, fallback: number): number => of(key)?.base ?? fallback;
  const inputs = Object.values(spec.settings).flatMap((s) => Object.keys(s.inputs));
  return {
    id: `csp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    name,
    badge: 'MYPAINT',
    desc: 'MyPaint Brush',
    isColorTip: false,
    isDualToneTip: false,
    size: clamp(2 * Math.exp(base('radius_logarithmic', 2)), 1, 2000),
    minSizeFactor: 0,
    opacity: clamp(base('opaque', 1), 0.01, 1),
    flow: 1,
    spacing: 0.1,
    hardness: clamp(base('hardness', 0.8), 0, 1),
    thickness: 1,
    angle: 0,
    antiAlias: 2,
    usePressure: inputs.includes('pressure'),
    useTilt: inputs.some((i) => i.startsWith('tilt_')),
    smoothing: true,
    // The brush carries its own smoothing.
    stabilization: 0,
    sharpCorners: true,
    colorMixing: false,
    perceptualMixing: false,
    dynamics: { ...DEFAULT_BRUSH_DYNAMICS },
    mypaint: spec,
    importedAt: Date.now(),
    importSource: `mypaint:${name}`,
  };
}

/** `2B_pencil#1.myb` → `2B pencil#1` */
const nameOf = (fileName: string): string =>
  (fileName.split(/[\\/]/).pop() ?? '').replace(/\.myb$/i, '').replace(/_/g, ' ').trim() || 'MyPaint';

/** Reads MyPaint brushes picked at once. A file holds one brush. */
export function parseMyPaintFiles(files: Array<{ name: string; bytes: Uint8Array }>): MyPaintBrushGroup[] {
  const group: MyPaintBrushGroup = { groupName: 'MyPaint', brushes: [], skippedCount: 0, notes: [] };
  for (const file of files) {
    let spec: MyPaintBrushSpec | undefined;
    try {
      spec = readSpec(file.bytes);
    } catch (error) {
      console.warn('[mypaint]', error);
    }
    const name = nameOf(file.name);
    if (spec) group.brushes.push(brushOf(name, spec));
    else {
      group.skippedCount++;
      group.notes.push(interpolate(t(MYPAINT_IMPORT_WARNINGS.damaged), { name }));
    }
  }
  return [group];
}
