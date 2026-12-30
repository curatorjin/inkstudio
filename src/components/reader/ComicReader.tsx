import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { BookOpen, ScrollText, X } from '../../icons';
import { useTextFont } from '../../hooks/usePrivateFonts';
import { useI18n } from '../../i18n';
import { useDocumentStore, useUiStore } from '../../stores';
import { findPageIndexOfDocument, useProjectStore } from '../../stores/useProjectStore';
import type { ComicProject } from '../../types/project';
import { getPageBox, readReaderMode, ReaderMode, saveReaderMode } from '../../utils/comicReader';
import { isTauriDesktop } from '../../utils/osFileOpen';
import { getPageMarks, placeNumber, renderNumberImage } from '../../utils/pageNumbers';
import { shortcutManager } from '../../utils/shortcutManager';
import { BookView } from './BookView';
import { NumberArt, ReaderPages, ReaderPagesContext } from './PageArt';
import { prefersReducedMotion, ReaderViewHandle } from './readerView';
import { ScrollView } from './ScrollView';
import { useReaderImages } from './useReaderImages';

export interface ComicReaderProps {
  onClose: () => void;
}

/** The buttons and the cursor go away when the mouse rests this long. */
const IDLE_MS = 2200;
const FADE_MS = 200;
/** Widest single page the reader draws, in screen pixels. */
const MAX_IMAGE_WIDTH = 2400;

const MODES = [
  { id: 'book', label: 'Book', Icon: BookOpen },
  { id: 'scroll', label: 'Scroll', Icon: ScrollText },
] as const;

/** Window changes run one after another, also when the reader is closed and opened quickly. */
let windowQueue: Promise<void> = Promise.resolve();

/** Fills the screen while the reader is open. A window that was full screen before stays so. */
function useFullscreenWindow(): void {
  useEffect(() => {
    if (!isTauriDesktop()) return;
    let hasEntered = false;
    const enqueue = (isFullscreen: boolean) => {
      windowQueue = windowQueue
        .then(async () => {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          const appWindow = getCurrentWindow();
          if (isFullscreen) {
            if (await appWindow.isFullscreen()) return;
            await appWindow.setFullscreen(true);
            hasEntered = true;
          } else if (hasEntered) {
            await appWindow.setFullscreen(false);
          }
        })
        .catch((err) => console.warn('[Reader] Full screen failed:', err));
    };
    enqueue(true);
    return () => enqueue(false);
  }, []);
}

function useNumbers(project: ComicProject): NumberArt[][] {
  const numbers = project.pageNumbers;
  const fontVersion = useTextFont(numbers?.enabled ? numbers.fontFamily : '');
  return useMemo(
    () =>
      getPageMarks(numbers, project.pages, project.layout).map((marks, index) => {
        const { paper, x, y, width, height } = getPageBox(project, Boolean(project.pages[index].spread));
        const { dpi, guides } = project.page;
        return marks.flatMap((mark): NumberArt[] => {
          const image = numbers && renderNumberImage(mark.text, numbers, dpi);
          if (!image) return [];
          const at = placeNumber(numbers, mark, { ...paper, dpi }, guides, image);
          return [
            {
              url: image.url,
              style: {
                left: `${(100 * (at.x - x)) / width}%`,
                top: `${(100 * (at.y - y)) / height}%`,
                width: `${(100 * image.width) / width}%`,
                height: `${(100 * image.height) / height}%`,
              },
            },
          ];
        });
      }),
    [project, numbers, fontVersion]
  );
}

export const ComicReader: React.FC<ComicReaderProps> = ({ onClose }) => {
  const project = useProjectStore((s) => s.project);
  useEffect(() => {
    if (!project) onClose();
  }, [project, onClose]);
  return project && <Reader key={project.path} project={project} onClose={onClose} />;
};

