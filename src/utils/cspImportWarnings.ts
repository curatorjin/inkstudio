import { tMessage } from '../i18n';

/**
 * Notices attached to an imported Clip Studio Paint brush. They are stored with the brush in
 * English and translated when shown, so they follow a later change of the UI language.
 */
export const CSP_IMPORT_WARNINGS = {
  unsupportedCategory:
    'Unsupported CSP non-brush sub-tool detected ({category}): imported with fallback brush parameters.',
  missingPaperTexture:
    'Missing external paper texture material ({materials}): not embedded in MaterialFile; paper grain disabled.',
  missingBrushTip:
    'Missing external brush tip material ({materials}): not embedded in MaterialFile; using procedural tip fallback.',
  missingDualTip:
    'Missing external dual brush tip material ({materials}): not embedded in MaterialFile; using procedural fallback.',
} as const;

/** The same for Photoshop brushes. */
export const ABR_IMPORT_WARNINGS = {
  missingTip: 'The brush tip of "{name}" is not in the file, a round tip is used instead.',
  missingPattern: 'The texture "{name}" is not in the file, so this brush paints without it.',
  physicalTip: 'Photoshop bends or wears down this tip while painting. Here it keeps one shape.',
} as const;

/** The same for Krita brushes. */
export const KRITA_IMPORT_WARNINGS = {
  missingTip: 'The brush tip "{name}" is not in the file, a round tip is used instead.',
  missingPattern: 'The texture "{name}" is not in the file, so this brush paints without it.',
  textTip: 'Text tips cannot be imported, a round tip is used instead.',
  blendMode: 'The blend mode "{name}" does not exist here, the brush paints in the normal one.',
  patternColor: 'This brush takes its color from a pattern. Here it paints with the main color.',
  otherEngine: '"{name}" uses the Krita engine "{engine}", which cannot be imported.',
  damaged: '"{name}" is damaged and was skipped.',
} as const;

/** The same for Procreate brushes. */
export const PROCREATE_IMPORT_WARNINGS = {
  missingTip: 'The tip "{name}" belongs to Procreate and is not in the file, a round tip is used instead.',
  missingGrain: 'The grain "{name}" belongs to Procreate and is not in the file, so this brush paints without it.',
  material: 'Metallic and rough 3D paint has no counterpart here. The brush paints with plain color.',
  luminance: 'Luminance blending does not exist here, the brush blends colors in the usual way.',
  wet: 'Procreate mixes wet paint in its own way. Here the mixing is close, not the same.',
  damaged: '"{name}" is damaged and was skipped.',
} as const;

/** The same for MyPaint brushes. */
export const MYPAINT_IMPORT_WARNINGS = {
  damaged: '"{name}" is damaged or is not a MyPaint brush.',
} as const;

const TEMPLATES = [
  ...Object.values(CSP_IMPORT_WARNINGS),
  ...Object.values(ABR_IMPORT_WARNINGS),
  ...Object.values(KRITA_IMPORT_WARNINGS),
  ...Object.values(PROCREATE_IMPORT_WARNINGS),
];

export function localizeCspImportWarning(warning: string): string {
  return tMessage(warning, TEMPLATES);
}
