import React, { useRef, useCallback, useEffect } from 'react';
import {
  ToolType,
  BrushSettings,
  Point,
  CanvasDimensions,
  CanvasSelection,
  CanvasColorMode,
  DirtyRect,
  LayerItem,
  VectorStroke,
} from '../../types/editor';
import { PerspectiveRuler, StraightRuler, ConstraintAxis } from '../../types/perspective';
import { QuickShapePreviewState } from '../../utils/quickShapeEngine';
import { useToolStore, useUiStore, uiStoreActions } from '../../stores';
import { multiplayerService } from '../../services/multiplayerService';
import { recoveryService } from '../../services/recoveryService';
import { artworkTimeTracker } from '../../utils/artworkTimeTracker';
import { screenToCanvas } from '../../utils/canvasUtils';
import {
  evaluatePenPressureCurve,
  resolveEffectiveBrushPressureCurve,
} from '../../utils/pressureCurve';
import {
  NativeCommittedStrokePoint,
  NativeStrokeCommittedEvent,
  subscribeNativeCollabLiveStrokeCancel,
  subscribeNativeCollabLiveStrokeChunk,
  subscribeNativeCollabLiveStrokeStart,
  subscribeNativeStrokeCommitted,
} from '../../utils/nativeEngineBridge';
import { useNativeQuickShape } from './useNativeQuickShape';
import {
  CollabStrokeFinishOptions,
  CollabStrokeStartExtras,
  LastStrokeEndState,
  PushHistoryStepFn,
} from './types';

function nativePointToPoint(p: NativeCommittedStrokePoint): Point {
  return {
    x: p.x,
    y: p.y,
    pressure: p.pressure,
    width: p.width,
    tiltX: p.tiltX,
    tiltY: p.tiltY,
    twist: p.twist,
    timestamp: p.timestampMs,
    isCorner: p.isCorner,
  };
}

/**
 * Mirrors one committed native stroke to peers.
 * - Mask strokes send the layer mask (raster tiles never carry mask pixels).
 * - Raster strokes send EXACTLY the tiles the stroke changed (`touchedCoords`, including tiles it
 *   cleared, which go out as `TILE_CODEC_EMPTY`). The dirty-rect AABB is only a fallback for an
 *   older engine: for diagonal or symmetric strokes it would also ship untouched tiles, and its
 *   empty ones as tombstones that erase other peers' pixels.
 * - `collabCaptureId` makes Rust encode the tiles exactly as this commit left them.
 */
export function syncCommittedNativeStroke(
  ev: Pick<
    NativeStrokeCommittedEvent,
    'layerId' | 'dirtyRect' | 'isMask' | 'touchedCoords' | 'collabCaptureId'
  >,
  strokeId: string,
  docId: string | null,
  onQueued?: () => void
): void {
  const layerId = ev.layerId;
  if (ev.isMask === true) {
    multiplayerService.markStrokeTileCommit(strokeId, 0, layerId);
    multiplayerService.sendNativeLayerMask(layerId, undefined, undefined, docId);
    onQueued?.();
    return;
  }
  if (Array.isArray(ev.touchedCoords)) {
    if (ev.touchedCoords.length === 0) {
      multiplayerService.markStrokeTileCommit(strokeId, 0, layerId);
      onQueued?.();
      return;
    }
    multiplayerService.streamNativeLayerTiles(layerId, {
      coords: ev.touchedCoords,
      strokeId,
      docId,
      ...(typeof ev.collabCaptureId === 'number' ? { captureId: ev.collabCaptureId } : {}),
      onQueued,
    });
    return;
  }
  multiplayerService.streamNativeDirtyRectTiles(layerId, ev.dirtyRect, {
    strokeId,
    docId,
    onQueued,
  });
}

