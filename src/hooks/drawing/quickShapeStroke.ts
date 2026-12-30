import type { Point } from '../../types/editor';
import {
  QUICK_SHAPE_HOLD_TOLERANCE_SCREEN_PX,
  QuickShapePreviewState,
  QuickShapeSession,
  Vec2,
  buildQuickShapePreview,
  createQuickShapeSession,
  extractQuickShapeStrokeStyle,
  playQuickShapeSnapClick,
  recognizeQuickShape,
  sampleQuickShapePoints,
  updateQuickShapeFromDrag,
} from '../../utils/quickShapeEngine';

export interface QuickShapePen extends Vec2 {
  shiftKey: boolean;
  altKey: boolean;
}

/** A held stroke that became a shape: the pen now adjusts it, Shift and Alt change how. */
export class QuickShapeStroke {
  private constructor(
    private readonly session: QuickShapeSession,
    private pen: QuickShapePen
  ) {}

  /** Null when the stroke does not look like any shape. */
  static recognize(
    points: Point[],
    pen: QuickShapePen,
    brushSize: number,
    zoom: number
  ): QuickShapeStroke | null {
    const tolerance = QUICK_SHAPE_HOLD_TOLERANCE_SCREEN_PX / Math.max(0.1, zoom);
    const found = recognizeQuickShape(points, tolerance);
    if (!found) return null;
    const style = extractQuickShapeStrokeStyle(points, brushSize);
    const stroke = new QuickShapeStroke(createQuickShapeSession(found.shape, pen, style), pen);
    if (pen.shiftKey || pen.altKey) stroke.drag(pen, zoom);
    playQuickShapeSnapClick();
    return stroke;
  }

  drag(pen: QuickShapePen, zoom: number): void {
    this.pen = pen;
    updateQuickShapeFromDrag(this.session, pen, pen, zoom);
  }

  /** Shift or Alt changed while the pen rests. False when nothing changed. */
  setModifiers(shiftKey: boolean, altKey: boolean, zoom: number): boolean {
    if (this.pen.shiftKey === shiftKey && this.pen.altKey === altKey) return false;
    this.drag({ ...this.pen, shiftKey, altKey }, zoom);
    return true;
  }

  points(): Point[] {
    return sampleQuickShapePoints(this.session.currentShape, this.session.style);
  }

  preview(): QuickShapePreviewState {
    return buildQuickShapePreview(this.session);
  }
}

/** Calls back when Shift, Alt or Escape is pressed while a shape is held. Returns the cleanup. */
export function listenQuickShapeKeys(
  onModifiers: (shiftKey: boolean, altKey: boolean) => void,
  onCancel: () => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handleKey = (ev: KeyboardEvent) => {
    if (ev.type === 'keydown' && ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      onCancel();
    } else if (ev.key === 'Shift' || ev.key === 'Alt') {
      onModifiers(ev.shiftKey, ev.altKey);
    }
  };
  window.addEventListener('keydown', handleKey, true);
  window.addEventListener('keyup', handleKey, true);
  return () => {
    window.removeEventListener('keydown', handleKey, true);
    window.removeEventListener('keyup', handleKey, true);
  };
}
