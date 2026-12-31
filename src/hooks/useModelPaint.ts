import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import * as THREE from 'three';
import {
  isPaintingOnModels,
  scene3DBridge,
  store3DActions,
  toolStoreActions,
  uiStoreActions,
  use3DStore,
  useToolStore,
  useUiStore,
} from '../stores';
import { t } from '../i18n';
import { saveFileWithDialog } from '../utils/fileSaveDialog';
import { createFrameView } from '../utils/paint3D/frameView';
import { ModelPainter, type StrokeProblem } from '../utils/paint3D/modelPainter';
import { isPaintEmpty, isSamePaint, type ModelPaint } from '../utils/paint3D/paintState';
import { WintabPen, type PenState } from '../utils/nativeTabletInput';
import type { ScratchpadSamplePoint } from '../utils/scratchpadRenderer';
import type { StageObject } from '../utils/stageObjects3D';
import type { ToolType } from '../types/editor';

export interface CanvasRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ModelPaintParams {
  isOpen: boolean;
  sceneReadyVersion: number;
  scene: RefObject<THREE.Scene | null>;
  camera: RefObject<THREE.PerspectiveCamera | null>;
  objects: RefObject<StageObject[]>;
  activeObject: RefObject<StageObject | null>;
  painter: RefObject<ModelPainter | null>;
  requestRender: () => void;
  /** Gives every mesh the materials of the current shading mode */
  styleMeshes: () => void;
  commitHistory: () => void;
  setActiveObject: (obj: StageObject) => void;
  clientToCanvas: (clientX: number, clientY: number) => { x: number; y: number };
  canvasSize: () => { width: number; height: number };
  /** What of the canvas is on screen */
  shownRect: () => CanvasRect;
  cursor: RefObject<HTMLDivElement | null>;
}

interface Gesture {
  pointerId: number;
  id: string;
  points: ScratchpadSamplePoint[];
  started: boolean;
  ended: boolean;
  /** Drawn with the other end of the pen */
  isEraser: boolean;
  /** A pen that looks like a mouse to the page. What it does comes from the tablet. */
  isWintabPen: boolean;
}

const sampleOf = (e: PointerEvent, at: { x: number; y: number }, pen: PenState | null = null): ScratchpadSamplePoint => ({
  ...at,
  // The same as brushes do on the canvas
  pressure: e.pointerType === 'mouse' ? 0.8 : Math.max(0.02, Math.min(1, e.pressure || 0.5)),
  tiltX: e.tiltX ?? 0,
  tiltY: e.tiltY ?? 0,
  twist: e.twist ?? 0,
  timestampMs: e.timeStamp || performance.now(),
  ...(pen && { pressure: Math.max(0.02, pen.pressure), tiltX: pen.tiltX, tiltY: pen.tiltY, twist: pen.twist }),
});

const problemText = (problem: StrokeProblem): string => {
  switch (problem) {
    case 'locked':
      return t('This paint layer is locked.');
    case 'hidden':
      return t('This paint layer is hidden. Show it to paint on it.');
    case 'bones':
      return t('Paint goes on the skin. Switch the figure from bones to skin first.');
  }
};

