import { useEffect, useRef, useState } from 'react';
import { projectManager } from '../../services/projectManager';
import type { ComicProject } from '../../types/project';
import { nextPageToLoad } from '../../utils/comicReader';

export interface ReaderImage {
  url: string;
  /** Width by height. */
  aspect: number;
}

/** Pages around the current one that are kept ready. */
const LOAD_RADIUS = 6;
const KEEP_RADIUS = 20;

/**
 * Sharp pictures of the pages around the current one, by page id, at most `width` pixels wide per
 * single page. Pages that cannot be drawn are left out and keep their preview.
 */
export function useReaderImages(
  project: ComicProject,
  current: number,
  width: number
): Record<string, ReaderImage> {
  const [images, setImages] = useState<Record<string, ReaderImage>>({});
  const currentRef = useRef(current);
  currentRef.current = current;
  const loadRef = useRef(() => {});

  useEffect(() => {
    let isOpen = true;
    let isLoading = false;
    const loaded = new Map<string, ReaderImage>();
    const failed = new Set<string>();

    const load = async () => {
      if (isLoading) return;
      isLoading = true;
      while (isOpen) {
        const page = nextPageToLoad(
          project.pages,
          currentRef.current,
          LOAD_RADIUS,
          ({ id }) => loaded.has(id) || failed.has(id)
        );
        if (!page) break;
        let url = '';
        try {
          const bytes = await projectManager.readPage(project, page.id, page.spread ? width * 2 : width);
          url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
          const image = new Image();
          image.src = url;
          // Decoded before it is shown, so a turning page never flashes
          await image.decode();
          if (!isOpen) {
            URL.revokeObjectURL(url);
            break;
          }
          loaded.set(page.id, { url, aspect: image.naturalWidth / image.naturalHeight });
        } catch (err) {
          console.warn('[Reader] Page could not be drawn:', err);
          URL.revokeObjectURL(url);
          failed.add(page.id);
          continue;
        }
        project.pages.forEach(({ id }, index) => {
          const old = loaded.get(id);
          if (!old || Math.abs(index - currentRef.current) <= KEEP_RADIUS) return;
          URL.revokeObjectURL(old.url);
          loaded.delete(id);
        });
        setImages(Object.fromEntries(loaded));
      }
      isLoading = false;
    };
    loadRef.current = () => void load();
    loadRef.current();
    return () => {
      isOpen = false;
      loaded.forEach(({ url }) => URL.revokeObjectURL(url));
      setImages({});
    };
  }, [project, width]);

  useEffect(() => loadRef.current(), [current]);
  return images;
}
