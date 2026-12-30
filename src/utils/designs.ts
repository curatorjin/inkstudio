import {
  AppearanceConfig,
  DEFAULT_APPEARANCE_CONFIG,
  DesignId,
  createOldDesign,
  createSimplifiedDesign,
  sanitizeAppearanceConfig,
} from '../types/appearance';
import { safeLocalStorageGetItem, safeLocalStorageSetItem } from './safeStorage';

const storageKey = (design: DesignId) => `ink_studio_design_${design}`;

function loadDesign(design: DesignId): AppearanceConfig | null {
  const raw = safeLocalStorageGetItem(storageKey(design));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return sanitizeAppearanceConfig({ ...parsed, design });
  } catch {
    return null;
  }
}

function createDesign(design: DesignId, current: AppearanceConfig): AppearanceConfig {
  switch (design) {
    case 'old':
      return createOldDesign(current);
    case 'simplified':
      return createSimplifiedDesign(current);
    case 'modern':
      return { ...DEFAULT_APPEARANCE_CONFIG };
  }
}

/**
 * Switches the whole design. The look of the design that is left is kept, so coming back to it
 * brings back the colors, icons and font it had.
 */
export function switchDesign(current: AppearanceConfig, design: DesignId): AppearanceConfig {
  if (design === current.design) return current;
  safeLocalStorageSetItem(storageKey(current.design), JSON.stringify(current), 'design look');
  return loadDesign(design) ?? createDesign(design, current);
}