const Reader: React.FC<ComicReaderProps & { project: ComicProject }> = ({ project, onClose }) => {
  const { t, td } = useI18n();
  const previews = useProjectStore((s) => s.previews);
  const [current, setCurrent] = useState(() => {
    const { documents, activeDocumentId } = useDocumentStore.getState();
    const active = documents.find((d) => d.id === activeDocumentId);
    return Math.max(0, findPageIndexOfDocument(project, active));
  });
  const [mode, setMode] = useState(readReaderMode);
  const [isIdle, setIsIdle] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const viewRef = useRef<ReaderViewHandle | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useFullscreenWindow();

  const singleBox = useMemo(() => getPageBox(project, false), [project]);
  const spreadBox = useMemo(() => getPageBox(project, true), [project]);
  // Sharp enough for both views on the whole screen, so nothing is drawn again on a change.
  const imageWidth = useMemo(() => {
    const { width, height } = window.screen;
    const inBook = (height * singleBox.width) / singleBox.height;
    const largest = Math.max(Math.min(inBook, width), Math.min(860, width));
    return Math.round(Math.min(MAX_IMAGE_WIDTH, largest * window.devicePixelRatio));
  }, [singleBox]);
  const images = useReaderImages(project, current, imageWidth);
  const numbers = useNumbers(project);
  const pages = useMemo<ReaderPages>(
    () => ({ project, images, previews, numbers, singleBox, spreadBox }),
    [project, images, previews, numbers, singleBox, spreadBox]
  );

  const close = useCallback(() => setIsClosing(true), []);
  useEffect(() => {
    if (!isClosing) return;
    const timer = setTimeout(onClose, prefersReducedMotion() ? 0 : FADE_MS);
    return () => clearTimeout(timer);
  }, [isClosing, onClose]);

  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wake = useCallback(() => {
    clearTimeout(idleTimer.current);
    setIsIdle(false);
    idleTimer.current = setTimeout(() => setIsIdle(true), IDLE_MS);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(idleTimer.current);
  }, [wake]);

  const changeMode = (next: ReaderMode) => {
    if (next === mode) return;
    saveReaderMode(next);
    // The page being read moves from its place in one view to its place in the other.
    if (document.startViewTransition && !prefersReducedMotion()) {
      document.startViewTransition(() => flushSync(() => setMode(next)));
    } else {
      setMode(next);
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // A message on top owns the keyboard.
      const ui = useUiStore.getState();
      if (ui.appDialog.isOpen || ui.appClosePrompt.isOpen) return;
      const isButton = e.target instanceof HTMLButtonElement;
      if (isButton && (e.key === ' ' || e.key === 'Enter')) return;
      const isReadKey =
        shortcutManager.matchEvent(e, ui.appSettings.shortcuts)?.id === 'page.read';
      if (e.key === 'Escape' || isReadKey) {
        if (!e.repeat) close();
      } else if (e.ctrlKey || e.metaKey || e.altKey || !viewRef.current?.handleKey(e)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [close]);

  // React listens to the wheel passively, which cannot stop the webview from zooming the app.
  useEffect(() => {
    const root = rootRef.current;
    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    root?.addEventListener('wheel', handleWheel, { passive: false });
    return () => root?.removeEventListener('wheel', handleWheel);
  }, []);

  const View = mode === 'book' ? BookView : ScrollView;
  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={project.title}
      data-testid="comic-reader"
      onPointerMove={wake}
      onPointerDown={wake}
      onContextMenu={(e) => e.preventDefault()}
      className={`fixed inset-0 z-[100] select-none overflow-hidden bg-[#171615] reader-root ${
        isIdle ? 'cursor-none [&_*]:!cursor-none' : ''
      } ${isClosing ? 'reader-closing' : ''}`}
    >
      <ReaderPagesContext.Provider value={pages}>
        <View current={current} onCurrentChange={setCurrent} isIdle={isIdle} handleRef={viewRef} />
      </ReaderPagesContext.Provider>
      <div
        // The buttons take no focus from the mouse, so the space bar keeps turning pages.
        onMouseDown={(e) => e.preventDefault()}
        style={{ viewTransitionName: 'reader-bar' }}
        className={`absolute top-4 right-4 flex items-center gap-2 transition-opacity duration-300 focus-within:opacity-100 ${
          isIdle ? 'opacity-0' : ''
        }`}
      >
        <div className="flex p-1 rounded-full bg-neutral-900/85 ring-1 ring-white/10 shadow-lg">
          {MODES.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => changeMode(id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
                mode === id ? 'bg-white text-neutral-900' : 'text-white/70 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {td(label)}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={close}
          title={t('Close')}
          aria-label={t('Close')}
          className="p-2.5 rounded-full bg-neutral-900/85 ring-1 ring-white/10 shadow-lg text-white/70 hover:text-white cursor-pointer transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
