import type { Point2D, VectorStroke } from '../types/editor';
import type { Box } from '../utils/lineEdit';
import { createStore } from './createStore';

export interface LineSelectionState {
  layerId: string | null;
  /** Lines of the layer as they look now, also in the middle of an edit. */
  lines: VectorStroke[];
  /** Ids of the selected lines. */
  selected: string[];
  /** Selected knots of the selected lines. */
  knots: Record<string, number[]>;
  hoverId: string | null;
  cursor: Point2D | null;
  box: Box | null;
}

/** What the Edit Lines tool shows and changes. */
export const useLineSelectionStore = createStore<LineSelectionState>(() => ({
  layerId: null,
  lines: [],
  selected: [],
  knots: {},
  hoverId: null,
  cursor: null,
  box: null,
}));

export function getSelectedLines({ lines, selected }: LineSelectionState): VectorStroke[] {
  return selected.length ? lines.filter((l) => selected.includes(l.id)) : [];
}
