import type { ComicProject, PageSide, ProjectLayout, ProjectPage } from '../types/project';
import { mmToPixels } from './frameEngine';
import { arrangePages, PageSlot } from './projectLayout';

export type ReaderMode = 'book' | 'scroll';

const MODE_STORAGE_KEY = 'ink_studio_reader_mode';

export function readReaderMode(): ReaderMode {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === 'scroll' ? 'scroll' : 'book';
  } catch {
    return 'book';
  }
}

export function saveReaderMode(mode: ReaderMode): void {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Without storage the choice lasts until the reader closes
  }
}

/** What lies on one side of the open book. */
export interface BookCell {
  /** Null for a blank page. */
  slot: PageSlot | null;
  /** The half of a spread. */
  half: PageSide | null;
}

/** The open book between two page turns. A side is null where there is no paper. */
export interface Opening {
  left: BookCell | null;
  right: BookCell | null;
  isSpread: boolean;
}

/** The side a turned page comes from. */
export function forwardSide(layout: ProjectLayout): PageSide {
  return layout.binding === 'left' ? 'right' : 'left';
}

/**
 * The openings of the bound book. A book is always read in facing pages, whatever the page list
 * shows. A page left alone inside the book faces a blank one; before the first and after the last
 * page there is nothing.
 */
export function getOpenings(pages: readonly ProjectPage[], layout: ProjectLayout): Opening[] {
  const rows = arrangePages(pages, { ...layout, facing: true });
  const later = forwardSide(layout);
  return rows.map(({ left, right }, i) => {
    if (left?.page.spread) {
      return { left: { slot: left, half: 'left' }, right: { slot: left, half: 'right' }, isSpread: true };
    }
    const cell = (slot: PageSlot | null, side: PageSide): BookCell | null => {
      const isOutside = side === later ? i === rows.length - 1 : i === 0;
      return slot || !isOutside ? { slot, half: null } : null;
    };
    return { left: cell(left, 'left'), right: cell(right, 'right'), isSpread: false };
  });
}

export function findOpening(openings: readonly Opening[], pageIndex: number): number {
  const at = openings.findIndex(
    ({ left, right }) => left?.slot?.index === pageIndex || right?.slot?.index === pageIndex
  );
  return Math.max(0, at);
}

/** The page of an opening that is read first. */
export function firstPageOf({ left, right }: Opening): number {
  return Math.min(left?.slot?.index ?? Infinity, right?.slot?.index ?? Infinity);
}

export interface PageBox {
  /** Whole paper in pixels, both pages of a spread. */
  paper: { width: number; height: number };
  /** The part the reader sees: the trim size, or the paper without print guides. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The visible part of a page. `crop_rect` in src-tauri/src/project_export.rs does the same. */
export function getPageBox({ page }: Pick<ComicProject, 'page'>, isSpread: boolean): PageBox {
  const { guides, dpi } = page;
  const width = guides ? Math.min(mmToPixels(guides.trimWidthMm, dpi), page.width) : page.width;
  const height = guides ? Math.min(mmToPixels(guides.trimHeightMm, dpi), page.height) : page.height;
  const otherPage = isSpread ? page.width : 0;
  return {
    paper: { width: page.width + otherPage, height: page.height },
    x: (page.width - width) / 2,
    y: (page.height - height) / 2,
    width: width + otherPage,
    height,
  };
}

/** How far the free edge of a turning page runs ahead of the fold, in degrees at the middle. */
const MAX_CURL = 38;

/**
 * Angles of a page that is turned by `progress` (0 to 1), in degrees from lying flat on its old
 * side. The free edge leads and never goes through the pages below.
 */
export function getLeafAngles(progress: number, segments: number): { fold: number; bend: number } {
  const curl = MAX_CURL * Math.sin(Math.PI * progress);
  return { fold: 180 * progress - curl, bend: (2 * curl) / (segments - 1) };
}

/**
 * Which page is loaded next: the closest one to the page being read, those ahead first. Null when
 * all pages within `radius` are there.
 */
export function nextPageToLoad(
  pages: readonly ProjectPage[],
  current: number,
  radius: number,
  isDone: (page: ProjectPage) => boolean
): ProjectPage | null {
  for (let distance = 0; distance <= radius; distance++) {
    for (const index of [current + distance, current - distance]) {
      const page = pages[index];
      if (page && !page.missing && !isDone(page)) return page;
    }
  }
  return null;
}
