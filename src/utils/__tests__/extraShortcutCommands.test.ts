import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuSection } from '../../types/editor';
import { useToolStore } from '../../stores';
import {
  DEFAULT_COMMANDS,
  ShortcutManager,
  parseShortcut,
} from '../shortcutManager';
import {
  buildAutoActionShortcutCommands,
  buildMenuShortcutCommands,
  findAutoAction,
  findMenuItem,
  MENU_ITEM_TO_SHORTCUT_ID,
} from '../extraShortcutCommands';
import { createDefaultAutoActionSets } from '../autoActionEngine';
import { TOOL_MODE_COMMANDS } from '../toolModes';
import { activateToolMode } from '../subToolNavigation';
import { FILL_METHOD_LABELS, LIQUIFY_MODE_OPTIONS, SHAPE_KIND_OPTIONS } from '../toolParams';
import { buildSearchCommandCatalog, rankSearchCommands } from '../searchCommands';
import { BUILTIN_SHORTCUT_PRESETS, resolvePresetSetup } from '../shortcutPresets';

const blur = vi.fn();
const sections: MenuSection[] = [
  {
    id: 'filter',
    label: 'Filter',
    items: [
      {
        id: 'filter-blur-group',
        label: 'Blur',
        submenu: [{ id: 'filter-gaussian-blur', label: 'Gaussian Blur...', onClick: blur }],
      },
      { id: 'div', label: '', divider: true },
    ],
  },
  {
    id: 'layer',
    label: 'Layer',
    items: [
      { id: 'layer-solo', label: 'Solo / Isolate Layer', onClick: () => {} },
      {
        id: 'layer-mask-submenu',
        label: 'Layer Mask',
        disabled: true,
        submenu: [{ id: 'layer-mask-add', label: 'Add', onClick: () => {} }],
      },
    ],
  },
];

const catalog = (onExecuteShortcutCommand = vi.fn(() => true)) =>
  buildSearchCommandCatalog({
    menuSections: sections,
    shortcuts: { 'menu:filter-gaussian-blur': 'Ctrl+Alt+B', 'tool.shape.ellipse': 'Alt+1' },
    hasOpenDocument: true,
    visiblePanelIds: new Set(),
    quickBrushPanelVisible: false,
    isAppearanceStudioOpen: false,
    customBrushes: [],
    customSubToolGroups: [],
    autoActionSets: createDefaultAutoActionSets(),
    onExecuteShortcutCommand,
    platform: 'windows',
  });

