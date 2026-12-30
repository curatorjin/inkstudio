/** Size of the interface icons in percent, on top of the interface scale. */
export const MIN_ICON_SCALE = 100;
export const MAX_ICON_SCALE = 150;
export const DEFAULT_ICON_SCALE = 100;
export const ICON_SCALE_STEP = 5;

export function clampIconScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_ICON_SCALE;
  return Math.max(MIN_ICON_SCALE, Math.min(MAX_ICON_SCALE, Math.round(value)));
}

/** The rule that uses this is in index.css. */
export function applyIconScale(percent: number): void {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  if (!root?.style?.setProperty) return;
  const scale = clampIconScale(percent);
  if (scale === DEFAULT_ICON_SCALE) {
    root.removeAttribute('data-icon-scale');
    root.style.removeProperty('--ui-icon-scale');
  } else {
    root.setAttribute('data-icon-scale', String(scale));
    root.style.setProperty('--ui-icon-scale', String(scale / 100));
  }
}
