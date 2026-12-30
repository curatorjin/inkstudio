import React, { useCallback, useEffect, useRef } from 'react';
import type {
  CanvasDimensions,
  CanvasSelection,
  LayerItem,
  Point2D,
  TextLayerData,
} from '../../types/editor';
import { documentStoreActions } from '../../stores';
import { documentStore } from '../../utils/documentStore';
import { guardCollabEdit } from '../../utils/collabEditGuard';
import {
  startLayerMoveDrag,
  type LayerMoveDrag,
  type LayerMoveSteps,
} from '../../utils/layerMoveDrag';
import {
  nativeSelectionLiftFloating,
  nativeSelectionMoveFloating,
  nativeTransformBegin,
  nativeTransformCancel,
  nativeTransformCommit,
  nativeTransformUpdate,
  whenNativeVectorRasterIdle,
  type NativeTransformUpdatePayload,
} from '../../utils/nativeEngineBridge';
import { selectionMetaToCanvasSelection } from '../../utils/selectionUtils';
import { measureDrawnText } from '../../utils/vectorLayerRenderer';
import { getEffectiveLockReason, getLockToastMessage } from '../layerManager/layerTreeOps';
import { t } from '../../i18n';

/** Screen pixels the pointer must travel before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 3;

export interface UseMoveToolParams {
  dimensions: CanvasDimensions;
  layers: LayerItem[];
  activeLayer: LayerItem | undefined;
  activeLayerId: string;
  selectedLayerIds: string[];
  selection: CanvasSelection | null;
  setSelection: React.Dispatch<React.SetStateAction<CanvasSelection | null>>;
  flushPendingHistoryTasks?: () => void;
  updateLayerThumbnail: (layerId: string, immediate?: boolean) => void;
  upsertTextLayer: (
    textData: TextLayerData,
    editingLayerId?: string | null,
    layerName?: string
  ) => LayerItem;
  showToast: (msg: string) => void;
}

export interface UseMoveToolResult {
  handleMovePointerDown: (e: React.PointerEvent<HTMLElement>, pt: Point2D) => void;
  handleMovePointerMove: (e: React.PointerEvent<HTMLElement>, pt: Point2D) => void;
  handleMovePointerUp: () => void;
}

/** Whole pixels, so nothing is resampled. Shift keeps to the longer axis. */
export function computeMoveOffset(from: Point2D, to: Point2D, isStraight: boolean): Point2D {
  const x = Math.round(to.x - from.x);
  const y = Math.round(to.y - from.y);
  if (!isStraight) return { x, y };
  return Math.abs(x) >= Math.abs(y) ? { x, y: 0 } : { x: 0, y };
}

