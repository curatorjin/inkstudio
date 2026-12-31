import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComicProject } from '../../types/project';
import { findFloatingPanelLocation, findPanelLocation } from '../../utils/workspacePresets';
import { useProjectStore } from '../useProjectStore';
import { useWorkspaceStore, workspaceStoreActions } from '../useWorkspaceStore';

const layout = () => useWorkspaceStore.getState().layout;
const pages = () => findPanelLocation(layout(), 'pages');
const column = () =>
  [...layout().leftDocks, ...layout().rightDocks].find((c) => c.id === pages()?.colId);

describe('page list of an open project', () => {
  beforeEach(() => {
    workspaceStoreActions.applyPreset('default-illustration');
    useProjectStore.setState({ project: { path: '/book.inkproj', pages: [] } as unknown as ComicProject });
    workspaceStoreActions.focusOrOpenPanel('pages');
  });
  afterEach(() => useProjectStore.setState({ project: null }));

  it('stays with its side and width when another workspace is chosen', () => {
    const saved = workspaceStoreActions.saveCustomWorkspace('Without pages');
    workspaceStoreActions.resizeColumn(pages()!.colId!, 210);
    for (const change of [
      () => workspaceStoreActions.applyPreset('clip-studio'),
      () => workspaceStoreActions.applyPreset('manga-studio'),
      () => workspaceStoreActions.resetWorkspace(),
      () => workspaceStoreActions.loadCustomWorkspace(saved.id),
    ]) {
      change();
      expect(pages()?.side).toBe('left');
    }
    workspaceStoreActions.resizeColumn(pages()!.colId!, 210);
    workspaceStoreActions.applyPreset('clip-studio');
    expect(column()?.width).toBe(210);
    expect(useWorkspaceStore.getState().activePreset).toBe('clip-studio');
  });

  it('stays in its floating window', () => {
    workspaceStoreActions.detachPanel('pages', { x: 300, y: 200 });
    workspaceStoreActions.applyPreset('clip-studio');
    expect(pages()).toBeNull();
    expect(findFloatingPanelLocation(layout(), 'pages')).not.toBeNull();
  });

  it('changes the side together with the hand', () => {
    const saved = workspaceStoreActions.saveCustomWorkspace('Right hand');
    workspaceStoreActions.setLeftHandedMode(true);
    expect(pages()?.side).toBe('right');
    workspaceStoreActions.applyPreset('clip-studio');
    expect(pages()?.side).toBe('right');
    workspaceStoreActions.resetWorkspace();
    expect(pages()?.side).toBe('left');
    workspaceStoreActions.togglePanelVisibility('pages');
    const without = workspaceStoreActions.saveCustomWorkspace('Without pages');
    workspaceStoreActions.loadCustomWorkspace(saved.id);
    workspaceStoreActions.setLeftHandedMode(true);
    workspaceStoreActions.loadCustomWorkspace(without.id);
    expect(pages()?.side).toBe('left');
  });

  it('stays collapsed, also in the bottom dock with its height', () => {
    workspaceStoreActions.toggleColumnCollapsed(pages()!.colId!, true);
    workspaceStoreActions.applyPreset('clip-studio');
    expect(column()?.collapsed).toBe(true);
    workspaceStoreActions.movePanel('pages', { side: 'bottom' });
    workspaceStoreActions.resizeBottomDock(260);
    workspaceStoreActions.toggleBottomDockCollapsed(true);
    workspaceStoreActions.applyPreset('manga-studio');
    expect(pages()?.side).toBe('bottom');
    expect(layout().bottomDock).toMatchObject({ height: 260, collapsed: true });
  });

  it('gets a window of its own in front of the others', () => {
    workspaceStoreActions.togglePanelVisibility('pages');
    workspaceStoreActions.detachPanel('layers', { x: 300, y: 200 });
    workspaceStoreActions.detachPanel('color', { x: 320, y: 220 });
    const saved = workspaceStoreActions.saveCustomWorkspace('Windows');
    const shared = findFloatingPanelLocation(layout(), 'layers')!.floatingId;
    workspaceStoreActions.focusOrOpenPanel('pages');
    workspaceStoreActions.mergePanelIntoFloating('pages', shared);
    workspaceStoreActions.loadCustomWorkspace(saved.id);
    const windows = layout().floatingPanels!;
    expect(windows.map((w) => w.panelIds)).toEqual([['layers'], ['color'], ['pages']]);
    expect(new Set(windows.map((w) => w.id)).size).toBe(3);
    const [, , pagesWindow] = windows;
    expect(windows.every((w) => w === pagesWindow || w.zIndex < pagesWindow.zIndex)).toBe(true);
    expect(pagesWindow.x).not.toBe(windows[0].x);
    // The id of the new window can be taken too, by a window that no longer holds the page list
    workspaceStoreActions.mergePanelIntoFloating('color', pagesWindow.id);
    workspaceStoreActions.togglePanelVisibility('pages');
    const both = workspaceStoreActions.saveCustomWorkspace('Both');
    workspaceStoreActions.focusOrOpenPanel('pages');
    workspaceStoreActions.mergePanelIntoFloating('pages', shared);
    workspaceStoreActions.loadCustomWorkspace(both.id);
    const ids = layout().floatingPanels!.map((w) => w.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('is not added when it was closed or no project is open', () => {
    workspaceStoreActions.togglePanelVisibility('pages');
    workspaceStoreActions.applyPreset('clip-studio');
    expect(pages()).toBeNull();
    workspaceStoreActions.focusOrOpenPanel('pages');
    useProjectStore.setState({ project: null });
    workspaceStoreActions.applyPreset('manga-studio');
    expect(pages()).toBeNull();
  });
});
