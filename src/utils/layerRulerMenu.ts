import { CanvasDimensions, LayerItem, MenuItem } from '../types/editor';
import { LayerRuler, LayerRulerKind } from '../types/perspective';
import { MAX_LAYER_RULERS, createLayerRuler, getSymmetry } from './layerRulers';

const SYMMETRY_LINES = [2, 3, 4, 5, 6, 8, 10, 12, 16];

/** Menu items that change the rulers of the active layer. */
export function layerRulerMenuItems(
  layer: LayerItem | undefined,
  dimensions: CanvasDimensions,
  changeRulers: (layerId: string, change: (rulers: LayerRuler[]) => LayerRuler[]) => void,
  t: (text: string) => string,
  isLocked = false
): MenuItem[] {
  if (!layer) return [];
  const rulers = layer.rulers ?? [];
  const hasNone = isLocked || rulers.length === 0;
  const add = (id: string, label: string, kind: LayerRulerKind, angle = 0): MenuItem => ({
    id: `ruler-layer-add-${id}`,
    label,
    disabled: isLocked || rulers.length >= MAX_LAYER_RULERS,
    onClick: () => {
      const ruler = createLayerRuler(kind, dimensions, angle);
      changeRulers(layer.id, (prev) => [...prev, ruler]);
    },
  });
  const set = (id: string, label: string, patch: Partial<LayerRuler>, checked: boolean): MenuItem => ({
    id: `ruler-layer-${id}`,
    label,
    checked,
    disabled: hasNone,
    onClick: () => changeRulers(layer.id, (prev) => prev.map((r) => ({ ...r, ...patch }))),
  });
  const toggle = (id: string, label: string, key: 'visible' | 'snapEnabled' | 'locked') => {
    const isOn = rulers.some((r) => r[key]);
    return set(id, label, { [key]: !isOn }, isOn);
  };
  const scope = (value: LayerRuler['scope'], label: string) =>
    set(`scope-${value}`, label, { scope: value }, rulers.some((r) => r.scope === value));
  const divider = (id: string): MenuItem => ({
    id: `ruler-layer-div-${id}`,
    label: '',
    divider: true,
  });
  return [
    add('radial', t('Add Radial Ruler'), 'radial'),
    add('parallel', t('Add Parallel Ruler'), 'parallel'),
    add('concentric', t('Add Concentric Ruler'), 'concentric'),
    add('guide-horizontal', t('Add Horizontal Guide'), 'guide'),
    add('guide-vertical', t('Add Vertical Guide'), 'guide', 90),
    divider('state'),
    toggle('visible', t('Show Rulers of Layer'), 'visible'),
    toggle('snap', t('Snap to Rulers of Layer'), 'snapEnabled'),
    toggle('lock', t('Lock Rulers of Layer'), 'locked'),
    divider('scope'),
    scope('layer', t('Use on This Layer')),
    scope('folder', t('Use in the Same Folder')),
    scope('all', t('Use on All Layers')),
    divider('remove'),
    {
      id: 'ruler-layer-remove',
      label: t('Remove Rulers of Layer'),
      danger: true,
      disabled: hasNone,
      onClick: () => changeRulers(layer.id, () => []),
    },
  ];
}

/** Menu items for the symmetry ruler of the active layer. The items above switch it off and on too. */
export function layerSymmetryMenuItems(
  layer: LayerItem | undefined,
  dimensions: CanvasDimensions,
  changeRulers: (layerId: string, change: (rulers: LayerRuler[]) => LayerRuler[]) => void,
  t: (text: string, params?: Record<string, string | number>) => string,
  isLocked = false
): MenuItem[] {
  if (!layer) return [];
  const rulers = layer.rulers ?? [];
  const ruler = rulers.find((r) => r.kind === 'symmetry');
  const current = ruler && getSymmetry(ruler);
  const change = (patch: Partial<LayerRuler>) =>
    changeRulers(layer.id, (prev) =>
      prev.map((r) => (r.kind === 'symmetry' ? { ...r, ...patch } : r))
    );
  // A layer has one symmetry ruler, so another kind changes the one that is there
  const mode = (id: string, label: string, angle: number, lines: number, mirror: boolean): MenuItem => ({
    id: `ruler-layer-symmetry-${id}`,
    label,
    disabled: isLocked || (!ruler && rulers.length >= MAX_LAYER_RULERS),
    onClick: () => {
      if (ruler) {
        change({ angle, lines, mirror, visible: true, snapEnabled: true });
        return;
      }
      const added = { ...createLayerRuler('symmetry', dimensions, angle), lines, mirror };
      changeRulers(layer.id, (prev) => [...prev, added]);
    },
  });
  return [
    mode('vertical', t('Vertical'), 90, 2, true),
    mode('horizontal', t('Horizontal'), 0, 2, true),
    mode('quadrant', t('Quadrant'), 90, 4, true),
    mode('radial', t('Radial'), 90, 6, false),
    mode('kaleidoscope', t('Kaleidoscope'), 90, 12, true),
    { id: 'ruler-layer-symmetry-div-lines', label: '', divider: true },
    ...SYMMETRY_LINES.map((lines) => ({
      id: `ruler-layer-symmetry-lines-${lines}`,
      label: t('{count} Lines', { count: lines }),
      checked: current?.lines === lines,
      disabled: isLocked || !current,
      onClick: () => change({ lines }),
    })),
    { id: 'ruler-layer-symmetry-div-mirror', label: '', divider: true },
    {
      id: 'ruler-layer-symmetry-mirror',
      label: t('Mirror at the Lines'),
      checked: Boolean(current?.isMirrored),
      // An odd number of lines has nothing opposite to mirror
      disabled: isLocked || !current || current.lines % 2 === 1,
      onClick: () => change({ mirror: !current?.isMirrored }),
    },
    {
      id: 'ruler-layer-symmetry-remove',
      label: t('Remove Symmetry Ruler of Layer'),
      danger: true,
      disabled: isLocked || !current,
      onClick: () => changeRulers(layer.id, (prev) => prev.filter((r) => r.kind !== 'symmetry')),
    },
  ];
}