/** Moves whole layers, or the selected pixels of a raster layer, by dragging on the canvas. */
export function useMoveTool({
  dimensions,
  layers,
  activeLayer,
  activeLayerId,
  selectedLayerIds,
  selection,
  setSelection,
  flushPendingHistoryTasks,
  updateLayerThumbnail,
  upsertTextLayer,
  showToast,
}: UseMoveToolParams): UseMoveToolResult {
  // A drag may wait for the one before it, which changes both
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const pressRef = useRef<{
    start: Point2D;
    clientX: number;
    clientY: number;
    steps: LayerMoveSteps;
    drag: LayerMoveDrag | null;
  } | null>(null);

  /** The pixels keep floating after the drag, like when a selection tool drags them. */
  const selectionSteps = (): LayerMoveSteps => {
    const docId = documentStore.getActiveDocumentId();
    let origin: Point2D = { x: 0, y: 0 };
    const moveTo = async (dx: number, dy: number) => {
      const x = origin.x + dx;
      const y = origin.y + dy;
      await nativeSelectionMoveFloating(x, y, docId);
      setSelection((prev) =>
        prev?.floating
          ? { ...prev, bounds: { ...prev.bounds, x, y }, floating: { ...prev.floating, x, y } }
          : prev
      );
    };
    return {
      begin: async () => {
        const current = selectionRef.current;
        if (current?.floating) {
          origin = current.floating;
          return true;
        }
        const meta = await nativeSelectionLiftFloating(activeLayerId, docId);
        const lifted = selectionMetaToCanvasSelection(meta);
        if (!lifted?.floating) {
          showToast(t('Nothing to move on this layer'));
          return false;
        }
        origin = lifted.floating;
        setSelection(lifted);
        return true;
      },
      moveTo,
      finish: async () => {},
      cancel: () => moveTo(0, 0),
    };
  };

  const layerSteps = (targets: string[]): LayerMoveSteps => {
    const docId = documentStore.getActiveDocumentId();
    let payloadAt: (dx: number, dy: number) => NativeTransformUpdatePayload;
    let movedText: LayerItem | null = null;
    return {
      begin: async () => {
        // A text on its way to the engine has to be there first
        await whenNativeVectorRasterIdle();
        const snap = await nativeTransformBegin('affine', targets, true).catch(() => null);
        if (!snap?.active) {
          showToast(t('Nothing to move on this layer'));
          return false;
        }
        const { affine, sourceBounds } = snap;
        payloadAt = (dx, dy) => ({
          mode: 'affine',
          affine: { ...affine, x: affine.x + dx, y: affine.y + dy },
        });
        // Text that still looks as its data says is drawn again at the new place, so it can be
        // edited there. Imported or transformed text would lose its look, so only its pixels move.
        const single = targets.length === 1 ? layersRef.current.find((l) => l.id === targets[0]) : undefined;
        const drawn =
          single?.type === 'text' && single.textData
            ? measureDrawnText(single.textData, dimensions)
            : null;
        const isSame = (key: 'x' | 'y' | 'width' | 'height') =>
          drawn !== null && Math.abs(drawn[key] - sourceBounds[key]) <= 1;
        if (single && isSame('x') && isSame('y') && isSame('width') && isSame('height')) {
          movedText = single;
        }
        return true;
      },
      moveTo: (dx, dy) => nativeTransformUpdate(payloadAt(dx, dy)),
      finish: async (dx, dy) => {
        // Another participant may have locked a layer during the drag
        if (!guardCollabEdit(targets)) {
          await nativeTransformCancel();
          return;
        }
        if (movedText?.textData) {
          const { id, name, textData } = movedText;
          await nativeTransformCancel();
          // The cancel is only queued. This answers after it, so it cannot undo the new drawing.
          await nativeTransformUpdate(payloadAt(0, 0)).catch(() => {});
          upsertTextLayer({ ...textData, x: textData.x + dx, y: textData.y + dy }, id, name);
          await whenNativeVectorRasterIdle();
        } else {
          const res = await nativeTransformCommit(docId);
          for (const id of res?.layerIds?.length ? res.layerIds : targets) {
            updateLayerThumbnail(id, true);
          }
        }
        if (docId) documentStoreActions.markDocumentDirty(docId, true);
      },
      cancel: () => nativeTransformCancel(),
    };
  };

  const handleMovePointerDown = (e: React.PointerEvent<HTMLElement>, pt: Point2D) => {
    e.preventDefault();
    pressRef.current?.drag?.finish();
    pressRef.current = null;
    if (!activeLayer) {
      showToast(t('Select a layer to move'));
      return;
    }
    const movesSelection =
      selection && !selection.isDraftPreview && (selection.floating || activeLayer.type === 'raster');
    const targets = movesSelection
      ? [selection.floating?.layerId || activeLayerId]
      : selectedLayerIds.length > 1
        ? selectedLayerIds
        : [activeLayerId];
    const lockReason = getEffectiveLockReason(layers, movesSelection ? targets[0] : activeLayerId);
    if (lockReason) {
      showToast(getLockToastMessage(lockReason));
      return;
    }
    if (!guardCollabEdit(targets)) return;
    pressRef.current = {
      start: pt,
      clientX: e.clientX,
      clientY: e.clientY,
      steps: movesSelection ? selectionSteps() : layerSteps(targets),
      drag: null,
    };
  };

  const handleMovePointerMove = (e: React.PointerEvent<HTMLElement>, pt: Point2D) => {
    const press = pressRef.current;
    if (!press) return;
    if (!press.drag) {
      const distance = Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY);
      if (distance < DRAG_THRESHOLD_PX) return;
      flushPendingHistoryTasks?.();
      press.drag = startLayerMoveDrag(press.steps);
    }
    const offset = computeMoveOffset(press.start, pt, e.shiftKey);
    press.drag.setOffset(offset.x, offset.y);
  };

  const handleMovePointerUp = useCallback(() => {
    pressRef.current?.drag?.finish();
    pressRef.current = null;
  }, []);

  // Escape puts everything back while the button is still down
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !pressRef.current?.drag) return;
      ev.preventDefault();
      ev.stopPropagation();
      pressRef.current.drag.cancel();
      pressRef.current = null;
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  return { handleMovePointerDown, handleMovePointerMove, handleMovePointerUp };
}
