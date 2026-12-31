import type { MyPaintBrushSpec, MyPaintSetting } from '../types/mypaintBrush';

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_SETTINGS = 128;
const MAX_POINTS = 64;
const LIMIT = 1e6;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const within = (v: number): number => Math.max(-LIMIT, Math.min(LIMIT, v));

/** Points from left to right, `null` if they do not make a curve. */
function curve(value: unknown): Array<[number, number]> | null {
  if (!Array.isArray(value)) return null;
  const points = value
    .slice(0, MAX_POINTS)
    .filter((p): p is [number, number] => Array.isArray(p) && isNumber(p[0]) && isNumber(p[1]))
    .map(([x, y]): [number, number] => [within(x), within(y)])
    .sort((a, b) => a[0] - b[0]);
  return points.length >= 2 ? points : null;
}

function setting(value: unknown): MyPaintSetting | null {
  if (!isRecord(value) || !isNumber(value.base)) return null;
  const inputs: MyPaintSetting['inputs'] = {};
  for (const [name, points] of Object.entries(isRecord(value.inputs) ? value.inputs : {}).slice(0, MAX_SETTINGS)) {
    const clean = NAME_RE.test(name) && curve(points);
    // A curve that adds nothing only costs time.
    if (clean && clean.some(([, y]) => y !== 0)) inputs[name] = clean;
  }
  return { base: within(value.base), inputs };
}

/** MyPaint settings read from a brush file: known shapes and finite numbers only. */
export function sanitizeMyPaintSpec(value: unknown): MyPaintBrushSpec | undefined {
  if (!isRecord(value) || !isRecord(value.settings)) return undefined;
  const settings: MyPaintBrushSpec['settings'] = {};
  for (const [name, raw] of Object.entries(value.settings).slice(0, MAX_SETTINGS)) {
    const clean = NAME_RE.test(name) && setting(raw);
    if (clean) settings[name] = clean;
  }
  return Object.keys(settings).length > 0 ? { settings } : undefined;
}