export interface UseBrushStrokeSessionParams {
  disabled: boolean;
  activeSessionId?: string | null;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  isDrawingRef: React.MutableRefObject<boolean>;
  lastStrokeEndRef: React.MutableRefObject<LastStrokeEndState | null>;
  panRef: React.MutableRefObject<{ x: number; y: number }>;
  zoomRef: React.MutableRefObject<number>;
  rotationRef: React.MutableRefObject<number>;
  flipXRef: React.MutableRefObject<boolean>;
  flipYRef: React.MutableRefObject<boolean>;
  toolOverrideRef: React.MutableRefObject<ToolType | undefined>;
  brushSettingsOverrideRef: React.MutableRefObject<BrushSettings | undefined>;
  colorModeRef: React.MutableRefObject<CanvasColorMode>;
  activeLayerIdRef: React.MutableRefObject<string>;
  activeLayerLockedRef: React.MutableRefObject<boolean>;
  activeLayerVisibleRef: React.MutableRefObject<boolean>;
  dimensionsRef: React.MutableRefObject<CanvasDimensions>;
  selectionRef: React.MutableRefObject<CanvasSelection | null>;
  isMaskModeRef: React.MutableRefObject<boolean>;
  layersRef: React.MutableRefObject<LayerItem[] | undefined>;
  rulerRef: React.MutableRefObject<PerspectiveRuler | null | undefined>;
  straightRulerRef?: React.MutableRefObject<StraightRuler | null | undefined>;
  onActiveConstraintAxisChangeRef: React.MutableRefObject<
    ((axis: ConstraintAxis | null) => void) | undefined
  >;
  onQuickShapePreviewChangeRef?: React.MutableRefObject<
    ((preview: QuickShapePreviewState | null) => void) | undefined
  >;
  onUpdateLayerThumbnail: (layerId: string) => void;
  onUpdateMaskThumbnailRef: React.MutableRefObject<
    ((layerId: string, immediate?: boolean, skipVersionBump?: boolean) => void) | undefined
  >;
  onCollabStrokeStartRef: React.MutableRefObject<
    | ((
        strokeId: string,
        layerId: string,
        brushSettings: BrushSettings,
        tool: ToolType,
        startPoint: Point,
        extras?: CollabStrokeStartExtras
      ) => void)
    | undefined
  >;
  onCollabStrokeChunkRef: React.MutableRefObject<
    ((strokeId: string, points: Point[]) => void) | undefined
  >;
  onCollabStrokeFinishRef: React.MutableRefObject<
    | ((
        strokeId: string,
        layerId: string,
        endPoint: Point,
        dirtyRect?: DirtyRect,
        vectorStroke?: VectorStroke,
        options?: CollabStrokeFinishOptions
      ) => void)
    | undefined
  >;
  onCollabCursorMoveRef: React.MutableRefObject<
    ((x: number, y: number, isDrawing: boolean, tool: ToolType) => void) | undefined
  >;
  pushHistoryStep: PushHistoryStepFn;
  flushPendingHistoryTasks: () => void;
  enqueueHistoryTask: (task: () => void) => void;
}

export interface UseBrushStrokeSessionResult {
  abortActiveStroke: () => void;
  handlePointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  handlePointerEnter: () => void;
  handlePointerLeave: () => void;
}

/**
 * Phase 5 Stroke Session Coordinator:
 * - 100% of raster, vector & layer-mask brush strokes execute natively in Rust + wgpu (`crates/ink-engine`).
 * - This hook bridges native Rust stroke commits (`native-engine://stroke-committed`) into
 *   artwork time tracking, Shift+click anchor memory, and collaborative multiplayer sync.
 */
