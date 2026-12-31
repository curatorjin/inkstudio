import React, { useCallback, useEffect, useRef } from 'react';
import type { LayerItem, Point2D, VectorStroke } from '../../types/editor';
import { isPixelOnlyVectorLayer } from '../../types/editor';
import { t } from '../../i18n';
import { interactiveToolBridge, useToolStore } from '../../stores';
import { getSelectedLines, useLineSelectionStore } from '../../stores/useLineSelectionStore';
import { documentStore } from '../../utils/documentStore';
import { guardCollabEdit } from '../../utils/collabEditGuard';
import {
  boxBetween,
  dabLine,
  hitLine,
  insertKnot,
  isLineInBox,
  knotsInBox,
  moveKnots,
  removeKnots,
  simplifyLine,
  toggleCorners,
  type LineBrushKind,
} from '../../utils/lineEdit';
import {
  nativeEditVectorLayer,
  nativePreviewVectorEdit,
  setNativeVectorEraserMode,
  subscribeNativeCanvasActive,
} from '../../utils/nativeEngineBridge';
import { applyStrokeListChange, strokeListChange } from '../../utils/vectorEngine';
import { publishLineChange, subscribeLinesChanged } from '../../utils/vectorLineSync';
import { getEffectiveLockReason, getLockToastMessage } from '../layerManager/layerTreeOps';

const TOOL = 'edit-lines';
const HIT_RADIUS = 8;
const DRAG_START = 3;
/** Quiet time after which changes from sliders become one undo step. */
const SETTLE_MS = 400;

export interface UseLineEditToolParams {
  docId: string | null;
  layers: LayerItem[];
  activeLayer: LayerItem | undefined;
  activeLayerId: string;
  zoomRef: React.MutableRefObject<number>;
  flushPendingHistoryTasks?: () => void;
  isLayerEffectivelyVisible: (layer: LayerItem) => boolean;
  getCanvasCoords: (e: React.PointerEvent<HTMLElement> | PointerEvent) => Point2D;
  updateLayerThumbnail: (layerId: string, immediate?: boolean) => void;
  showToast?: (msg: string) => void;
}

export type LineEdit = (line: VectorStroke) => VectorStroke | null;

/** What the panels do with the selected lines. */
export interface LineEditActions {
  /** Changes the selected lines. `isLive`: a slider is moving, so more of the same follows. */
  apply: (edit: LineEdit, label: string, isLive?: boolean) => void;
  removeSelected: () => void;
  toggleCorners: () => void;
}

/** An edit that is only previewed so far. */
interface Draft {
  docId: string;
  layer: LayerItem;
  before: VectorStroke[];
  label: string;
}

type Drag = { start: Point2D; last: Point2D; lines: VectorStroke[]; isMoving: boolean } & (
  | { kind: 'knots'; deselect?: boolean }
  | { kind: 'lines'; deselect?: string }
  | { kind: 'box'; adds: boolean }
  | { kind: 'brush'; brush: LineBrushKind }
);

