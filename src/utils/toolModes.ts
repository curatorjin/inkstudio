import type { FillSettings, LiquifySettings, LineToolSettings, RetouchSettings } from '../types/editor';
import type { ShapeSettings } from './shapeEngine';
import type { GradientSettings } from './toolConfigs';

/** The tool and the setting that a tool mode command switches to. */
export type ToolModeTarget =
  | { tool: 'shape'; settings: Pick<ShapeSettings, 'shape'> }
  | { tool: 'fill'; settings: Pick<FillSettings, 'method'> }
  | { tool: 'gradient'; settings: Pick<GradientSettings, 'type'> }
  | { tool: 'retouch'; settings: Pick<RetouchSettings, 'mode'> }
  | { tool: 'liquify'; settings: Pick<LiquifySettings, 'mode'> }
  | { tool: 'edit-lines'; settings: Pick<LineToolSettings, 'mode'> };

export interface ToolModeCommand {
  id: string;
  label: string;
  /** Extra words that find the command in Search Commands */
  keywords: readonly string[];
  target: ToolModeTarget;
}

export const TOOL_MODE_DESCRIPTIONS: Record<ToolModeTarget['tool'], string> = {
  shape: 'Switch to the shape tool with this shape',
  fill: 'Switch to the fill tool in this mode',
  gradient: 'Switch to the gradient tool with this type',
  retouch: 'Switch to the retouch tool in this mode',
  liquify: 'Switch to the liquify tool in this mode',
  'edit-lines': 'Switch to the Edit Lines tool in this mode',
};

const shape = (
  value: ShapeSettings['shape'],
  label: string,
  ...keywords: string[]
): ToolModeCommand => ({
  id: `tool.shape.${value}`,
  label,
  keywords: ['shape', 'figure', ...keywords],
  target: { tool: 'shape', settings: { shape: value } },
});

const fill = (
  value: FillSettings['method'],
  label: string,
  ...keywords: string[]
): ToolModeCommand => ({
  id: `tool.fill.${value}`,
  label,
  keywords: ['fill', ...keywords],
  target: { tool: 'fill', settings: { method: value } },
});

const gradient = (
  value: GradientSettings['type'],
  label: string,
  ...keywords: string[]
): ToolModeCommand => ({
  id: `tool.gradient.${value}`,
  label,
  keywords: ['gradient', 'fade', ...keywords],
  target: { tool: 'gradient', settings: { type: value } },
});

const retouch = (
  value: RetouchSettings['mode'],
  label: string,
  ...keywords: string[]
): ToolModeCommand => ({
  id: `tool.retouch.${value}`,
  label,
  keywords: ['retouch', ...keywords],
  target: { tool: 'retouch', settings: { mode: value } },
});

const liquify = (
  value: LiquifySettings['mode'],
  label: string,
  ...keywords: string[]
): ToolModeCommand => ({
  id: `tool.liquify.${value}`,
  label,
  keywords: ['liquify', 'warp', ...keywords],
  target: { tool: 'liquify', settings: { mode: value } },
});

const lines = (value: LineToolSettings['mode'], label: string, ...keywords: string[]): ToolModeCommand => ({
  id: `tool.editLines.${value}`,
  label,
  keywords: ['line', 'vector', 'stroke', ...keywords],
  target: { tool: 'edit-lines', settings: { mode: value } },
});

/** Every shape and mode of a tool that can be picked directly. Lasso Erase is `tool.lassoErase`. */
export const TOOL_MODE_COMMANDS: readonly ToolModeCommand[] = [
  shape('line', 'Line Shape', 'straight'),
  shape('rectangle', 'Rectangle / Square Shape', 'box'),
  shape('rounded-rect', 'Rounded Rectangle Shape', 'box', 'corners'),
  shape('ellipse', 'Ellipse / Circle Shape', 'oval', 'round'),
  shape('triangle', 'Triangle Shape'),
  shape('polygon', 'Polygon Shape', 'hexagon', 'pentagon'),
  shape('star', 'Star Shape'),
  shape('arrow', 'Arrow Shape', 'pointer'),
  fill('refer-all', 'Bucket: All Visible Layers', 'paint bucket', 'flood'),
  fill('refer-active', 'Bucket: Active Layer', 'paint bucket', 'flood'),
  fill('refer-reference', 'Bucket: Reference Layer', 'paint bucket', 'flood'),
  fill('enclose-and-fill', 'Enclose and Fill', 'smart', 'intelligent', 'lasso', 'line art'),
  fill('paint-unfilled', 'Paint Unfilled Area', 'smart', 'intelligent', 'gaps', 'corners'),
  fill('lasso', 'Lasso Fill', 'freehand'),
  gradient('linear', 'Linear Gradient'),
  gradient('radial', 'Radial Gradient', 'circle'),
  gradient('conical', 'Conical Gradient', 'angle'),
  gradient('diamond', 'Diamond Gradient'),
  gradient('mesh', 'Mesh Gradient Tool', 'mesh', 'warp', 'nodes', 'color blend'),
  retouch('smudge', 'Smudge Tool', 'blend', 'finger', 'smear'),
  retouch('blur', 'Blur Tool', 'soften', 'smooth'),
  retouch('dodge', 'Dodge Tool', 'lighten', 'brighten', 'highlight'),
  retouch('burn', 'Burn Tool', 'darken', 'shadow'),
  retouch('sponge', 'Sponge Tool', 'saturate', 'desaturate'),
  retouch('clone-stamp', 'Clone Stamp Tool', 'stamp', 'duplicate', 'copy'),
  retouch('heal', 'Healing Brush Tool', 'repair', 'spot', 'blemish'),
  liquify('push', 'Liquify: Push', 'forward'),
  liquify('expand', 'Liquify: Expand', 'bloat'),
  liquify('pinch', 'Liquify: Pinch', 'pucker', 'shrink'),
  liquify('push-left', 'Liquify: Push Left'),
  liquify('push-right', 'Liquify: Push Right'),
  liquify('twirl-cw', 'Liquify: Twirl Clockwise', 'rotate'),
  liquify('twirl-ccw', 'Liquify: Twirl Counterclockwise', 'rotate'),
  liquify('reconstruct', 'Liquify: Reconstruct', 'restore', 'undo'),
  lines('points', 'Edit Lines: Points', 'nodes', 'control', 'anchor'),
  lines('bend', 'Edit Lines: Bend', 'pinch', 'shape'),
  lines('thickness', 'Edit Lines: Thickness', 'width'),
  lines('opacity', 'Edit Lines: Opacity', 'transparent'),
  lines('smooth', 'Edit Lines: Smooth', 'straighten'),
];
