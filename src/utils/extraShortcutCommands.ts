import type { MenuItem, MenuSection } from '../types/editor';
import type { AutoAction, AutoActionSet } from './autoActionEngine';
import {
  AUTO_ACTION_COMMAND_PREFIX,
  CommandDefinition,
  MENU_COMMAND_PREFIX,
} from './shortcutManager';
import { t, td } from '../i18n';

/** Menu items that run a command of the shortcut list. All other items get a command of their own. */
export const MENU_ITEM_TO_SHORTCUT_ID: Record<string, string> = {
  'file-new': 'file.new',
  'file-open': 'file.open',
  'file-save': 'file.save',
  'file-save-incremental': 'file.saveIncremental',
  'file-save-as': 'file.saveAs',
  'edit-undo': 'edit.undo',
  'edit-redo': 'edit.redo',
  'edit-cut': 'edit.cut',
  'edit-copy': 'edit.copy',
  'edit-paste': 'edit.paste',
  'edit-move-selection-layer': 'edit.moveSelectionToNewLayer',
  'edit-delete': 'edit.delete',
  'edit-clear-layer': 'layer.clear',
  'edit-transform': 'edit.transform',
  'edit-puppet-warp': 'edit.puppetWarp',
  'edit-cage-transform': 'edit.cageTransform',
  'edit-deselect': 'edit.deselect',
  'edit-tonal-hue-saturation': 'edit.hueSaturation',
  'edit-tonal-reverse-gradient': 'edit.invertColors',
  'edit-settings': 'app.preferences',
  'select-all': 'edit.selectAll',
  'select-deselect': 'edit.deselect',
  'select-invert': 'edit.invertSelection',
  'select-outline': 'view.selectionOutline',
  'select-cut': 'edit.cut',
  'select-copy': 'edit.copy',
  'select-move-to-layer': 'edit.moveSelectionToNewLayer',
  'select-delete': 'edit.delete',
  'select-transform': 'edit.transform',
  'layer-new-raster': 'layer.newRaster',
  'layer-new-vector': 'layer.newVector',
  'layer-duplicate': 'layer.duplicate',
  'layer-delete': 'layer.delete',
  'view-zoom-in': 'view.zoomIn',
  'view-zoom-out': 'view.zoomOut',
  'view-reset-zoom': 'view.resetZoom',
  'view-zoom-100': 'view.zoomActualSize',
  'view-reset-rotation': 'view.resetRotation',
  'view-flip-horizontal': 'view.flipHorizontal',
  'view-flip-vertical': 'view.flipVertical',
  'view-value-check': 'view.valueCheck',
  'view-nav-mode-split': 'view.navigatorValueMode',
  'view-straight-ruler': 'view.straightRuler',
  'view-toggle-ruler': 'view.perspectiveRuler',
  'view-toggle-snap': 'view.perspectiveSnap',
  'view-proof-colors': 'view.softProof',
  'view-gamut-warning': 'view.gamutWarning',
  'ruler-toggle-visibility': 'view.perspectiveRuler',
  'ruler-toggle-snap': 'view.perspectiveSnap',
  'anim-toggle-timeline': 'anim.toggleTimeline',
  'anim-new-cel': 'anim.addCel',
  'window-toggle-palettes': 'view.togglePalettes',
  'window-toggle-quick-brushes': 'view.toggleQuickBrushPanel',
  'edit-touch-settings': 'app.touchSettings',
  'edit-search-commands': 'app.searchCommands',
  'edit-flip-layer-h': 'edit.flipLayerHorizontal',
  'edit-flip-layer-v': 'edit.flipLayerVertical',
  'edit-rotate-layer-cw': 'edit.rotateLayerCw',
  'edit-rotate-layer-ccw': 'edit.rotateLayerCcw',
  'edit-fill-sel': 'edit.fill',
  'edit-crop-to-selection': 'edit.cropToSelection',
  'select-crop': 'edit.cropToSelection',
  'select-layer-pixels': 'layer.selectPixels',
  'layer-merge-down': 'layer.mergeDown',
  'layer-merge-visible-new': 'layer.mergeVisibleToNew',
  'layer-select-above': 'layer.selectAbove',
  'layer-select-below': 'layer.selectBelow',
  'layer-move-up': 'layer.moveUp',
  'layer-move-down': 'layer.moveDown',
  'layer-clipping': 'layer.toggleClipping',
  'layer-alpha-lock': 'layer.toggleAlphaLock',
  'layer-lock': 'layer.toggleLock',
  'layer-visibility': 'layer.toggleVisibility',
  'layer-solo': 'layer.solo',
  'view-rotate-left': 'view.rotateLeft',
  'view-rotate-right': 'view.rotateRight',
  'view-grid-toggle': 'view.grid',
  'view-composition-toggle': 'view.compositionGuides',
  'view-page-previous': 'page.previous',
  'view-page-next': 'page.next',
  'view-read-comic': 'page.read',
};