export function useLineEditTool(params: UseLineEditToolParams) {
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const { docId, activeLayer, activeLayerId, getCanvasCoords, zoomRef } = params;

  const draftRef = useRef<Draft | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const settleTimerRef = useRef(0);
  const lastClickRef = useRef({ time: 0, x: 0, y: 0 });
  const previewRef = useRef<{ isBusy: boolean; next: (() => Promise<void>) | null }>({
    isBusy: false,
    next: null,
  });

  /** Shows the lines of the active layer and forgets the selection of those that are gone. */
  const sync = useCallback(() => {
    if (draftRef.current) return;
    const { activeLayer: layer } = paramsRef.current;
    const isOn = useToolStore.getState().tool === TOOL;
    const lines = (isOn && layer?.type === 'vector' && layer.vectorStrokes) || [];
    const layerId = isOn && layer ? layer.id : null;
    useLineSelectionStore.setState((prev) => {
      if (prev.layerId !== layerId) {
        return { layerId, lines, selected: [], knots: {}, hoverId: null, box: null };
      }
      const selected = prev.selected.filter((id) => lines.some((l) => l.id === id));
      const knots = Object.fromEntries(
        Object.entries(prev.knots).filter(([id]) => {
          const count = (list: VectorStroke[]) => list.find((l) => l.id === id)?.knots.length;
          return selected.includes(id) && count(lines) === count(prev.lines);
        })
      );
      return { lines, selected, knots };
    });
  }, []);

  const sendPreview = useCallback((send: () => Promise<void>) => {
    const queue = previewRef.current;
    queue.next = send;
    if (queue.isBusy) return;
    queue.isBusy = true;
    void (async () => {
      while (queue.next) {
        const run = queue.next;
        queue.next = null;
        await run().catch(() => {});
      }
      queue.isBusy = false;
    })();
  }, []);

  /** The layer to edit, or nothing after telling the user why not. */
  const getTarget = useCallback((): Pick<Draft, 'docId' | 'layer'> | null => {
    const { layers, activeLayer: layer, isLayerEffectivelyVisible, showToast } = paramsRef.current;
    const docId = documentStore.getActiveDocumentId();
    if (!docId) return null;
    const lockReason = getEffectiveLockReason(layers, layer?.id);
    if (lockReason) {
      showToast?.(getLockToastMessage(lockReason));
      return null;
    }
    if (!layer || layer.type !== 'vector' || isPixelOnlyVectorLayer(layer)) {
      showToast?.(t('Select a vector layer to edit its lines'));
      return null;
    }
    if (!isLayerEffectivelyVisible(layer)) {
      showToast?.(t('The layer is hidden'));
      return null;
    }
    return guardCollabEdit(layer.id) ? { docId, layer } : null;
  }, []);

  const finish = useCallback(() => {
    window.clearTimeout(settleTimerRef.current);
    const draft = draftRef.current;
    if (!draft) return;
    draftRef.current = null;
    previewRef.current.next = null;
    const { docId, before, label } = draft;
    const { layers, flushPendingHistoryTasks, updateLayerThumbnail } = paramsRef.current;
    const isOpen = documentStore.getActiveDocumentId() === docId;
    const layer = (isOpen && layers.find((l) => l.id === draft.layer.id)) || draft.layer;
    const change = strokeListChange(before, useLineSelectionStore.getState().lines);
    if (change.removed.length + change.added.length === 0) {
      void nativePreviewVectorEdit(docId, layer.id, null).catch(() => {});
      sync();
      return;
    }
    flushPendingHistoryTasks?.();
    // Other people may have changed other lines in the meantime.
    const current = layer.vectorStrokes ?? [];
    const after = applyStrokeListChange(current, change);
    layer.vectorStrokes = after;
    void nativeEditVectorLayer({ docId, layerId: layer.id, before: current, after, label })
      .then(() => updateLayerThumbnail(layer.id, true))
      .catch((err) => console.warn('[Vector] Changing the lines failed:', err));
    publishLineChange(layer.id, change, after);
    sync();
  }, [sync]);

  const cancel = useCallback(() => {
    window.clearTimeout(settleTimerRef.current);
    dragRef.current = null;
    const draft = draftRef.current;
    draftRef.current = null;
    useLineSelectionStore.setState({ box: null });
    if (draft) {
      sendPreview(() => nativePreviewVectorEdit(draft.docId, draft.layer.id, null));
      sync();
    }
  }, [sendPreview, sync]);

  /** Starts an edit, or goes on with the one that has the same label. */
  const begin = useCallback(
    (label: string): boolean => {
      if (draftRef.current?.label === label) return true;
      finish();
      const target = getTarget();
      if (!target) return false;
      const before = target.layer.vectorStrokes ?? [];
      draftRef.current = { ...target, before, label };
      useLineSelectionStore.setState({ lines: before });
      return true;
    },
    [finish, getTarget]
  );

  const show = useCallback(
    (lines: VectorStroke[]) => {
      const draft = draftRef.current;
      if (!draft || lines === useLineSelectionStore.getState().lines) return;
      useLineSelectionStore.setState({ lines });
      const { docId, layer, before } = draft;
      sendPreview(() => nativePreviewVectorEdit(docId, layer.id, strokeListChange(before, lines)));
    },
    [sendPreview]
  );

  const apply = useCallback<LineEditActions['apply']>(
    (edit, label, isLive = false) => {
      const { selected } = useLineSelectionStore.getState();
      if (dragRef.current || selected.length === 0 || !begin(label)) return;
      const { lines } = useLineSelectionStore.getState();
      const next = lines.flatMap((line) => {
        const edited = selected.includes(line.id) ? edit(line) : line;
        return edited ? [edited] : [];
      });
      const isChanged = next.length !== lines.length || next.some((line, i) => line !== lines[i]);
      if (isChanged) show(next);
      if (!isLive) {
        finish();
        return;
      }
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = window.setTimeout(finish, SETTLE_MS);
    },
    [begin, finish, show]
  );

  const removeSelected = useCallback(() => {
    const { knots } = useLineSelectionStore.getState();
    const hasKnots = Object.values(knots).some((k) => k.length > 0);
    apply(
      (line) => {
        if (!hasKnots) return null;
        const gone = knots[line.id];
        return gone?.length ? removeKnots(line, new Set(gone)) : line;
      },
      hasKnots ? 'Delete Line Points' : 'Delete Lines'
    );
  }, [apply]);

  const toggleSelectedCorners = useCallback(() => {
    const { knots } = useLineSelectionStore.getState();
    apply((line) => toggleCorners(line, new Set(knots[line.id] ?? [])), 'Change Line Points');
  }, [apply]);

  useEffect(() => {
    interactiveToolBridge.lineEdit = { apply, removeSelected, toggleCorners: toggleSelectedCorners };
    return () => {
      interactiveToolBridge.lineEdit = undefined;
    };
  }, [apply, removeSelected, toggleSelectedCorners]);

  // Another layer or document: what was changed so far belongs to the old one.
  useEffect(() => {
    dragRef.current = null;
    finish();
    sync();
  }, [docId, activeLayerId, activeLayer?.type, finish, sync]);

  useEffect(sync, [activeLayer?.vectorStrokes, sync]);

  const eraserMode = useToolStore((s) => s.vectorEraserMode);
  useEffect(() => {
    const send = () => void setNativeVectorEraserMode(eraserMode);
    send();
    return subscribeNativeCanvasActive(send);
  }, [eraserMode]);

  useEffect(() => {
    const unsubscribeLines = subscribeLinesChanged(sync);
    let prevTool = useToolStore.getState().tool;
    const unsubscribeTool = useToolStore.subscribe(() => {
      const { tool } = useToolStore.getState();
      if (tool === prevTool) return;
      if (tool === TOOL || prevTool === TOOL) {
        dragRef.current = null;
        finish();
        sync();
      }
      prevTool = tool;
    });
    return () => {
      unsubscribeLines();
      unsubscribeTool();
    };
  }, [finish, sync]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (useToolStore.getState().tool !== TOOL) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      const { selected, knots } = useLineSelectionStore.getState();
      const isUndo = (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z';
      if (ev.key === 'Escape' || (isUndo && dragRef.current)) {
        if (dragRef.current) cancel();
        else if (Object.keys(knots).length > 0) useLineSelectionStore.setState({ knots: {} });
        else if (selected.length > 0) useLineSelectionStore.setState({ selected: [] });
        else return;
      } else if (isUndo) {
        // A slider change that is not a step yet becomes one, so that undo takes it back.
        finish();
        return;
      } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        // Also without a selection: the key would clear the whole layer.
        if (!dragRef.current) removeSelected();
      } else {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [cancel, finish, removeSelected]);

  const brushTo = useCallback(
    (drag: Extract<Drag, { kind: 'brush' }>, pt: Point2D, e: React.PointerEvent<HTMLElement>, isFirst: boolean) => {
      const { size, strength, isLess } = useToolStore.getState().lineToolSettings;
      const radius = size / 2;
      const [dx, dy] = [pt.x - drag.last.x, pt.y - drag.last.y];
      const distance = Math.hypot(dx, dy);
      const gap = Math.max(1, radius / 4);
      const isBend = drag.brush === 'bend';
      const steps = isFirst ? 1 : isBend ? Math.min(32, Math.ceil(distance / gap)) : Math.min(256, Math.floor(distance / gap));
      if (steps < 1) return;
      const pressure = e.pointerType === 'pen' && !isBend ? Math.max(0.05, e.pressure || 0.5) : 1;
      const { lines, selected } = useLineSelectionStore.getState();
      let next = lines;
      for (let i = 1; i <= steps; i++) {
        const way = isFirst ? 1 : i / steps;
        // Bending takes hold where the step starts.
        const at = isBend ? (i - 1) / steps : way;
        const dab = {
          kind: drag.brush,
          center: { x: drag.last.x + dx * at, y: drag.last.y + dy * at },
          radius,
          strength: (isBend ? 1 : strength / 100) * pressure,
          isLess: isLess !== e.altKey,
          dx: isBend ? dx / steps : 0,
          dy: isBend ? dy / steps : 0,
        };
        let isTouched = false;
        const edited = next.map((line) => {
          if (selected.length > 0 && !selected.includes(line.id)) return line;
          const out = dabLine(line, dab);
          isTouched ||= out !== line;
          return out;
        });
        if (isTouched) next = edited;
      }
      drag.last = pt;
      show(next);
    },
    [show]
  );

  const pointerDownOnPoints = useCallback(
    (e: React.PointerEvent<HTMLElement>, pt: Point2D) => {
      const radius = HIT_RADIUS / Math.max(0.05, zoomRef.current || 1);
      const { lines, selected, knots } = useLineSelectionStore.getState();
      const now = Date.now();
      const last = lastClickRef.current;
      const isDouble = now - last.time < 350 && Math.hypot(pt.x - last.x, pt.y - last.y) <= radius;
      lastClickRef.current = { time: isDouble ? 0 : now, x: pt.x, y: pt.y };
      const base = { start: pt, last: pt, lines, isMoving: false };

      let knotHit: { id: string; index: number } | null = null;
      let best = radius;
      for (const line of lines) {
        if (!selected.includes(line.id)) continue;
        line.knots.forEach((k, index) => {
          const d = Math.hypot(k.x - pt.x, k.y - pt.y);
          if (d <= best) [best, knotHit] = [d, { id: line.id, index }];
        });
      }
      const hit = knotHit as { id: string; index: number } | null;
      if (hit) {
        const own = knots[hit.id] ?? [];
        const isSelected = own.includes(hit.index);
        if (e.shiftKey) {
          const next = isSelected ? own.filter((i) => i !== hit.index) : [...own, hit.index];
          useLineSelectionStore.setState({ knots: { ...knots, [hit.id]: next } });
          if (isSelected) return;
        } else if (!isSelected) {
          useLineSelectionStore.setState({ knots: { [hit.id]: [hit.index] } });
        }
        dragRef.current = { ...base, kind: 'knots' };
        return;
      }

      const found = hitLine(lines, pt, radius);
      if (!found) {
        dragRef.current = { ...base, kind: 'box', adds: e.shiftKey };
        return;
      }
      const line = lines[found.index];
      if (isDouble && selected.includes(line.id)) {
        if (!begin('Add Line Point')) return;
        const added = insertKnot(line, found.at);
        show(lines.map((l) => (l === line ? added.line : l)));
        useLineSelectionStore.setState({ knots: { [line.id]: [added.index] } });
        dragRef.current = { ...base, lines: useLineSelectionStore.getState().lines, kind: 'knots' };
        return;
      }
      const wasSelected = selected.includes(line.id);
      if (!wasSelected) {
        useLineSelectionStore.setState({
          selected: e.shiftKey ? [...selected, line.id] : [line.id],
          knots: e.shiftKey ? knots : {},
        });
      }
      dragRef.current = { ...base, kind: 'lines', deselect: wasSelected && e.shiftKey ? line.id : undefined };
    },
    [begin, show, zoomRef]
  );

  const handleLineEditPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>, pt: Point2D): boolean => {
      const { tool, lineToolSettings } = useToolStore.getState();
      if (tool !== TOOL) return false;
      e.preventDefault();
      finish();
      if (!getTarget()) return true;
      sync();
      try {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // The pointer is gone already
      }
      const { mode } = lineToolSettings;
      if (mode === 'points') {
        pointerDownOnPoints(e, pt);
        return true;
      }
      const label = { bend: 'Bend Lines', thickness: 'Line Thickness', opacity: 'Line Opacity', smooth: 'Smooth Lines' }[mode];
      if (!begin(label)) return true;
      const { lines } = useLineSelectionStore.getState();
      const drag = { kind: 'brush' as const, brush: mode, start: pt, last: pt, lines, isMoving: true };
      dragRef.current = drag;
      if (mode !== 'bend') brushTo(drag, pt, e, true);
      return true;
    },
    [begin, brushTo, finish, getTarget, pointerDownOnPoints, sync]
  );

  const handleLineEditPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>): boolean => {
      const { tool, lineToolSettings } = useToolStore.getState();
      if (tool !== TOOL) return false;
      const pt = getCanvasCoords(e);
      const drag = dragRef.current;
      const zoom = Math.max(0.05, zoomRef.current || 1);
      if (!drag) {
        const { lines } = useLineSelectionStore.getState();
        const hit = lineToolSettings.mode === 'points' ? hitLine(lines, pt, HIT_RADIUS / zoom) : null;
        useLineSelectionStore.setState({ cursor: pt, hoverId: hit ? lines[hit.index].id : null });
        return true;
      }
      useLineSelectionStore.setState({ cursor: pt });
      if (drag.kind === 'brush') {
        brushTo(drag, pt, e, false);
        return true;
      }
      const [dx, dy] = [pt.x - drag.start.x, pt.y - drag.start.y];
      if (!drag.isMoving) {
        if (Math.hypot(dx, dy) * zoom < DRAG_START) return true;
        if (drag.kind !== 'box' && !draftRef.current && !begin('Move Lines')) {
          dragRef.current = null;
          return true;
        }
        drag.isMoving = true;
      }
      if (drag.kind === 'box') {
        useLineSelectionStore.setState({ box: boxBetween(drag.start, pt) });
        return true;
      }
      const { selected, knots } = useLineSelectionStore.getState();
      show(
        drag.lines.map((line) => {
          if (!selected.includes(line.id)) return line;
          return moveKnots(line, dx, dy, drag.kind === 'knots' ? new Set(knots[line.id] ?? []) : undefined);
        })
      );
      return true;
    },
    [begin, brushTo, getCanvasCoords, show, zoomRef]
  );

  const handleLineEditPointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>): boolean => {
      const drag = dragRef.current;
      if (!drag) return useToolStore.getState().tool === TOOL;
      dragRef.current = null;
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Released already
      }
      const state = useLineSelectionStore.getState();
      if (drag.kind === 'box') {
        const { box, lines, selected } = state;
        const kept = drag.adds ? selected : [];
        useLineSelectionStore.setState({ box: null });
        if (!box || !drag.isMoving) {
          if (!drag.adds) useLineSelectionStore.setState({ selected: [], knots: {} });
          return true;
        }
        // Around points of selected lines it selects those, else whole lines.
        const inBox = getSelectedLines(state).flatMap((l) => {
          const own = knotsInBox(l, box);
          return own.length ? [[l.id, own] as const] : [];
        });
        if (inBox.length > 0) {
          const knots = drag.adds ? { ...state.knots } : {};
          for (const [id, own] of inBox) knots[id] = [...new Set([...(knots[id] ?? []), ...own])];
          useLineSelectionStore.setState({ knots });
          return true;
        }
        const ids = lines.filter((l) => isLineInBox(l, box)).map((l) => l.id);
        useLineSelectionStore.setState({ selected: [...new Set([...kept, ...ids])], knots: {} });
        return true;
      }
      if (drag.kind === 'lines' && drag.deselect && !drag.isMoving) {
        const { [drag.deselect]: _, ...knots } = state.knots;
        useLineSelectionStore.setState({ selected: state.selected.filter((id) => id !== drag.deselect), knots });
      }
      if (drag.kind === 'brush') {
        // The brush left more knots than the lines need.
        const old = new Set(drag.lines);
        const lines = state.lines.map((l) => (old.has(l) ? l : simplifyLine(l, 0.12)));
        useLineSelectionStore.setState({ lines, knots: {} });
      }
      finish();
      return true;
    },
    [finish]
  );

  return {
    handleLineEditPointerDown,
    handleLineEditPointerMove,
    handleLineEditPointerUp,
  };
}
