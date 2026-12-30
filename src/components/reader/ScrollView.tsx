import React, { useLayoutEffect, useRef } from 'react';
import { PageArt, useReaderPages } from './PageArt';
import type { ReaderViewHandle, ReaderViewProps } from './readerView';

/** Width limit of a single page. */
const MAX_PAGE_WIDTH = 860;
/** Space between the sheets of a printed book. Pages without print sizes are one long strip. */
const SHEET_GAP = 20;
/** The page at this share of the window height is the one being read. */
const READING_LINE = 0.4;

/** All pages below each other. */
export const ScrollView: React.FC<ReaderViewProps> = ({ current, onCurrentChange, handleRef }) => {
  const { project, images, singleBox, spreadBox } = useReaderPages();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const cellRefs = useRef<Array<HTMLDivElement | null>>([]);
  const currentRef = useRef(current);
  currentRef.current = current;
  const isSheets = project.page.guides !== null;

  // Runs before the first paint, so the reader opens at the page.
  useLayoutEffect(() => {
    cellRefs.current[currentRef.current]?.scrollIntoView({ block: 'start' });
    scrollerRef.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const scrollTo = (index: number, behavior: ScrollBehavior) =>
      cellRefs.current[index]?.scrollIntoView({ block: 'start', behavior });
    const handle: ReaderViewHandle = {
      handleKey: (e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!step) {
          // The browser scrolls with the other keys, as long as the list has the focus.
          if (e.target !== scrollerRef.current) scrollerRef.current?.focus({ preventScroll: true });
          return false;
        }
        const next = Math.min(project.pages.length - 1, Math.max(0, currentRef.current + step));
        scrollTo(next, 'smooth');
        return true;
      },
    };
    handleRef.current = handle;
    return () => {
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [project, handleRef]);

  const handleScroll = () => {
    const line = (scrollerRef.current?.clientHeight ?? 0) * READING_LINE;
    const at = cellRefs.current.findIndex((cell) => cell && cell.getBoundingClientRect().bottom > line);
    if (at >= 0 && at !== currentRef.current) onCurrentChange(at);
  };

  return (
    <div
      ref={scrollerRef}
      tabIndex={-1}
      data-testid="reader-scroll"
      onScroll={handleScroll}
      className="absolute inset-0 overflow-y-auto overflow-x-hidden outline-none reader-scroll"
    >
      <div className="flex flex-col items-center" style={{ gap: isSheets ? SHEET_GAP : 0 }}>
        {project.pages.map((page, index) => {
          const box = page.spread ? spreadBox : singleBox;
          return (
            <div
              key={page.id}
              ref={(el) => {
                cellRefs.current[index] = el;
              }}
              className="relative shrink-0"
              style={{
                width: `min(100%, ${page.spread ? MAX_PAGE_WIDTH * 2 : MAX_PAGE_WIDTH}px)`,
                aspectRatio: images[page.id]?.aspect ?? box.width / box.height,
                viewTransitionName: index === current ? 'reader-page' : undefined,
              }}
            >
              <PageArt index={index} />
            </div>
          );
        })}
      </div>
    </div>
  );
};
