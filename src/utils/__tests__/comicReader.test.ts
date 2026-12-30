import { afterEach, describe, expect, it } from 'vitest';
import { uiStoreActions, selectIsAnyModalOpen, useUiStore } from '../../stores';
import { projectStoreActions, useProjectStore } from '../../stores/useProjectStore';
import type { ComicProject, ProjectLayout, ProjectPage } from '../../types/project';
import {
  findOpening,
  firstPageOf,
  forwardSide,
  getLeafAngles,
  getOpenings,
  getPageBox,
  nextPageToLoad,
} from '../comicReader';
import { DEFAULT_COMMANDS, normalizeShortcut, resolveCommandShortcut } from '../shortcutManager';
import { BUILTIN_SHORTCUT_PRESETS } from '../shortcutPresets';

const makePages = (kinds: string): ProjectPage[] =>
  [...kinds].map((kind, i) => ({
    id: String(i),
    path: `/${i}.ink`,
    missing: kind === 'x',
    spread: kind === 's',
  }));
const manga: ProjectLayout = { facing: true, binding: 'right', startSide: 'left' };
const western: ProjectLayout = { facing: true, binding: 'left', startSide: 'right' };

/** "1|-" is page 1 on the left and a blank page on the right, "." is no paper. */
const show = (kinds: string, layout: ProjectLayout) =>
  getOpenings(makePages(kinds), layout).map(({ left, right }) =>
    [left, right].map((c) => (c ? `${c.slot?.index ?? '-'}${c.half?.[0] ?? ''}` : '.')).join('|')
  );

describe('openings of the book', () => {
  it('puts pages on the side of the binding and leaves nothing beside the covers', () => {
    expect(show('pppp', western)).toEqual(['.|0', '1|2', '3|.']);
    expect(show('pppp', manga)).toEqual(['0|.', '2|1', '.|3']);
    expect(show('p', western)).toEqual(['.|0']);
  });

  it('cuts spreads into halves and shows a blank page in front of them', () => {
    expect(show('ppspp', western)).toEqual(['.|0', '1|-', '2l|2r', '3|4']);
  });

  it('is bound also when the page list shows single pages', () => {
    expect(show('ppp', { ...western, facing: false })).toEqual(['.|0', '1|2']);
  });

  it('finds the opening of a page and the page read first', () => {
    const openings = getOpenings(makePages('pppp'), manga);
    expect(findOpening(openings, 2)).toBe(1);
    expect(findOpening(openings, 99)).toBe(0);
    expect(firstPageOf(openings[1])).toBe(1);
    expect(forwardSide(manga)).toBe('left');
  });
});

it('never turns a page through the ones below it', () => {
  const segments = 14;
  for (let progress = 0; progress <= 1; progress += 0.01) {
    const { fold, bend } = getLeafAngles(progress, segments);
    expect(fold).toBeGreaterThanOrEqual(-1e-9);
    expect(fold + bend * (segments - 1)).toBeLessThanOrEqual(180 + 1e-9);
  }
  expect(getLeafAngles(0, segments).fold).toBeCloseTo(0);
  expect(getLeafAngles(1, segments).fold).toBeCloseTo(180);
});

it('shows the trimmed page, and the paper without print guides', () => {
  const guides = { trimWidthMm: 25.4, trimHeightMm: 50.8, bleedMm: 3, innerWidthMm: 10, innerHeightMm: 10 };
  const page = { width: 200, height: 300, dpi: 100, guides } as ComicProject['page'];
  expect(getPageBox({ page }, false)).toMatchObject({ x: 50, y: 50, width: 100, height: 200 });
  // The same area as in the test of the export
  expect(getPageBox({ page }, true)).toMatchObject({ x: 50, y: 50, width: 300, height: 200 });
  expect(getPageBox({ page: { ...page, guides: null } }, false)).toMatchObject({ x: 0, width: 200 });
});

it('loads the closest pages first and skips missing ones', () => {
  const pages = makePages('pppxpp');
  const done = new Set<string>();
  const order: string[] = [];
  for (;;) {
    const page = nextPageToLoad(pages, 2, 2, ({ id }) => done.has(id));
    if (!page) break;
    done.add(page.id);
    order.push(page.id);
  }
  expect(order).toEqual(['2', '1', '4', '0']);
});

it('has a default key that no command uses, in no preset', () => {
  for (const { shortcuts } of [{ shortcuts: {} }, ...BUILTIN_SHORTCUT_PRESETS]) {
    const keyOf = (id: string) =>
      normalizeShortcut(resolveCommandShortcut(DEFAULT_COMMANDS.find((c) => c.id === id)!, shortcuts));
    const users = DEFAULT_COMMANDS.filter(({ id }) => keyOf(id) === keyOf('page.read'));
    expect(users.map((c) => c.id)).toEqual(['page.read']);
  }
});

describe('opening the reader', () => {
  afterEach(() => {
    useProjectStore.reset();
    uiStoreActions.closeReader();
  });

  it('needs a project and keeps the shortcuts of the editor away', () => {
    uiStoreActions.openReader();
    expect(useUiStore.getState().isReaderOpen).toBe(false);
    projectStoreActions.setProject({ path: '/a.inkproj', pages: makePages('p') } as ComicProject);
    uiStoreActions.openReader();
    expect(selectIsAnyModalOpen(useUiStore.getState())).toBe(true);
  });
});