/** Painting on the models of the 3D stage with the brushes of the canvas. */
export function useModelPaint(params: ModelPaintParams) {
  const latest = useRef(params);
  latest.current = params;
  const gestureRef = useRef<Gesture | null>(null);
  const penRef = useRef<WintabPen | null>(null);
  const savedRef = useRef(new Map<string, ModelPaint>());
  const isPainting = use3DStore((s) => s.isPainting3D);
  const activeId = use3DStore((s) => s.activeObjectId);
  const unlit = use3DStore((s) => s.paint3D.unlit);
  const { isOpen, sceneReadyVersion, painter: painterRef } = params;

  const createPainter = useCallback(
    (renderer: THREE.WebGLRenderer) => {
      const painter: ModelPainter = new ModelPainter(renderer, {
        scene: () => latest.current.scene.current,
        shownRoots: () => latest.current.objects.current.filter((o) => o.visible).map((o) => o.root),
        requestRender: () => latest.current.requestRender(),
        styleMeshes: () => latest.current.styleMeshes(),
        onChange: (id) => store3DActions.setModelPaint(id, painter.paintOf(id)),
        layerName: (kind, number) =>
          kind === 'strands' ? t('3D Strokes {n}', { n: number }) : t('Paint {n}', { n: number }),
      });
      savedRef.current.clear();
      painterRef.current = painter;
      if (use3DStore.getState().paint3D.unlit) painter.setUnlit(true);
    },
    [painterRef]
  );

  const prepare = useCallback(
    async (obj: StageObject): Promise<boolean> => {
      const painter = painterRef.current;
      if (!painter) return false;
      if (painter.paintOf(obj.id)) return true;
      store3DActions.setPreparingPaint(obj.id);
      try {
        await painter.prepare(obj, use3DStore.getState().paint3D.size);
        if (painterRef.current === painter) store3DActions.setModelPaint(obj.id, painter.paintOf(obj.id));
        return true;
      } catch (err) {
        if (painterRef.current === painter) {
          console.error('[3D paint] The model could not be prepared:', err);
          uiStoreActions.showToast(t('This model cannot be painted on.'));
        }
        return false;
      } finally {
        if (use3DStore.getState().preparingPaintId === obj.id) store3DActions.setPreparingPaint(null);
      }
    },
    [painterRef]
  );

  // Ready before the first stroke
  useEffect(() => {
    if (!isOpen || !isPainting || !activeId) return;
    const obj = latest.current.objects.current.find((o) => o.id === activeId);
    if (obj) void prepare(obj);
  }, [isOpen, isPainting, activeId, prepare, sceneReadyVersion]);

  useEffect(() => {
    if (!isOpen || !isPainting) return;
    const pen = new WintabPen();
    penRef.current = pen;
    pen.start();
    return () => {
      pen.stop();
      penRef.current = null;
    };
  }, [isOpen, isPainting]);

  useEffect(() => {
    if (isOpen) painterRef.current?.setUnlit(unlit);
  }, [isOpen, unlit, sceneReadyVersion, painterRef]);

  const start = useCallback(
    (gesture: Gesture) => {
      const painter = painterRef.current;
      const { camera, canvasSize, shownRect } = latest.current;
      if (!painter || !camera.current || gestureRef.current !== gesture) return;
      const { paint3D, shadingMode } = use3DStore.getState();
      if (shadingMode === 'silhouette' || shadingMode === 'wireframe') store3DActions.setShadingMode('shaded');
      const tools = useToolStore.getState();
      const problem = painter.begin(
        gesture.id,
        paint3D.volume,
        {
          tool: gesture.isEraser ? 'eraser' : tools.tool,
          settings: tools.brushSettings,
          color: tools.primaryColor,
          secondaryColor: tools.secondaryColor,
          pressureCurve: useUiStore.getState().appSettings.pressureCurve ?? null,
          seed: Math.floor(Math.random() * 0xffffffff),
        },
        paint3D,
        createFrameView(camera.current, canvasSize(), shownRect())
      );
      if (problem) {
        uiStoreActions.showToast(problemText(problem));
        gestureRef.current = null;
        return;
      }
      gesture.started = true;
      painter.extend(gesture.points);
      if (gesture.ended) finish(gesture);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [painterRef]
  );

  const finish = (gesture: Gesture) => {
    gestureRef.current = null;
    const painter = painterRef.current;
    void painter?.end().then(
      (changed) => {
        if (changed && painterRef.current === painter) latest.current.commitHistory();
      },
      (err) => console.error('[3D paint] Stroke failed:', err)
    );
    void gesture;
  };

  const objectAt = (x: number, y: number): StageObject | null => {
    const { camera, objects } = latest.current;
    if (!camera.current) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x, y), camera.current);
    const shown = objects.current.filter((o) => o.visible);
    for (const { body } of shown) {
      // Measured for an earlier pose
      if (body) Object.assign(body.mesh, { boundingBox: null, boundingSphere: null });
    }
    const hits = shown.flatMap((obj) =>
      ray
        .intersectObject(obj.root, true)
        .filter((h) => !h.object.userData.is3DOutline && !h.object.userData.is3DHelper)
        .slice(0, 1)
        .map((hit) => ({ obj, distance: hit.distance }))
    );
    return hits.sort((a, b) => a.distance - b.distance)[0]?.obj ?? null;
  };

  const toView = (at: { x: number; y: number }) => {
    const { width, height } = latest.current.canvasSize();
    return { x: (at.x / width) * 2 - 1, y: 1 - (at.y / height) * 2 };
  };

  /** Takes the color under the pointer. False beside the models, where the canvas is. */
  const pickColor = (at: { x: number; y: number }): boolean => {
    const { camera } = latest.current;
    const view = toView(at);
    const color = camera.current && painterRef.current?.colorAt(camera.current, view.x, view.y);
    if (color) toolStoreActions.setPrimaryColor(color);
    return Boolean(color);
  };

  /** True if the press belongs to painting on models. */
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): boolean => {
    // 5 is the eraser on the other end of the pen
    if ((e.button !== 0 && e.button !== 5) || !e.isPrimary || (e.ctrlKey && e.altKey)) return false;
    const tool: ToolType = useToolStore.getState().tool;
    if (!isPaintingOnModels(tool) || use3DStore.getState().isBaking) return false;
    const at = latest.current.clientToCanvas(e.clientX, e.clientY);
    if (tool === 'pipette') {
      if (!pickColor(at)) return false;
      e.stopPropagation();
      e.preventDefault();
      return true;
    }
    e.stopPropagation();
    e.preventDefault();
    if (gestureRef.current) return true;
    const view = toView(at);
    const obj = objectAt(view.x, view.y) ?? latest.current.activeObject.current;
    if (!obj?.visible) {
      uiStoreActions.showToast(t('There is no 3D model to paint on.'));
      return true;
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is already gone
    }
    if (obj !== latest.current.activeObject.current) latest.current.setActiveObject(obj);
    const gesture: Gesture = {
      pointerId: e.pointerId,
      id: obj.id,
      points: [sampleOf(e.nativeEvent, at)],
      started: false,
      ended: false,
      isEraser: e.button === 5 || (e.buttons & 32) !== 0,
      isWintabPen: e.pointerType === 'mouse' && penRef.current?.isNear === true,
    };
    gestureRef.current = gesture;
    const begin = () => {
      if (painterRef.current?.paintOf(obj.id)) start(gesture);
      else {
        // The stroke is drawn as soon as the model is laid out, even if the pen is up by then
        void prepare(obj).then((ready) => {
          if (ready) start(gesture);
          else if (gestureRef.current === gesture) gestureRef.current = null;
        });
      }
    };
    if (!gesture.isWintabPen) begin();
    else {
      void penRef.current!.firstContact().then(() => {
        const pen = penRef.current?.contact;
        if (pen) {
          gesture.isEraser ||= pen.isEraser;
          const { pressure, tiltX, tiltY, twist } = pen;
          gesture.points.forEach((p) => Object.assign(p, { pressure: Math.max(0.02, pressure), tiltX, tiltY, twist }));
        }
        begin();
      });
    }
    return true;
  };

  const moveCursor = (e: ReactPointerEvent<HTMLDivElement>) => {
    const cursor = latest.current.cursor.current;
    if (!cursor) return;
    const at = latest.current.clientToCanvas(e.clientX, e.clientY);
    cursor.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`;
    cursor.style.visibility = 'visible';
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): boolean => {
    moveCursor(e);
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== e.pointerId) {
      if (e.buttons === 1 && useToolStore.getState().tool === 'pipette' && isPaintingOnModels('pipette')) {
        return pickColor(latest.current.clientToCanvas(e.clientX, e.clientY));
      }
      return false;
    }
    if (gesture.ended) return true;
    e.stopPropagation();
    const pen = gesture.isWintabPen ? (penRef.current?.contact ?? null) : null;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const fresh = (events.length ? events : [e.nativeEvent]).map((ev) =>
      sampleOf(ev, latest.current.clientToCanvas(ev.clientX, ev.clientY), pen)
    );
    if (gesture.isWintabPen && !pen) {
      // The tip has just left the tablet, or a sample is late
      const before = gesture.points[gesture.points.length - 1];
      fresh.forEach((p) => (p.pressure = before.pressure));
    }
    gesture.points.push(...fresh);
    if (gesture.started) painterRef.current?.extend(fresh);
    return true;
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>, canceled = false): boolean => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== e.pointerId || gesture.ended) return false;
    e.stopPropagation();
    if (canceled) {
      gestureRef.current = null;
      if (gesture.started) painterRef.current?.cancel();
      return true;
    }
    gesture.ended = true;
    if (gesture.started) finish(gesture);
    return true;
  };

  const onPointerLeave = () => {
    const cursor = latest.current.cursor.current;
    if (cursor && !gestureRef.current) cursor.style.visibility = 'hidden';
  };

  /** Models with paint that isn't in the user's library */
  const hasUnsavedPaint = useCallback((): boolean => {
    const painter = painterRef.current;
    return latest.current.objects.current.some((o) => {
      const paint = painter?.paintOf(o.id);
      return !isPaintEmpty(paint) && !isSamePaint(paint, savedRef.current.get(o.id));
    });
  }, [painterRef]);

  const markSaved = useCallback(
    (id: string) => {
      const paint = painterRef.current?.paintOf(id);
      if (paint) savedRef.current.set(id, paint);
    },
    [painterRef]
  );

  // What the 3D Layers panel does
  useEffect(() => {
    if (!isOpen) return;
    const change = (run: (painter: ModelPainter) => void, done = true) => {
      const painter = painterRef.current;
      if (!painter) return;
      // A stroke that is still being finished would come back over the change
      const apply = () => {
        if (painterRef.current !== painter) return;
        run(painter);
        if (done) latest.current.commitHistory();
      };
      if (painter.isBusy) void painter.settled().then(apply);
      else apply();
    };
    const find = (id: string) => latest.current.objects.current.find((o) => o.id === id);
    const save = async (id: string, write: (obj: StageObject, painter: ModelPainter) => Promise<Blob>, ext: string) => {
      const obj = find(id);
      const painter = painterRef.current;
      if (!obj || !painter) return;
      try {
        await painter.settled();
        const data = await write(obj, painter);
        await saveFileWithDialog({
          data,
          suggestedName: `${obj.name.replace(/[\\/:*?"<>|]/g, '_')}${ext}`,
          mimeType: data.type,
          description: ext === '.png' ? 'PNG Image' : '3D Model (GLB)',
          extensions: [ext],
        });
      } catch (err) {
        console.error('[3D paint] Export failed:', err);
        uiStoreActions.showToast(t('Export failed'));
      }
    };
    const textureOf = (painter: ModelPainter, id: string) => {
      const texture = painter.textureOf(id);
      if (!texture) throw new Error('This model has no paint.');
      return texture;
    };
    scene3DBridge.paint = {
      prepare: async (id) => {
        const obj = find(id);
        return obj ? prepare(obj) : false;
      },
      addLayer: (id, kind) => {
        const obj = find(id);
        if (!obj) return;
        void prepare(obj).then((ready) => ready && change((p) => void p.addLayer(id, kind)));
        store3DActions.updatePaint3D({ volume: kind === 'strands' });
      },
      selectLayer: (id, layerId) => {
        painterRef.current?.selectLayer(id, layerId);
        const layer = painterRef.current?.paintOf(id)?.layers.find((l) => l.id === layerId);
        if (layer) store3DActions.updatePaint3D({ volume: layer.kind === 'strands' });
      },
      updateLayer: (id, layerId, patch, done) => change((p) => p.updateLayer(id, layerId, patch), done),
      moveLayer: (id, layerId, to) => change((p) => p.moveLayer(id, layerId, to)),
      duplicateLayer: (id, layerId) => change((p) => p.duplicateLayer(id, layerId)),
      clearLayer: (id, layerId) => change((p) => p.clearLayer(id, layerId)),
      removeLayer: (id, layerId) => change((p) => p.removeLayer(id, layerId)),
      restyleStrands: (id, layerId) => change((p) => p.restyleStrands(id, layerId, use3DStore.getState().paint3D.strands)),
      setSize: (id, size) => change((p) => p.setSize(id, size)),
      exportTexture: (id) =>
        save(
          id,
          async (_obj, painter) => (await import('../utils/paint3D/exportPainted')).texturePng(textureOf(painter, id)),
          '.png'
        ),
      exportModel: (id) =>
        save(
          id,
          async (obj, painter) =>
            (await import('../utils/paint3D/exportPainted')).modelGlb(obj.root, textureOf(painter, id)),
          '.glb'
        ),
    };
    return () => {
      scene3DBridge.paint = undefined;
    };
  }, [isOpen, painterRef, prepare]);

  // Delete clears the paint layer, not the canvas layer behind the model
  useEffect(() => {
    if (!isOpen || !isPainting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!isPaintingOnModels(useToolStore.getState().tool)) return;
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const id = latest.current.activeObject.current?.id;
      const layerId = id && painterRef.current?.paintOf(id)?.activeLayerId;
      if (id && layerId) scene3DBridge.paint?.clearLayer(id, layerId);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, isPainting, painterRef]);

  return { createPainter, onPointerDown, onPointerMove, onPointerUp, onPointerLeave, hasUnsavedPaint, markSaved };
}