/** The same action is in the menus twice, the other item has the command. */
const DUPLICATE_MENU_ITEM_IDS = new Set([
  'edit-import-3d',
  'filter-levels',
  'layer-add-ruler-1p',
  'layer-add-ruler-2p',
  'layer-add-ruler-3p-birds',
  'layer-add-ruler-3p-worms',
  'layer-remove-ruler',
]);

export function stripTrailingEllipsis(label: string): string {
  return label.replace(/(\.{3}|…)\s*$/, '').trim();
}

/** The command id of a menu item, or null if the item is a duplicate or a panel with its own command. */
export function getMenuItemCommandId(itemId: string): string | null {
  const known = MENU_ITEM_TO_SHORTCUT_ID[itemId];
  if (known) return known;
  if (itemId.startsWith('window-panel-') || DUPLICATE_MENU_ITEM_IDS.has(itemId)) return null;
  return `${MENU_COMMAND_PREFIX}${itemId}`;
}

export function buildMenuShortcutCommands(sections: readonly MenuSection[]): CommandDefinition[] {
  const result: CommandDefinition[] = [];
  const seen = new Set<string>();
  const walk = (items: readonly MenuItem[], trail: string[]) => {
    for (const item of items) {
      if (item.divider) continue;
      const label = stripTrailingEllipsis(item.label);
      if (item.submenu && item.submenu.length > 0) {
        walk(item.submenu, [...trail, label]);
        continue;
      }
      const id = getMenuItemCommandId(item.id);
      if (!item.onClick || !id?.startsWith(MENU_COMMAND_PREFIX) || seen.has(id)) continue;
      seen.add(id);
      result.push({
        id,
        label,
        description: [...trail, label].join(' › '),
        category: 'Menu',
        defaultShortcut: '',
        groupBadge: trail[0],
      });
    }
  };
  for (const section of sections) walk(section.items, [section.label]);
  return result;
}

export function findMenuItem(
  sections: readonly MenuSection[],
  itemId: string
): MenuItem | undefined {
  const search = (items: readonly MenuItem[], blocked: boolean): MenuItem | undefined => {
    for (const item of items) {
      const disabled = blocked || Boolean(item.disabled);
      if (item.id === itemId) return disabled && !item.disabled ? { ...item, disabled } : item;
      const nested = item.submenu && search(item.submenu, disabled);
      if (nested) return nested;
    }
    return undefined;
  };
  for (const section of sections) {
    const found = search(section.items, false);
    if (found) return found;
  }
  return undefined;
}

export function getAutoActionCommandId(actionId: string): string {
  return `${AUTO_ACTION_COMMAND_PREFIX}${actionId}`;
}

export function buildAutoActionShortcutCommands(
  sets: readonly AutoActionSet[]
): CommandDefinition[] {
  return sets.flatMap((set) =>
    set.actions.map((action) => ({
      id: getAutoActionCommandId(action.id),
      label: td(action.name),
      description: t('Play Auto Action'),
      category: 'Auto Actions' as const,
      defaultShortcut: '',
      groupBadge: td(set.name),
    }))
  );
}

export function findAutoAction(
  sets: readonly AutoActionSet[],
  actionId: string
): AutoAction | undefined {
  for (const set of sets) {
    const action = set.actions.find((a) => a.id === actionId);
    if (action) return action;
  }
  return undefined;
}
