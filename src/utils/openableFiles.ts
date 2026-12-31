/**
 * File types that can be opened, in one place: for open dialogs, file inputs, and drops.
 * The desktop side has its own lists in `file_open.rs`, `save_dialog.rs`, and `lib.rs`.
 */
import { PALETTE_EXTENSIONS } from './paletteFormats';

const PICTURES = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.svg', '.tif', '.tiff', '.heic', '.heif', '.hif', '.avif'];

/** Layered files of other programs that the engine reads with `src-tauri/src/import` */
export const FOREIGN_DOCUMENT_EXTENSIONS = ['.kra', '.krz', '.ora', '.procreate', '.sai', '.sai2', '.xcf'] as const;

const BRUSHES = [
  '.inkb', '.sut', '.sutg', '.abr', '.tpl', '.kpp', '.bundle', '.gbr', '.gih', '.brush', '.brushset', '.mokobrushes', '.myb',
];

export const POSE_EXTENSIONS = ['.bvh', '.jsmp'] as const;

export function isPoseFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return POSE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** For the 3D stage: models and poses for the figure on it */
export const STAGE_FILE_ACCEPT = ['.glb', '.gltf', '.obj', '.fbx', ...POSE_EXTENSIONS].join(',');

const GROUPS = [
  { name: 'Ink Studio Project', extensions: ['.ink'] },
  { name: 'Comic Project', extensions: ['.inkproj'] },
  { name: 'Photoshop Document', extensions: ['.psd', '.psb'] },
  { name: 'Clip Studio Paint', extensions: ['.clip', '.csp', '.lip', '.cmc'] },
  { name: 'Krita, Procreate, SAI, GIMP, OpenRaster', extensions: [...FOREIGN_DOCUMENT_EXTENSIONS] },
  { name: 'Images', extensions: PICTURES },
  { name: 'Brushes & Color Sets', extensions: [...BRUSHES, '.cls', ...PALETTE_EXTENSIONS] },
  { name: '3D Models & Poses', extensions: ['.glb', '.gltf', '.obj', '.fbx', ...POSE_EXTENSIONS] },
];

const ALL = [...new Set([...GROUPS.flatMap((g) => g.extensions), '.sora'])];

export function isOpenableFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return ALL.some((ext) => lower.endsWith(ext));
}

/** For the open dialog of the desktop app, which wants extensions without the dot */
export const OPEN_FILE_DIALOG_FILTERS = [{ name: 'Ink Studio & Image Files', extensions: ALL }, ...GROUPS].map(
  ({ name, extensions }) => ({ name, extensions: extensions.map((ext) => ext.slice(1)) })
);

/** Comic projects are folders with paths, a browser can't open them. */
const IN_BROWSER = ALL.filter((ext) => ext !== '.inkproj' && ext !== '.cmc');

export const OPEN_FILE_PICKER_TYPES = [
  { description: 'Ink Studio & Image Files', accept: { 'application/octet-stream': IN_BROWSER } },
];

export const OPEN_FILE_ACCEPT = IN_BROWSER.join(',');

/** Files that can become one layer of an open picture */
export const LAYER_FILE_ACCEPT = [...PICTURES, '.ico', ...FOREIGN_DOCUMENT_EXTENSIONS, 'image/*'].join(',');