describe('tool mode commands', () => {
  beforeEach(() => useToolStore.reset());

  it('covers every shape, fill method, and liquify mode', () => {
    const ids = new Set(DEFAULT_COMMANDS.map((c) => c.id));
    for (const { value } of SHAPE_KIND_OPTIONS) expect(ids.has(`tool.shape.${value}`)).toBe(true);
    for (const { value } of LIQUIFY_MODE_OPTIONS) {
      expect(ids.has(`tool.liquify.${value}`)).toBe(true);
    }
    for (const method of Object.keys(FILL_METHOD_LABELS)) {
      expect(ids.has(method === 'lasso-erase' ? 'tool.lassoErase' : `tool.fill.${method}`)).toBe(
        true
      );
    }
  });

  it('has unique command ids', () => {
    const ids = DEFAULT_COMMANDS.map((c) => c.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it('switches the tool together with its mode', () => {
    const run = (id: string) => activateToolMode(TOOL_MODE_COMMANDS.find((m) => m.id === id)!.target);
    run('tool.shape.ellipse');
    expect(useToolStore.getState().tool).toBe('shape');
    expect(useToolStore.getState().shapeSettings.shape).toBe('ellipse');
    run('tool.shape.star');
    expect(useToolStore.getState().shapeSettings.shape).toBe('star');
    run('tool.fill.enclose-and-fill');
    expect(useToolStore.getState().tool).toBe('fill');
    expect(useToolStore.getState().fillSettings.method).toBe('enclose-and-fill');
    run('tool.liquify.pinch');
    expect(useToolStore.getState().liquifySettings.mode).toBe('pinch');
  });

  it('finds single shapes, smart fill, and solo mode in Search Commands', () => {
    const first = (query: string) => rankSearchCommands(catalog(), query)[0]?.entry;
    expect(first('circle')?.id).toBe('tool.shape.ellipse');
    expect(first('circle')?.shortcut).toBe('Alt+1');
    // Brushes with "Square" at the start of the name may come first
    const square = rankSearchCommands(catalog(), 'square').slice(0, 3);
    expect(square.map((r) => r.entry.id)).toContain('tool.shape.rectangle');
    expect(first('intelligent lasso')?.id).toBe('tool.fill.enclose-and-fill');
    expect(first('solo mo')?.id).toBe('menu.layer-solo');
    expect(first('lasso erase')?.id).toBe('cmd.tool.lassoErase');
  });
});

describe('commands of menu items and Auto Actions', () => {
  it('gives a command only to menu items that have none', () => {
    const commands = buildMenuShortcutCommands(sections);
    expect(commands.map((c) => c.id)).toEqual(['menu:filter-gaussian-blur', 'menu:layer-mask-add']);
    expect(commands[0]).toMatchObject({
      label: 'Gaussian Blur',
      description: 'Filter › Blur › Gaussian Blur',
      defaultShortcut: '',
    });
  });

  it('maps menu items only to commands that exist', () => {
    const ids = new Set(DEFAULT_COMMANDS.map((c) => c.id));
    expect(Object.values(MENU_ITEM_TO_SHORTCUT_ID).filter((id) => !ids.has(id))).toEqual([]);
  });

  it('disables an item inside a disabled submenu', () => {
    expect(findMenuItem(sections, 'layer-mask-add')?.disabled).toBe(true);
    expect(findMenuItem(sections, 'filter-gaussian-blur')?.disabled).toBeFalsy();
    expect(findMenuItem(sections, 'missing')).toBeUndefined();
  });

  it('matches the key of a menu item and shows it in Search Commands', () => {
    const mgr = new ShortcutManager(DEFAULT_COMMANDS);
    mgr.setDynamicCommands(buildMenuShortcutCommands(sections));
    const key = parseShortcut('Ctrl+Alt+B')!;
    const match = mgr.matchEvent(
      { key: 'b', code: key.code, ctrlKey: true, altKey: true },
      { 'menu:filter-gaussian-blur': 'Ctrl+Alt+B' }
    );
    expect(match?.id).toBe('menu:filter-gaussian-blur');
    expect(catalog().find((e) => e.id === 'menu.filter-gaussian-blur')?.shortcut).toBe('Ctrl+Alt+B');
  });

  it('lists Auto Actions and runs them by command', () => {
    const sets = createDefaultAutoActionSets();
    const command = buildAutoActionShortcutCommands(sets)[0];
    expect(command).toMatchObject({ id: 'auto-action:action-lineart-prep', category: 'Auto Actions' });
    expect(findAutoAction(sets, 'action-lineart-prep')?.name).toBe('Lineart Prep');
    const run = vi.fn(() => true);
    catalog(run)
      .find((e) => e.id === command.id)!
      .execute();
    expect(run).toHaveBeenCalledWith(command.id);
  });

  it('keeps their keys when a built-in preset is chosen', () => {
    const preset = BUILTIN_SHORTCUT_PRESETS.find((p) => p.id === 'builtin:krita')!;
    const { shortcuts } = resolvePresetSetup(preset, {
      'menu:filter-gaussian-blur': 'Ctrl+Alt+B',
      'auto-action:x': 'Alt+9',
    });
    expect(shortcuts['menu:filter-gaussian-blur']).toBe('Ctrl+Alt+B');
    expect(shortcuts['auto-action:x']).toBe('Alt+9');
  });
});
