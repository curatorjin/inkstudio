import { hexToRgb } from './colorUtils';
import { oklchToLinearRgbRaw, rgbToHex, rgbToOklch } from './themeEngine';

/**
 * A color on the OKLCH disc: perceived lightness, hue in degrees, and saturation as the share of
 * the strongest chroma that sRGB can show for this lightness and hue.
 */
export interface OklchDiscColor {
  l: number;
  s: number;
  h: number;
}

/** Turns the disc so that yellow is on top and blue at the bottom. */
const DISC_HUE_OFFSET = -187;
const MAX_SRGB_CHROMA = 0.33;
/** Below this chroma a color is gray and its hue is only rounding noise. */
const GRAY_CHROMA = 0.002;
const HUE_BINS = 720;

function clamp01(value: number): number {
  return value > 0 ? Math.min(1, value) : 0;
}

function normalizeHue(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** The strongest chroma that sRGB can show for a lightness and hue. */
export function maxSrgbChroma(l: number, h: number): number {
  if (l <= 0 || l >= 1) return 0;
  // The way from gray to pure blue leaves sRGB by up to 0.0007 before it gets there. Without this
  // room the search would stop early, and blue could not be picked.
  const slack = Math.min(0.001, 0.01 * l * l * l);
  let low = 0;
  let high = MAX_SRGB_CHROMA;
  for (let i = 0; i < 14; i += 1) {
    const mid = (low + high) / 2;
    const { r, g, b } = oklchToLinearRgbRaw(l, mid, h);
    if (Math.min(r, g, b) >= -slack && Math.max(r, g, b) <= 1 + slack) low = mid;
    else high = mid;
  }
  return low;
}

function linearToSrgbByte(linear: number): number {
  const c = clamp01(linear);
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
}

export function discColorToHex({ l, s, h }: OklchDiscColor): string {
  const { r, g, b } = oklchToLinearRgbRaw(l, s * maxSrgbChroma(l, h), h);
  return rgbToHex({ r: linearToSrgbByte(r), g: linearToSrgbByte(g), b: linearToSrgbByte(b) });
}

/** Grays have no hue and black and white no saturation either, so those are kept from `previous`. */
export function hexToDiscColor(hex: string, previous?: OklchDiscColor): OklchDiscColor {
  const { l, c, h } = rgbToOklch(hexToRgb(hex));
  if (l < 0.001 || l > 0.999) return { l: Math.round(l), s: previous?.s ?? 0, h: previous?.h ?? 0 };
  if (c < GRAY_CHROMA) return { l, s: 0, h: previous?.h ?? 0 };
  const limit = maxSrgbChroma(l, h);
  return { l, s: limit > 0 ? clamp01(c / limit) : 0, h };
}

/** Hue and saturation under a point of the disc. The exact center has no hue, so it keeps the current one. */
export function sampleDisc(
  dx: number,
  dy: number,
  radius: number,
  currentHue: number,
  snap15 = false
): { h: number; s: number } {
  const dist = Math.hypot(dx, dy);
  if (dist < 0.5) return { h: currentHue, s: 0 };
  const hue = normalizeHue((Math.atan2(dy, dx) * 180) / Math.PI - DISC_HUE_OFFSET);
  return { h: snap15 ? (Math.round(hue / 15) * 15) % 360 : hue, s: Math.min(1, dist / radius) };
}

/** Where a hue and saturation are on the disc, from its center. */
export function locateOnDisc(h: number, s: number, radius: number): { x: number; y: number } {
  const angle = ((h + DISC_HUE_OFFSET) * Math.PI) / 180;
  return { x: Math.cos(angle) * s * radius, y: Math.sin(angle) * s * radius };
}

/** Linear light to sRGB bytes, so the disc can be repainted while the lightness is dragged. */
const SRGB_BYTES = Uint8ClampedArray.from({ length: 4097 }, (_, i) =>
  linearToSrgbByte(i / 4096)
);

/** Fills square RGBA pixels with the disc at one lightness. The corners outside the disc get its edge colors. */
export function paintDiscPixels(data: Uint8ClampedArray, size: number, l: number): void {
  const limits = new Float32Array(HUE_BINS + 1);
  for (let i = 0; i <= HUE_BINS; i += 1) limits[i] = maxSrgbChroma(l, (i * 360) / HUE_BINS);

  const radius = size / 2;
  let offset = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const { h, s } = sampleDisc(x + 0.5 - radius, y + 0.5 - radius, radius, 0);
      const bin = (h * HUE_BINS) / 360;
      const at = Math.min(HUE_BINS - 1, Math.floor(bin));
      const limit = limits[at] + (limits[at + 1] - limits[at]) * (bin - at);
      const { r, g, b } = oklchToLinearRgbRaw(l, s * limit, h);
      data[offset] = SRGB_BYTES[Math.round(clamp01(r) * 4096)];
      data[offset + 1] = SRGB_BYTES[Math.round(clamp01(g) * 4096)];
      data[offset + 2] = SRGB_BYTES[Math.round(clamp01(b) * 4096)];
      data[offset + 3] = 255;
      offset += 4;
    }
  }
}