export function useBrushStrokeSession(
  params: UseBrushStrokeSessionParams
): UseBrushStrokeSessionResult {
  const {
    disabled,
    activeSessionId,
    viewportRef,
    isDrawingRef,
    panRef,
    zoomRef,
    rotationRef,
    flipXRef,
    flipYRef,
    toolOverrideRef,
    brushSettingsOverrideRef,
    dimensionsRef,
    onActiveConstraintAxisChangeRef,
    onQuickShapePreviewChangeRef,
  } = params;

  const paramsRef = useRef<UseBrushStrokeSessionParams>(params);
  paramsRef.current = params;

  const pointerRef = useRef<{
    cachedRect: DOMRect | null;
    statRaf: number | null;
    pendingStat: { x: number | null; y: number | null; pressure: number } | null;
  }>({ cachedRect: null, statRaf: null, pendingStat: null });

  /**
   * Native strokes announced live (STROKE_START already sent from the engine's live-stroke
   * event) and their latest streamed point: the commit must not announce them again, and a
   * cancel must tell peers to drop the draft.
   */
  const liveStartedStrokeIdsRef = useRef<Map<string, { layerId: string; last: Point }>>(new Map());

  const getTool = useCallback(
    (): ToolType => toolOverrideRef.current ?? useToolStore.getState().tool,
    [toolOverrideRef]
  );

  const getBrushSettings = useCallback(
    (): BrushSettings =>
      brushSettingsOverrideRef.current ?? useToolStore.getState().brushSettings,
    [brushSettingsOverrideRef]
  );

  useNativeQuickShape({
    zoomRef,
    getBrushSettings,
    onPreviewChangeRef: onQuickShapePreviewChangeRef,
  });

  const dispatchPointerStat = useCallback(
    (x: number | null, y: number | null, pressure: number) => {
      const s = pointerRef.current;
      s.pendingStat = { x, y, pressure };
      if (s.statRaf !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        s.statRaf = requestAnimationFrame(() => {
          s.statRaf = null;
          const detail = s.pendingStat;
          if (detail && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('canvas-pointer-stat', { detail }));
          }
        });
      }
    },
    []
  );

  const getCanvasPoint = useCallback(
    (e: React.PointerEvent<HTMLElement> | PointerEvent): Point => {
      const s = pointerRef.current;
      const vp = viewportRef.current;
      const rect = s.cachedRect ?? vp?.getBoundingClientRect() ?? null;
      const dims = dimensionsRef.current;
      const pos = rect
        ? screenToCanvas(
            e.clientX,
            e.clientY,
            rect,
            panRef.current,
            zoomRef.current,
            rotationRef.current,
            dims,
            flipXRef.current,
            flipYRef.current
          )
        : { x: e.clientX, y: e.clientY };
      const bs = getBrushSettings();
      const rawPressure =
        e.pointerType === 'mouse' ? 0.8 : Math.max(0.02, Math.min(1, e.pressure || 0.5));
      const globalCurve = useUiStore.getState().appSettings.pressureCurve;
      const mappedPressure =
        bs.usePressure !== false
          ? evaluatePenPressureCurve(
              rawPressure,
              {
                pressureCurve: resolveEffectiveBrushPressureCurve(bs),
                pressureCurveGamma: bs.pressureCurveGamma,
                pressureInputMin: bs.pressureInputMin,
                pressureInputMax: bs.pressureInputMax,
                ignoreGlobalPressureCurve: bs.ignoreGlobalPressureCurve,
              },
              globalCurve
            )
          : rawPressure;
      const minF = bs.minSizeFactor ?? 0.1;
      const width =
        bs.usePressure !== false
          ? Math.max(0.5, (bs.size || 10) * (minF + (1 - minF) * mappedPressure))
          : Math.max(0.5, bs.size || 10);
      return {
        x: pos.x,
        y: pos.y,
        pressure: mappedPressure,
        width,
        tiltX: e.tiltX ?? 0,
        tiltY: e.tiltY ?? 0,
        twist: e.twist ?? 0,
        timestamp: e.timeStamp || performance.now(),
      };
    },
    [dimensionsRef, flipXRef, flipYRef, getBrushSettings, panRef, rotationRef, viewportRef, zoomRef]
  );

  const abortActiveStroke = useCallback(() => {
    isDrawingRef.current = false;
    onActiveConstraintAxisChangeRef.current?.(null);
    onQuickShapePreviewChangeRef?.current?.(null);
    recoveryService.setDrawingActive(false);
    uiStoreActions.setIsDrawing(false);
  }, [isDrawingRef, onActiveConstraintAxisChangeRef, onQuickShapePreviewChangeRef]);

  useEffect(() => {
    if (disabled) {
      abortActiveStroke();
    }
  }, [disabled, abortActiveStroke]);

  useEffect(() => {
    const handleResize = () => {
      pointerRef.current.cachedRect = null;
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleResize, true);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleResize, true);
    };
  }, []);

  useEffect(() => {
    return () => {
      abortActiveStroke();
      const s = pointerRef.current;
      if (s.statRaf !== null) {
        cancelAnimationFrame(s.statRaf);
        s.statRaf = null;
      }
      recoveryService.setDrawingActive(false);
      uiStoreActions.setIsDrawing(false);
    };
  }, [activeSessionId, abortActiveStroke]);

  useEffect(() => {
    const handleFocusLoss = () => {
      if (isDrawingRef.current) {
        abortActiveStroke();
      }
      if (recoveryService.getIsDrawingActive()) {
        recoveryService.notifyNativeStrokeEnd();
      }
    };
    window.addEventListener('blur', handleFocusLoss);
    return () => {
      window.removeEventListener('blur', handleFocusLoss);
    };
  }, [abortActiveStroke, isDrawingRef]);

  // Subscribe to committed native Rust DX12 strokes for artwork stats, Shift+click anchor & collab sync
  useEffect(() => {
    const unsubCommitted = subscribeNativeStrokeCommitted((ev) => {
      const curDocId = paramsRef.current.activeSessionId;
      if (curDocId && ev.docId && ev.docId !== curDocId) return;
      artworkTimeTracker.recordArtworkAction();
      const rawPts = ev.points;
      const newLine = ev.lineChange?.removed.length === 0 ? ev.lineChange.added[0]?.stroke : null;
      const drawn = newLine?.knots ?? rawPts;
      if (drawn && drawn.length > 0) {
        const rawLast = drawn[drawn.length - 1];
        paramsRef.current.lastStrokeEndRef.current = {
          x: rawLast.x,
          y: rawLast.y,
          pressure: rawLast.pressure,
          width: rawLast.width,
          layerId: ev.layerId,
        };
      }
      // Avoid allocating/mapping point arrays when not in a multiplayer session
      if (!multiplayerService.isConnected()) return;

      // Real history stroke id (`stroke-<seed>`), so a peer's selective undo can address it.
      const strokeId = ev.strokeId || ev.entryId || `native-${Date.now()}`;
      const layerId = ev.layerId;
      const dirtyRect = ev.dirtyRect;
      const docId = ev.docId ?? null;
      const onStart = paramsRef.current.onCollabStrokeStartRef.current;
      const onFinish = paramsRef.current.onCollabStrokeFinishRef.current;

      const live = liveStartedStrokeIdsRef.current.get(strokeId);
      if (ev.lineChange) {
        liveStartedStrokeIdsRef.current.delete(strokeId);
        // `useDrawingHistory` sends the lines. The draft of an eraser leaves nothing behind.
        if (live && ev.lineChange.removed.length > 0) {
          onFinish?.(strokeId, layerId, live.last, undefined, undefined, {
            expectedTileCount: 0,
            cancelled: true,
          });
        }
        return;
      }
      if (live) {
        // Already announced (and streamed) live: no second STROKE_START. STROKE_FINISH follows
        // the stroke's tiles on the wire so peers can hand the draft over to them atomically.
        liveStartedStrokeIdsRef.current.delete(strokeId);
        const end = rawPts && rawPts.length > 0 ? nativePointToPoint(rawPts[rawPts.length - 1]) : live.last;
        syncCommittedNativeStroke(ev, strokeId, docId, () => {
          paramsRef.current.onCollabStrokeFinishRef.current?.(strokeId, layerId, end, dirtyRect);
        });
        return;
      }

      if (!rawPts || rawPts.length === 0 || !onStart || !onFinish) {
        // No stroke endpoints to announce: the pixels must still reach peers.
        syncCommittedNativeStroke(ev, strokeId, docId);
        return;
      }

      const first = nativePointToPoint(rawPts[0]);
      const last = nativePointToPoint(rawPts[rawPts.length - 1]);
      const bs = getBrushSettings();
      const tool = getTool();
      // Not announced live (e.g. a mask stroke, or collab points were off): announce it now; the
      // pixels themselves travel as tiles, so peers draw no draft for it.
      onStart(strokeId, layerId, bs, tool, first, { noDraft: true });
      // STROKE_FINISH is emitted only once the stroke's tiles are queued, so it is ordered after
      // them on the wire and carries the exact expected tile count.
      syncCommittedNativeStroke(ev, strokeId, docId, () => {
        paramsRef.current.onCollabStrokeFinishRef.current?.(strokeId, layerId, last, dirtyRect);
      });
    });
    // Live strokes (collab sessions only): the engine streams the stabilized points while the
    // pen is down, so peers draw a live draft at the right place in their layer stack.
    const isOtherDoc = (docId?: string | null) => {
      const curDocId = paramsRef.current.activeSessionId;
      return Boolean(curDocId && docId && docId !== curDocId);
    };
    const unsubLiveStart = subscribeNativeCollabLiveStrokeStart((ev) => {
      if (isOtherDoc(ev.docId) || !multiplayerService.isConnected()) return;
      const onStart = paramsRef.current.onCollabStrokeStartRef.current;
      if (!onStart || !ev.strokeId) return;
      const first = nativePointToPoint(ev.firstPoint);
      onStart(ev.strokeId, ev.layerId, getBrushSettings(), getTool(), first, {
        symmetryRuler: ev.symmetryRuler ?? null,
      });
      liveStartedStrokeIdsRef.current.set(ev.strokeId, { layerId: ev.layerId, last: first });
    });
    const unsubLiveChunk = subscribeNativeCollabLiveStrokeChunk((ev) => {
      const live = liveStartedStrokeIdsRef.current.get(ev.strokeId);
      if (!live || !ev.points || ev.points.length === 0) return;
      const pts = ev.points.map(nativePointToPoint);
      live.last = pts[pts.length - 1];
      paramsRef.current.onCollabStrokeChunkRef.current?.(ev.strokeId, pts);
    });
    const unsubLiveCancel = subscribeNativeCollabLiveStrokeCancel((ev) => {
      const live = liveStartedStrokeIdsRef.current.get(ev.strokeId);
      if (!live) return;
      liveStartedStrokeIdsRef.current.delete(ev.strokeId);
      paramsRef.current.onCollabStrokeFinishRef.current?.(
        ev.strokeId,
        live.layerId,
        live.last,
        undefined,
        undefined,
        { expectedTileCount: 0, cancelled: true }
      );
    });
    return () => {
      unsubCommitted();
      unsubLiveStart();
      unsubLiveChunk();
      unsubLiveCancel();
    };
  }, [getBrushSettings, getTool]);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const pt = getCanvasPoint(e);
      dispatchPointerStat(
        Number.isFinite(pt.x) ? Math.round(pt.x) : null,
        Number.isFinite(pt.y) ? Math.round(pt.y) : null,
        pt.pressure
      );
      paramsRef.current.onCollabCursorMoveRef.current?.(
        pt.x,
        pt.y,
        isDrawingRef.current,
        getTool()
      );
    },
    [dispatchPointerStat, getCanvasPoint, getTool, isDrawingRef]
  );

  const handlePointerEnter = useCallback(() => {
    pointerRef.current.cachedRect = viewportRef.current?.getBoundingClientRect() ?? null;
  }, [viewportRef]);

  const handlePointerLeave = useCallback(() => {
    if (!isDrawingRef.current) {
      dispatchPointerStat(null, null, 0);
      // Hide our ghost cursor on peers' canvases (no-op while the native pointer stream is live;
      // the Rust engine reports hover-leave itself in that case).
      if (multiplayerService.isConnected()) {
        multiplayerService.sendCursorHide();
      }
    }
  }, [dispatchPointerStat, isDrawingRef]);

  return {
    abortActiveStroke,
    handlePointerMove,
    handlePointerEnter,
    handlePointerLeave,
  };
}
