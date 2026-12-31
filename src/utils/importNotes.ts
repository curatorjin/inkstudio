import type { ImportNote } from '../types/editor';
import { t, tMessage } from '../i18n';

const list = (names: string[]) => names.map((n) => `“${n}”`).join(', ');

/** What a kind of loss means, in a sentence. `null` for codes of a newer engine. */
function describe({ code, detail }: ImportNote): string | null {
  const name = detail ?? '';
  switch (code) {
    case 'blend-mode':
      return t('Ink Studio has no “{name}” blending mode, the closest one is used', { name });
    case 'cropped':
      return t('Parts outside the canvas were cut off');
    case 'unreadable-layer':
      return t('Could not be read and is empty');
    case 'unreadable-mask':
      return t('A mask could not be read and was left out');
    case 'channels-off':
      return t('Turned-off color channels are shown again');
    case 'layer-effects':
      return t('Layer effects were left out');
    case 'vector-flattened':
      return t('Vector shapes became pixels');
    case 'text-flattened':
      return t('Text became pixels and can no longer be edited as text');
    case 'clone-flattened':
      return t('The clone layer became an ordinary copy');
    case 'clone-missing':
      return t('The layer it copies was not found');
    case 'adjustment-missing':
      return t('Ink Studio has no “{name}” filter, it was left out', { name });
    case 'adjustment-near':
      return t('The “{name}” filter can look a little different', { name });
    case 'fill-missing':
      return t('Ink Studio has no “{name}” fill, the layer is empty', { name });
    case 'linked-file':
      return t('The picture is a separate file and was not loaded');
    case 'reference-images':
      return t('Reference images were left out');
    case 'transform-mask':
      return t('A transform mask was left out, the layer is shown as it was before it');
    case 'colorize-mask':
      return t('A colorize mask was left out');
    case 'animated-property':
      return t('Animated opacity or position keeps only its first value');
    case 'frames-left-out':
      return t('The file has more frames than Ink Studio can open, the last ones were left out');
    case 'other-images':
      return t('The file holds more pictures, only the main one was opened');
    case 'tiff-first-page':
      return t('Only the first page was opened');
    case 'damaged-part':
      return t('Part of the file is damaged and was left out');
    case 'pages-as-layers':
      return t('Pages were opened as layers');
    case 'model-3d':
      return t('The 3D model was left out, only its painted layers were opened');
    case 'animation-groups':
      return t('An animation with groups cannot be put on the timeline, the frames were opened as layers');
    case 'channels-left-out':
      return t('Extra channels and saved selections were left out');
    case 'floating-selection':
      return t('A floating selection became a layer');
    case 'composite-mode':
      return t('An unusual way of mixing layers was replaced with the ordinary one');
    case 'linework-missing':
      return t('Linework of SAI 1 cannot be read, the layer is empty');
    case 'rulers':
      return t('Rulers were left out');
    default:
      return null;
  }
}

/** Lines for the dialog after opening. Empty when nothing was lost. */
export function describeImportNotes(notes: readonly ImportNote[] | null | undefined): string[] {
  return (notes ?? []).flatMap((note) => {
    const text = describe(note);
    if (!text) return [];
    const layers = note.layers ?? [];
    if (layers.length === 0) return [`• ${text}`];
    const more = note.count - layers.length;
    const names = more > 0 ? t('{names} and {count} more', { names: list(layers), count: more }) : list(layers);
    return [`• ${text}: ${names}`];
  });
}

/** Reasons the engine gives for not opening a file */
const OPEN_ERROR_TEMPLATES: readonly string[] = [
  'The canvas is too large: {w}×{h} px. Ink Studio opens up to {max} px on a side.',
  "This is not a real .{ext} file, or it is damaged. Its contents don't match the format.",
  'This version of the GIMP format is not supported: {version}',
  'This kind of TIFF is not supported: {kind}',
  'This kind of photo is not supported: {kind}',
];

export function localizeOpenError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return message ? tMessage(message, OPEN_ERROR_TEMPLATES) : t('Unsupported or corrupted file.');
}
