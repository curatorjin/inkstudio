import type { RefObject } from 'react';

export interface ReaderViewHandle {
  /** Returns whether the key was used. */
  handleKey: (e: KeyboardEvent) => boolean;
}

export interface ReaderViewProps {
  /** Index of the page being read. */
  current: number;
  onCurrentChange: (index: number) => void;
  /** The mouse rests: nothing but the comic is shown. */
  isIdle: boolean;
  handleRef: RefObject<ReaderViewHandle | null>;
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
