import { beforeEach, describe, expect, it } from 'vitest';
import type { CspBrush } from '../../types/editor';
import { subToolGroupStoreActions, toolStoreActions, useSubToolGroupStore, useToolStore } from '../../stores';
import { BUILTIN_BRUSHES } from '../presetBrushes';
import {
  SubToolListKind,
  getFactoryGroupIdForBrush,
  getNavigableSubToolGroups,
  getOrderedSubToolIdsForTab,
  isEraserSubTool,
  resolveShownTab,
  sanitizeSubToolGroupsState,
} from '../subToolGroups';
import { activateSubToolGroup, activateSubToolPreset, stepSubTool, stepSubToolGroup } from '../subToolNavigation';
import { resetBrushStorageCache } from '../brushStorage';

const idsOfList = (listKind: SubToolListKind) =>
  BUILTIN_BRUSHES.filter((b) => (b.category === 'eraser') === (listKind === 'eraser')).map((b) => b.id);

const customBrush = (id: string, category?: CspBrush['category']): CspBrush => ({
  id,
  name: id,
  size: 14,
  minSizeFactor: 0.1,
  flow: 1,
  opacity: 1,
  spacing: 0.05,
  hardness: 1,
  thickness: 1,
  antiAlias: 2,
  stabilization: 8,
  angle: 0,
  smoothing: true,
  usePressure: true,
  importedAt: 1700000000000,
  ...(category ? { category } : {}),
});
const rubber = customBrush('inkb-rubber', 'eraser');
const plain = customBrush('inkb-plain');
const customs = [rubber, plain];

const groupsNow = () => useSubToolGroupStore.getState().groups;
const activeId = () => {
  const s = useToolStore.getState();
  return s.tool === 'eraser' ? s.activeEraserPresetId : s.activePresetId;
};

beforeEach(() => {
  const storage = new Map<string, string>();
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
  };
  resetBrushStorageCache();
  subToolGroupStoreActions.resetAllGroups();
  toolStoreActions.selectTool('brush');
  activateSubToolPreset('g-pen', []);
});

describe('Brush and Eraser lists', () => {
  it('loads a saved state without losing groups, whatever their type was', () => {
    const group = { color: null, icon: 'folder', createdAt: 1 };
    const { groups } = sanitizeSubToolGroupsState({
      version: 1,
      groups: [
        { ...group, id: 'old', name: 'Old', brushIds: ['g-pen', plain.id] },
        { ...group, id: 'odd', name: 'Odd', toolScope: 'unknown', brushIds: ['sketch-pencil-2b'] },
        { ...group, id: 'rub', name: 'Rub', toolScope: 'eraser', brushIds: [] },
      ],
    });
    expect(groups.map((g) => [g.id, g.toolScope, g.brushIds])).toEqual([
      ['old', undefined, ['g-pen', plain.id]],
      ['odd', undefined, ['sketch-pencil-2b']],
      ['rub', 'eraser', []],
    ]);
    const shown = (listKind: SubToolListKind) =>
      getNavigableSubToolGroups(groups, customs, {}, {}, listKind).filter((e) => e.isCustom).map((e) => e.id);
    expect(shown('brush')).toEqual(['old', 'odd']);
    expect(shown('eraser')).toEqual(['rub']);
  });

  it('keeps an eraser inside a group of brushes an eraser, listed under Eraser only', () => {
    const { id } = subToolGroupStoreActions.createGroup({ initialBrushIds: [rubber.id, plain.id] });
    const groups = groupsNow();
    expect(isEraserSubTool(rubber.id, groups, {}, customs)).toBe(true);
    const list = (tab: string, listKind: SubToolListKind) => getOrderedSubToolIdsForTab(tab, groups, customs, {}, {}, listKind);
    expect(list(id, 'brush')).toEqual([plain.id]);
    expect(list('all', 'brush')).not.toContain(rubber.id);
    expect(list(id, 'eraser')).toEqual([rubber.id]);
    expect(list('all', 'eraser')).toContain(rubber.id);
    activateSubToolPreset(rubber.id, customs);
    expect(useToolStore.getState().tool).toBe('eraser');
  });

  it('lists an ungrouped imported eraser in the Eraser section, not in Imported', () => {
    expect(getOrderedSubToolIdsForTab('eraser', [], customs)).toContain(rubber.id);
    expect(getOrderedSubToolIdsForTab('custom', [], customs)).not.toContain(rubber.id);
  });

  it.each([
    ['sketch', 'brush', 'g-pen', 'sketch'],
    ['eraser', 'brush', 'g-pen', 'pen'],
    ['pen', 'eraser', 'tool-eraser', 'eraser'],
    ['all', 'eraser', 'tool-eraser', 'all'],
  ] as const)('shows tab %s with the %s tool and %s as %s', (tab, listKind, brush, shown) => {
    const tabs = new Map(getNavigableSubToolGroups([], [], {}, {}, listKind).map((e) => [e.id, e]));
    expect(resolveShownTab(tab, listKind, tabs, getFactoryGroupIdForBrush(brush))).toBe(shown);
  });

  it.each(['brush', 'eraser'] as const)('"All" and stepping stay in the %s list', (listKind) => {
    const ids = getOrderedSubToolIdsForTab('all', [], customs, {}, {}, listKind);
    const extra = listKind === 'eraser' ? rubber.id : plain.id;
    expect([...ids].sort()).toEqual([...idsOfList(listKind), extra].sort());
    activateSubToolPreset(idsOfList(listKind)[0], []);
    for (const step of [stepSubTool, stepSubToolGroup]) {
      for (const direction of [1, -1] as const) {
        for (let i = 0; i < 12; i++) {
          step(direction, []);
          expect(idsOfList(listKind)).toContain(activeId());
        }
      }
    }
  });

  it('remembers an eraser in the Eraser section, not in the one an older version moved it to', () => {
    activateSubToolPreset('sketch-pencil-2b', []);
    useSubToolGroupStore.setState({ brushGroupOverrides: { 'tool-eraser': 'sketch' } });
    activateSubToolPreset('tool-eraser', []);
    expect(useSubToolGroupStore.getState().builtinGroupLastActive).toMatchObject({
      sketch: 'sketch-pencil-2b',
      eraser: 'tool-eraser',
    });
  });

  it('steps through every brush, erasers included, with a tool that has no list of its own', () => {
    subToolGroupStoreActions.setActiveTab('eraser');
    toolStoreActions.selectTool('fill');
    stepSubTool(1, []);
    expect(useToolStore.getState().tool).toBe('eraser');
    const { id } = subToolGroupStoreActions.createGroup({ initialBrushIds: ['g-pen'] });
    toolStoreActions.selectTool('fill');
    const order = getNavigableSubToolGroups(groupsNow(), []).map((entry) => entry.id);
    expect(order).toContain('eraser');
    expect(stepSubToolGroup(1, [])?.groupId).toBe(order[(order.indexOf(id) + 1) % order.length]);
  });

  it('opens an empty eraser group with the Eraser', () => {
    const { id } = subToolGroupStoreActions.createGroup({ toolScope: 'eraser' });
    activateSubToolGroup(id, []);
    expect(useToolStore.getState().tool).toBe('eraser');
  });
});
