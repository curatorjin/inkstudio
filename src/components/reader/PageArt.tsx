import React, { useContext } from 'react';
import { FileWarning } from '../../icons';
import { useI18n } from '../../i18n';
import type { ComicProject } from '../../types/project';
import type { PageBox } from '../../utils/comicReader';
import type { ReaderImage } from './useReaderImages';

/** A page number, placed in percent of the visible page. */
export interface NumberArt {
  url: string;
  style: React.CSSProperties;
}

export interface ReaderPages {
  project: ComicProject;
  images: Record<string, ReaderImage>;
  previews: Record<string, string>;
  numbers: NumberArt[][];
  singleBox: PageBox;
  spreadBox: PageBox;
}

export const ReaderPagesContext = React.createContext<ReaderPages | null>(null);

export function useReaderPages(): ReaderPages {
  const pages = useContext(ReaderPagesContext);
  if (!pages) throw new Error('ReaderPagesContext is missing');
  return pages;
}

/** Pages with another shape than the project are shown whole instead of stretched. */
const SAME_SHAPE = 0.02;

/** One page or spread as the reader sees it. Fills its parent. */
export const PageArt: React.FC<{ index: number }> = React.memo(({ index }) => {
  const { t } = useI18n();
  const { project, images, previews, numbers, singleBox, spreadBox } = useReaderPages();
  const page = project.pages[index];
  const box = page.spread ? spreadBox : singleBox;
  const image = images[page.id];
  const preview = previews[page.id];

  if (page.missing) {
    return (
      <div className="absolute inset-0 bg-white flex flex-col items-center justify-center gap-2 p-4 text-center text-xs text-neutral-500">
        <FileWarning className="w-6 h-6" />
        {t('The file of this page is missing.')}
      </div>
    );
  }
  const isSameShape = !image || Math.abs((image.aspect * box.height) / box.width - 1) < SAME_SHAPE;
  return (
    <div className="absolute inset-0 bg-white overflow-hidden">
      {image ? (
        <img
          src={image.url}
          alt=""
          draggable={false}
          decoding="sync"
          className="absolute inset-0 w-full h-full max-w-none"
          style={{ objectFit: isSameShape ? 'fill' : 'contain' }}
        />
      ) : (
        preview && (
          // The preview shows the whole paper
          <img
            src={preview}
            alt=""
            draggable={false}
            decoding="sync"
            className="absolute max-w-none object-contain"
            style={{
              left: `${(-100 * box.x) / box.width}%`,
              top: `${(-100 * box.y) / box.height}%`,
              width: `${(100 * box.paper.width) / box.width}%`,
              height: `${(100 * box.paper.height) / box.height}%`,
            }}
          />
        )
      )}
      {numbers[index].map(({ url, style }) => (
        <img key={url} src={url} alt="" draggable={false} className="absolute max-w-none" style={style} />
      ))}
    </div>
  );
});

PageArt.displayName = 'PageArt';
