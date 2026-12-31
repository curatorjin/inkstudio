import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LayerItem, LTConversionSettings, ToolType } from '../types/editor';
import { PerspectiveRuler } from '../types/perspective';
import { useModelPaint, type CanvasRect } from '../hooks/useModelPaint';
import { CanvasNavigationHandle } from '../hooks/useCanvasNavigation';
import { screenToCanvas } from '../utils/canvasUtils';
import { calculatePerspectiveFromCamera } from '../utils/perspectiveMath';
import {
  bake3DToRasterLayer,
  bake3DToLineAndTone,
  configureSafeBakeRendererSize,
  createSafeWebGLRenderer,
  disposeThreeResources,
} from '../services/bake3DService';
import { performanceManager } from '../utils/performanceManager';
import {
  aimBoneAt,
  findHumanoidBones,
  findOtherBones,
  solveTwoBoneIK,
  createIKHandles,
  syncIKHandlesToBones,
  HumanoidBones,
} from '../utils/mannequin3D';
import {
  addSkeleton,
  applyBodyShape,
  applyFigureView,
  applyGaze,
  applyHandCurls,
  createDefaultMannequinState,
  MannequinBody,
  mannequinHandleBones,
  mannequinJointBones,
  type HandSide,
  MannequinState,
  resetMannequinPose,
  setupMannequinBody,
  areMannequinStatesEqual,
} from '../utils/mannequinBody';
import { loadSkeleton, skeletonFile } from '../utils/figureSkeleton';
import { model3DFormat, parseModel3D } from '../utils/loadModel3D';
import { modelAssetUrl } from '../utils/materials3D';
import { importPoseFile } from '../utils/importPose';
import { isPoseFileName, STAGE_FILE_ACCEPT } from '../utils/openableFiles';
import type { PoseImport } from '../utils/poseImport';
import { addOutline } from '../utils/outline3D';
import type { ModelPainter } from '../utils/paint3D/modelPainter';
import { originalVertex } from '../utils/paint3D/paintLayout';
import { hasPaintOn } from '../utils/paint3D/paintMaterial';
import { isPaintEmpty } from '../utils/paint3D/paintState';
import {
  createJointHandles,
  JOINT_HANDLE_PREFIX,
  JointHandles,
  rememberRestPose,
  resetJoint,
} from '../utils/jointHandles3D';
import {
  applyStageObjectSnapshot,
  boundsOf,
  captureStageObject,
  floorPointAt,
  placeBeside,
  StageObject,
} from '../utils/stageObjects3D';
import {
  applyCameraView,
  DEFAULT_CAMERA_VIEW,
  frameBox,
  normalizeCameraView,
  orbitView,
  panView,
  type Camera3DView,
} from '../utils/camera3D';
import { jointBend, limitJoint, startLimbDrag, type LimbDrag } from '../utils/jointLimits';
import { faceGroupAt } from '../utils/faceShape';
import { presetThumbnail } from '../services/preset3DLibrary';
import {
  applyPreset,
  canApplyPreset,
  capturePreset,
  mirrorPose,
  handAt,
  Preset3DChoice,
  Preset3DData,
  presetRig,
  sideOfHandle,
} from '../utils/presets3D';
import { addModel3D, isLibraryFile, markLibraryFile } from '../services/model3DLibrary';
import {
  createPrimitive3DObject,
  Primitive3DType,
} from '../utils/primitives3D';
import {
  mapScreenDeltaToCanvasDelta,
  resolve3DPointerAction,
  resolve3DWheelAction,
  Resolved3DPointerAction,
  Scene3DHistoryStack,
  Scene3DSnapshot,
  Shading3DMode,
  snapAngleDeg,
  snapPositionCoord,
  snapScaleFactor,
  sphericalLightToVector,
  Tool3DMode,
} from '../utils/tool3DRules';
import {
  isPaintingOnModels,
  Load3DModelOptions,
  Model3DTransformState,
  scene3DBridge,
  store3DActions,
  toolStoreActions,
  uiStoreActions,
  use3DStore,
  useToolStore,
} from '../stores';
import { applyHandPose, HandPoseSmoother, solveHandPose, type TrackedHand } from '../utils/handTracking';
import { Csp3DToolbar } from './Csp3DToolbar';
import { LTExtractionModal, LTPreviewBuffers } from './LTExtractionModal';
import { isImeComposing, useI18n } from '../i18n';

/** Memory for the pixels of all undo steps. The oldest steps go first. */
const MAX_PAINT_BYTES = 384 * 1024 * 1024;

const LazyHandScanner = React.lazy(() => import('./HandScanner').then((m) => ({ default: m.HandScanner })));

export type ShadingMode = Shading3DMode;
export type GizmoMode = 'none' | 'rotate' | 'translate' | 'scale';

export interface Local3DContainerProps {
  dimensions: { width: number; height: number; dpi?: number };
  viewportRef?: React.RefObject<HTMLDivElement | null>;
  navigation?: CanvasNavigationHandle;
  zoom?: number;
  pan?: { x: number; y: number };
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  activeTool?: ToolType;
  isSpaceDown?: boolean;
  isOpen: boolean;
  initialFile?: File | null;
  onClose: () => void;
  onInsertRasterLayer: (layer: LayerItem, canvas: HTMLCanvasElement) => void;
  onBakeSuccess?: (layer: LayerItem) => void;
  perspectiveRuler?: PerspectiveRuler | null;
  onUpdatePerspectiveRuler?: (ruler: PerspectiveRuler | null) => void;
}

function createToonGradientTexture(): THREE.DataTexture {
  // 3-step crisp manga cel shading ramp
  const colors = new Uint8Array([
    85, 85, 95, 255,
    175, 175, 182, 255,
    248, 248, 250, 255,
  ]);
  const tex = new THREE.DataTexture(colors, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function attachStageObject(scene: THREE.Scene, obj: StageObject): void {
  scene.add(obj.root);
  if (obj.ikContainer) scene.add(obj.ikContainer);
  if (obj.joints) scene.add(obj.joints.points);
}

function detachStageObject(obj: StageObject): void {
  obj.root.removeFromParent();
  obj.ikContainer?.removeFromParent();
  obj.joints?.points.removeFromParent();
}

function readRootTransform(root: THREE.Object3D): Pick<Model3DTransformState, 'position' | 'rotation' | 'scale'> {
  const euler = new THREE.Euler().setFromQuaternion(root.quaternion, 'YXZ');
  return {
    position: [round2(root.position.x), round2(root.position.y), round2(root.position.z)],
    rotation: [
      round1(THREE.MathUtils.radToDeg(euler.x)),
      round1(THREE.MathUtils.radToDeg(euler.y)),
      round1(THREE.MathUtils.radToDeg(euler.z)),
    ],
    scale: [round2(root.scale.x), round2(root.scale.y), round2(root.scale.z)],
  };
}

export const Local3DContainer: React.FC<Local3DContainerProps> = ({
  dimensions,
  viewportRef,
  navigation,
  zoom = 1,
  pan = { x: 0, y: 0 },
  rotation = 0,
  flipX = false,
  flipY = false,
  activeTool = '3d',
  isSpaceDown = false,
  isOpen,
  initialFile,
  onClose,
  onInsertRasterLayer,
  onBakeSuccess,
  perspectiveRuler,
  onUpdatePerspectiveRuler,
}) => {
  const { t, td } = useI18n();
  const mountRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadedFileKeyRef = useRef<string | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [sceneReadyVersion, setSceneReadyVersion] = useState<number>(0);
  const [isLTModalOpen, setIsLTModalOpen] = useState<boolean>(false);

  // Store-backed reactive 3D state
  const activeMode = use3DStore((s) => s.activeMode);
  const gizmoMode = use3DStore((s) => s.gizmoMode);
  const gizmoSpace = use3DStore((s) => s.gizmoSpace);
  const snapEnabled = use3DStore((s) => s.snapEnabled);
  const isReferenceVisible = use3DStore((s) => s.isReferenceVisible);
  const loadedModelName = use3DStore((s) => s.loadedModelName);
  const isHandScannerOpen = use3DStore((s) => s.isHandScannerOpen);
  const isBaking = use3DStore((s) => s.isBaking);
  const showIKHandles = use3DStore((s) => s.showIKHandles);
  const poseMode = use3DStore((s) => s.poseMode);
  const lighting = use3DStore((s) => s.lighting);
  const shadingMode = use3DStore((s) => s.shadingMode);
  const materialRoughness = use3DStore((s) => s.materialRoughness);
  const toonOutline = use3DStore((s) => s.toonOutline);
  const opacity = use3DStore((s) => s.opacity);
  const showGrid = use3DStore((s) => s.showGrid);
  const syncCameraPerspective = use3DStore((s) => s.syncCameraPerspective);

  // Live refs for zero-stale closures inside native listeners and rAF loops
  const objectsRef = useRef<StageObject[]>([]);
  const activeObjectRef = useRef<StageObject | null>(null);
  // Also holds removed models for as long as undo or redo can bring them back
  const objectPoolRef = useRef<Map<string, StageObject>>(new Map());
  const activeToolRef = useRef<ToolType>(activeTool);
  activeToolRef.current = activeTool;
  const isSpaceDownRef = useRef<boolean>(isSpaceDown);
  isSpaceDownRef.current = isSpaceDown;
  const viewportMetaRef = useRef({ zoom, pan, rotation, flipX, flipY, dimensions });
  viewportMetaRef.current = { zoom, pan, rotation, flipX, flipY, dimensions };
  const onUpdatePerspectiveRulerRef = useRef(onUpdatePerspectiveRuler);
  onUpdatePerspectiveRulerRef.current = onUpdatePerspectiveRuler;
  const perspectiveRulerRef = useRef(perspectiveRuler);
  perspectiveRulerRef.current = perspectiveRuler;

  // Three.js scene references
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const transformControlsRef = useRef<TransformControls | null>(null);
  const transformHelperRef = useRef<THREE.Object3D | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const renderDirtyRef = useRef<boolean>(false);
  const contextLostRef = useRef<boolean>(false);
  const modelRootRef = useRef<THREE.Group | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const rimLightRef = useRef<THREE.DirectionalLight | null>(null);
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const gridHelperRef = useRef<THREE.GridHelper | null>(null);
  const shadowPlaneRef = useRef<THREE.Mesh | null>(null);
  const toonGradientTexRef = useRef<THREE.DataTexture | null>(null);
  const mannequinBonesRef = useRef<HumanoidBones | null>(null);
  const mannequinBodyRef = useRef<MannequinBody | null>(null);
  const painterRef = useRef<ModelPainter | null>(null);
  const paintCursorRef = useRef<HTMLDivElement | null>(null);
  const applyShadingRef = useRef<(mode: Shading3DMode, roughness: number, outline: boolean) => void>(() => {});
  const jointHandlesRef = useRef<JointHandles | null>(null);
  const ikHandlesRef = useRef<Record<string, THREE.Mesh> | null>(null);
  const ikHandlesContainerRef = useRef<THREE.Group | null>(null);
  const raycasterRef = useRef<THREE.Raycaster>(new THREE.Raycaster());
  const transformSyncRafRef = useRef<number | null>(null);
  const perspectiveSyncRafRef = useRef<number | null>(null);
  const gizmoSuppressedRef = useRef<boolean>(false);
  const historyStackRef = useRef<Scene3DHistoryStack>(new Scene3DHistoryStack(60));
  const historyDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isRestoringHistoryRef = useRef<boolean>(false);

  const undo3DRef = useRef<() => boolean>(() => false);
  const redo3DRef = useRef<() => boolean>(() => false);

  // Active canvas drag state
  /** Where the head was pressed, to open the sliders of that part if it was only a click */
  const facePressRef = useRef<{ part: string; x: number; y: number } | null>(null);
  const canvasDragRef = useRef<{
    action: Resolved3DPointerAction;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
    accumYawDeg: number;
    accumPitchDeg: number;
    accumRollDeg: number;
    startQuat: THREE.Quaternion | null;
    startScale: THREE.Vector3 | null;
    startPos: THREE.Vector3 | null;
    totalDx: number;
    totalDy: number;
  } | null>(null);

  const is3DToolActive = activeTool === '3d';
  const isInteractive = is3DToolActive && isReferenceVisible && !isSpaceDown;
  const isPainting3D = use3DStore((s) => s.isPainting3D);
  const brushSize = useToolStore((s) => s.brushSettings.size);
  // Brushes and erasers work on the models instead of the layer
  const isPaintActive = isPaintingOnModels(activeTool, isPainting3D) && isReferenceVisible && !isSpaceDown;

  // Accurate clientX/clientY -> canvas pixels accounting for 2D canvas zoom, pan, rotation, flipX, flipY
  const clientToCanvas = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const vp = viewportRef?.current;
      const meta = viewportMetaRef.current;
      if (vp) {
        const vpRect = vp.getBoundingClientRect();
        const cam = navigation
          ? navigation.getCameraState()
          : {
              pan: meta.pan,
              zoom: meta.zoom,
              rotation: meta.rotation,
              flipX: meta.flipX,
              flipY: meta.flipY,
            };
        return screenToCanvas(
          clientX,
          clientY,
          vpRect,
          cam.pan,
          cam.zoom,
          cam.rotation,
          meta.dimensions,
          cam.flipX,
          cam.flipY
        );
      }
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        return {
          x: ((clientX - rect.left) / Math.max(1, rect.width)) * meta.dimensions.width,
          y: ((clientY - rect.top) / Math.max(1, rect.height)) * meta.dimensions.height,
        };
      }
      return { x: meta.dimensions.width / 2, y: meta.dimensions.height / 2 };
    },
    [navigation, viewportRef]
  );

  // Canvas pixels -> Three.js NDC [-1, 1]
  const clientToNDC = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const at = clientToCanvas(clientX, clientY);
      const { width, height } = viewportMetaRef.current.dimensions;
      return { x: (at.x / Math.max(1, width)) * 2 - 1, y: 1 - (at.y / Math.max(1, height)) * 2 };
    },
    [clientToCanvas]
  );

  // The part of the canvas that is on screen, in whole canvas pixels
  const shownCanvasRect = useCallback((): CanvasRect => {
    const { width, height } = viewportMetaRef.current.dimensions;
    const view = viewportRef?.current?.getBoundingClientRect();
    if (!view) return { left: 0, top: 0, width, height };
    const corners = [
      clientToCanvas(view.left, view.top),
      clientToCanvas(view.right, view.top),
      clientToCanvas(view.left, view.bottom),
      clientToCanvas(view.right, view.bottom),
    ];
    const between = (v: number, max: number) => Math.min(max, Math.max(0, v));
    const left = Math.floor(between(Math.min(...corners.map((c) => c.x)), width - 1));
    const top = Math.floor(between(Math.min(...corners.map((c) => c.y)), height - 1));
    const right = Math.ceil(between(Math.max(...corners.map((c) => c.x)), width));
    const bottom = Math.ceil(between(Math.max(...corners.map((c) => c.y)), height));
    return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  }, [clientToCanvas, viewportRef]);

  // Sync live modelRoot transform back into use3DStore (rAF throttled)
  const scheduleTransformSyncToStore = useCallback(() => {
    if (transformSyncRafRef.current !== null) return;
    transformSyncRafRef.current = requestAnimationFrame(() => {
      transformSyncRafRef.current = null;
      const model = modelRootRef.current;
      if (!model) return;
      store3DActions.setModelTransform(readRootTransform(model));
    });
  }, []);

  // Optional throttled perspective ruler sync when explicitly enabled
  const schedulePerspectiveRulerSync = useCallback((force = false) => {
    const shouldSync = force || use3DStore.getState().syncCameraPerspective;
    if (!shouldSync || !onUpdatePerspectiveRulerRef.current || !cameraRef.current) return;
    if (perspectiveSyncRafRef.current !== null) return;
    perspectiveSyncRafRef.current = requestAnimationFrame(() => {
      perspectiveSyncRafRef.current = null;
      if (!cameraRef.current || !onUpdatePerspectiveRulerRef.current) return;
      cameraRef.current.updateMatrixWorld(true);
      const dims = viewportMetaRef.current.dimensions;
      const ruler = calculatePerspectiveFromCamera(
        cameraRef.current,
        dims.width,
        dims.height,
        perspectiveRulerRef.current
      );
      onUpdatePerspectiveRulerRef.current(ruler);
    });
  }, []);

  // Coalesced on-demand WebGL render scheduler: 0 rAF ticks when idle, max 1 render per VSync when dirty.
  const requestRender = useCallback(() => {
    if (contextLostRef.current) return;
    renderDirtyRef.current = true;
    if (animFrameRef.current !== null) return;
    animFrameRef.current = requestAnimationFrame(() => {
      animFrameRef.current = null;
      if (!renderDirtyRef.current || contextLostRef.current) return;
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const camera = cameraRef.current;
      if (!renderer || !scene || !camera) return;
      // Keep renderDirtyRef = true while hidden so visibility/reference restore repaints immediately
      if (
        (typeof document !== 'undefined' && document.hidden) ||
        !use3DStore.getState().isReferenceVisible
      ) {
        return;
      }
      renderDirtyRef.current = false;
      const joints = jointHandlesRef.current;
      if (joints?.points.visible) {
        scene.updateMatrixWorld();
        const { dimensions: dims, zoom: propZoom } = viewportMetaRef.current;
        const shownZoom = navigation ? navigation.getCameraState().zoom : propZoom;
        joints.update(
          camera,
          dims.width * shownZoom,
          dims.height * shownZoom,
          renderer.domElement.width,
          use3DStore.getState().activeIKHandle
        );
      }
      try {
        renderer.render(scene, camera);
      } catch (err) {
        console.warn('[3D Render Loop Error]:', err);
      }
    });
  }, [navigation]);

  // The only place that moves the camera
  const moveCamera = useCallback(
    (next: Camera3DView) => {
      const camera = cameraRef.current;
      if (!camera) return;
      const view = normalizeCameraView(next);
      applyCameraView(camera, view);
      store3DActions.setCamera(view);
      schedulePerspectiveRulerSync();
      requestRender();
    },
    [requestRender, schedulePerspectiveRulerSync]
  );

  // Dispose cached procedural materials, smoothed geometries, and outline meshes
  const disposeMeshUserData = useCallback((obj: THREE.Object3D) => {
    const outlinesToRemove: THREE.Object3D[] = [];
    obj.traverse((child) => {
      if (child.userData?.is3DOutline) {
        outlinesToRemove.push(child);
      }
      const m = child as THREE.Mesh;
      if (m.isMesh) {
        if (m.userData.smoothGeometry) {
          m.userData.smoothGeometry.dispose();
          m.userData.smoothGeometry = null;
        }
        for (const key of [
          'silhouetteMaterial',
          'shadedMaterial',
          'smoothMaterial',
          'toonMaterial',
          'wireframeMaterial',
        ]) {
          const mat = m.userData[key];
          if (mat) {
            if (Array.isArray(mat)) {
              mat.forEach((item: THREE.Material) => item.dispose());
            } else {
              mat.dispose();
            }
            m.userData[key] = null;
          }
        }
      }
    });
    for (const outline of outlinesToRemove) {
      const m = outline as THREE.Mesh;
      if (m.material && !Array.isArray(m.material)) m.material.dispose();
      outline.parent?.remove(outline);
    }
  }, []);

  const disposeStageObject = useCallback(
    (obj: StageObject) => {
      detachStageObject(obj);
      disposeMeshUserData(obj.root);
      disposeThreeResources(obj.root, null);
      if (obj.ikContainer) disposeThreeResources(obj.ikContainer, null);
      obj.joints?.dispose();
    },
    [disposeMeshUserData]
  );

  // --- 3D Undo / Redo Snapshot Helpers (Ctrl+Z / Ctrl+Y) ---
  const syncHistoryFlagsToStore = useCallback(() => {
    const stack = historyStackRef.current;
    store3DActions.setHistoryFlags(stack.canUndo(), stack.canRedo());
  }, []);

  // Sync gizmo attachment to model root (unless an IK handle is currently selected)
  const syncGizmoAttachment = useCallback(() => {
    const tc = transformControlsRef.current;
    const helper = transformHelperRef.current;
    if (!tc || !helper) return;

    const state = use3DStore.getState();
    const canShow =
      activeToolRef.current === '3d' &&
      state.isReferenceVisible &&
      !isSpaceDownRef.current &&
      activeObjectRef.current?.visible === true;

    const joint = state.activeIKHandle?.startsWith(JOINT_HANDLE_PREFIX)
      ? mannequinBonesRef.current?.[state.activeIKHandle.slice(JOINT_HANDLE_PREFIX.length)]
      : undefined;
    tc.size = joint ? 0.55 : 0.85;
    if (joint) {
      tc.setMode('rotate');
      tc.setSpace('local');
      tc.attach(joint);
      helper.visible = canShow;
      tc.enabled = canShow;
      requestRender();
      return;
    }

    if (state.activeIKHandle && ikHandlesRef.current?.[state.activeIKHandle]) {
      tc.setMode('translate');
      tc.setSpace('world');
      tc.attach(ikHandlesRef.current[state.activeIKHandle]);
      helper.visible = canShow;
      tc.enabled = canShow;
      requestRender();
      return;
    }

    if (state.gizmoMode === 'none' || !modelRootRef.current) {
      tc.detach();
      helper.visible = false;
      tc.enabled = false;
    } else {
      tc.setMode(state.gizmoMode);
      tc.setSpace(state.gizmoSpace);
      tc.attach(modelRootRef.current);
      helper.visible = canShow;
      tc.enabled = canShow;
    }
    requestRender();
  }, [requestRender]);

  // Only the selected model shows its limb and joint handles
  const syncHandleVisibility = useCallback((allowed = true) => {
    const s = use3DStore.getState();
    const on = allowed && s.showIKHandles && activeToolRef.current === '3d';
    for (const obj of objectsRef.current) {
      const own = on && obj.visible && obj === activeObjectRef.current;
      if (obj.ikContainer) obj.ikContainer.visible = own && s.poseMode === 'limbs';
      if (obj.joints) obj.joints.points.visible = own && s.poseMode === 'joints';
    }
  }, []);

  const publishObjects = useCallback(() => {
    store3DActions.setObjects(
      objectsRef.current.map((o) => ({
        id: o.id,
        name: o.name,
        visible: o.visible,
        posable: Boolean(o.bones),
        primitiveType: o.primitiveType,
      })),
      activeObjectRef.current?.id ?? null
    );
  }, []);

  // Shows the skin or bones each model is set to. A skeleton file is loaded on first use.
  const syncFigureViews = useCallback(() => {
    for (const obj of objectsRef.current) {
      const { body, mannequin } = obj;
      if (!body || !mannequin) continue;
      applyFigureView(body, mannequin);
      if (mannequin.view === 'skin' || body.skeleton) continue;
      const file = skeletonFile(body);
      loadSkeleton(modelAssetUrl(file))
        .then((model) => {
          // It may have been removed for good, or loaded by an earlier call
          if (body.skeleton || objectPoolRef.current.get(obj.id) !== obj) return;
          addSkeleton(body, model);
          applyFigureView(body, obj.mannequin ?? mannequin);
          const s = use3DStore.getState();
          applyShadingRef.current(s.shadingMode, s.materialRoughness, s.toonOutline);
        })
        .catch((err) => {
          console.error('[3D] Skeleton load error:', err);
          uiStoreActions.showToast(t('Failed to load 3D model "{name}".', { name: file }));
        });
    }
  }, [t]);

  // Points every "current model" ref and store field at one model
  const setActiveObject = useCallback(
    (obj: StageObject | null) => {
      activeObjectRef.current = obj;
      modelRootRef.current = obj?.root ?? null;
      mannequinBonesRef.current = obj?.bones ?? null;
      mannequinBodyRef.current = obj?.body ?? null;
      jointHandlesRef.current = obj?.joints ?? null;
      ikHandlesRef.current = obj?.ikHandles ?? null;
      ikHandlesContainerRef.current = obj?.ikContainer ?? null;
      store3DActions.setLoadedModel(
        obj?.name ?? null,
        obj?.kind ?? 'none',
        Boolean(obj?.bones),
        obj?.primitiveType ?? null
      );
      store3DActions.setMannequin(obj?.mannequin ?? null, {
        hands: obj?.body?.hands ?? [],
        hasFace: obj?.body?.hasFace ?? false,
      });
      if (obj?.bones) store3DActions.setLimbHandles(Boolean(obj.ikHandles));
      if (obj) store3DActions.setModelTransform(readRootTransform(obj.root));
      publishObjects();
      syncHandleVisibility();
      syncGizmoAttachment();
      syncFigureViews();
    },
    [publishObjects, syncFigureViews, syncGizmoAttachment, syncHandleVisibility]
  );

  const setActiveMannequin = useCallback((next: MannequinState) => {
    if (activeObjectRef.current) activeObjectRef.current.mannequin = next;
    store3DActions.setMannequin(next);
  }, []);

  const captureSceneSnapshot = useCallback((): Scene3DSnapshot | null => {
    if (!cameraRef.current) return null;
    const s = use3DStore.getState();

    return {
      objects: objectsRef.current.map((o) => {
        const paint = painterRef.current?.paintOf(o.id);
        return { ...captureStageObject(o), ...(paint?.layers.length ? { paint } : {}) };
      }),
      activeObjectId: activeObjectRef.current?.id ?? null,
      camera: s.camera,
      lighting: {
        keyLight: { ...s.lighting.keyLight },
        rimLight: { ...s.lighting.rimLight },
        ambientIntensity: s.lighting.ambientIntensity,
        ambientColor: s.lighting.ambientColor,
        castGroundShadow: s.lighting.castGroundShadow,
        shadowOpacity: s.lighting.shadowOpacity,
      },
      shadingMode: s.shadingMode,
      materialRoughness: s.materialRoughness,
      toonOutline: s.toonOutline,
      opacity: s.opacity,
      showGrid: s.showGrid,
    };
  }, []);

  const commitHistoryNow = useCallback(() => {
    if (isRestoringHistoryRef.current) return;
    if (historyDebounceTimerRef.current) {
      clearTimeout(historyDebounceTimerRef.current);
      historyDebounceTimerRef.current = null;
    }
    const snap = captureSceneSnapshot();
    if (!snap) return;
    if (historyStackRef.current.length === 0) {
      historyStackRef.current.reset(snap);
    } else {
      historyStackRef.current.push(snap);
    }
    const painter = painterRef.current;
    if (painter) {
      painter.keepOnly(historyStackRef.current.paints());
      while (painter.store.bytes > MAX_PAINT_BYTES && historyStackRef.current.dropOldest()) {
        painter.keepOnly(historyStackRef.current.paints());
      }
    }
    // Free removed models that no undo or redo step can bring back
    const reachable = historyStackRef.current.objectIds();
    for (const [id, obj] of objectPoolRef.current) {
      if (reachable.has(id) || objectsRef.current.includes(obj)) continue;
      painter?.forget(id);
      store3DActions.setModelPaint(id, null);
      disposeStageObject(obj);
      objectPoolRef.current.delete(id);
    }
    syncHistoryFlagsToStore();
  }, [captureSceneSnapshot, disposeStageObject, syncHistoryFlagsToStore]);

  const scheduleDebouncedHistoryCommit = useCallback(() => {
    if (isRestoringHistoryRef.current || historyStackRef.current.length === 0) return;
    if (historyDebounceTimerRef.current) {
      clearTimeout(historyDebounceTimerRef.current);
    }
    historyDebounceTimerRef.current = setTimeout(() => {
      historyDebounceTimerRef.current = null;
      commitHistoryNow();
    }, 260);
  }, [commitHistoryNow]);

  const restoreSceneSnapshot = useCallback(
    (snap: Scene3DSnapshot) => {
      isRestoringHistoryRef.current = true;
      try {
        const scene = sceneRef.current;
        const wanted = snap.objects.flatMap((s) => {
          const obj = objectPoolRef.current.get(s.id);
          return obj ? [{ obj, s }] : [];
        });
        for (const obj of objectsRef.current) {
          if (!wanted.some((w) => w.obj === obj)) detachStageObject(obj);
        }
        for (const { obj, s } of wanted) {
          const isReshaped = !areMannequinStatesEqual(s.mannequin, obj.mannequin ?? undefined);
          applyStageObjectSnapshot(obj, s);
          if (scene && !obj.root.parent) attachStageObject(scene, obj);
          painterRef.current?.setPaint(obj, s.paint);
          if (isReshaped) painterRef.current?.reshaped(obj.id);
          syncIKHandlesToBones(obj.bones, obj.ikHandles);
        }
        objectsRef.current = wanted.map((w) => w.obj);

        // Stay on the selected model unless this step removes it
        const active = activeObjectRef.current;
        if (active && objectsRef.current.includes(active)) {
          store3DActions.setModelTransform(readRootTransform(active.root));
          if (active.mannequin) store3DActions.setMannequin(active.mannequin);
          publishObjects();
          syncHandleVisibility();
          syncGizmoAttachment();
          syncFigureViews();
        } else {
          setActiveObject(
            objectsRef.current.find((o) => o.id === snap.activeObjectId) ?? objectsRef.current[objectsRef.current.length - 1] ?? null
          );
        }

        moveCamera(snap.camera);
        store3DActions.updateLighting({
          keyLight: { ...snap.lighting.keyLight },
          rimLight: { ...snap.lighting.rimLight },
          ambientIntensity: snap.lighting.ambientIntensity,
          ambientColor: snap.lighting.ambientColor,
          castGroundShadow: snap.lighting.castGroundShadow,
          shadowOpacity: snap.lighting.shadowOpacity,
        });
        store3DActions.setShadingMode(snap.shadingMode);
        store3DActions.setMaterialRoughness(snap.materialRoughness);
        store3DActions.setToonOutline(snap.toonOutline);
        store3DActions.setOpacity(snap.opacity);
        store3DActions.setShowGrid(snap.showGrid);
      } finally {
        // Release restoration guard after React effects for the restored store values flush
        queueMicrotask(() => {
          isRestoringHistoryRef.current = false;
        });
      }
      syncHistoryFlagsToStore();
      requestRender();
    },
    [
      moveCamera,
      publishObjects,
      requestRender,
      setActiveObject,
      syncFigureViews,
      syncGizmoAttachment,
      syncHandleVisibility,
      syncHistoryFlagsToStore,
    ]
  );

  // A step back or forward has to wait for a stroke that is still being put on the model
  const waitForStroke = useCallback((then: () => void): boolean => {
    const painter = painterRef.current;
    if (!painter?.isBusy) return false;
    if (!painter.isDrawing) void painter.settled().then(() => setTimeout(then));
    return true;
  }, []);

  const handleUndo3D = useCallback((): boolean => {
    if (waitForStroke(() => undo3DRef.current())) return true;
    // Flush any pending debounced slider/wheel edit before stepping back
    if (historyDebounceTimerRef.current) {
      commitHistoryNow();
    }
    const prev = historyStackRef.current.undo();
    if (!prev) {
      syncHistoryFlagsToStore();
      return false;
    }
    restoreSceneSnapshot(prev);
    return true;
  }, [commitHistoryNow, restoreSceneSnapshot, syncHistoryFlagsToStore, waitForStroke]);

  const handleRedo3D = useCallback((): boolean => {
    if (waitForStroke(() => redo3DRef.current())) return true;
    if (historyDebounceTimerRef.current) {
      clearTimeout(historyDebounceTimerRef.current);
      historyDebounceTimerRef.current = null;
    }
    const next = historyStackRef.current.redo();
    if (!next) {
      syncHistoryFlagsToStore();
      return false;
    }
    restoreSceneSnapshot(next);
    return true;
  }, [restoreSceneSnapshot, syncHistoryFlagsToStore, waitForStroke]);
  undo3DRef.current = handleUndo3D;
  redo3DRef.current = handleRedo3D;

  // Apply shading mode, material roughness, and optional outline
  const applyShadingAndStyle = useCallback(
    (mode: Shading3DMode, roughness: number, enableOutline: boolean) => {
      const roots = [...objectPoolRef.current.values()].map((o) => o.root);
      const figureMeshes = new Set<THREE.Mesh | undefined>(
        [...objectPoolRef.current.values()].flatMap(({ body }) => (body ? [body.mesh, body.skeleton?.mesh] : []))
      );
      const gradTex = toonGradientTexRef.current;

      // Remove existing outline children before rebuilding if needed
      const existingOutlines: THREE.Object3D[] = [];
      for (const root of roots) {
        root.traverse((child) => {
          if (child.userData?.is3DOutline) existingOutlines.push(child);
        });
      }
      for (const o of existingOutlines) {
        const m = o as THREE.Mesh;
        if (m.material && !Array.isArray(m.material)) m.material.dispose();
        o.parent?.remove(o);
      }

      const meshesToProcess: THREE.Mesh[] = [];
      for (const root of roots) {
        root.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh && !mesh.userData?.is3DHelper && !mesh.userData?.is3DOutline) {
            meshesToProcess.push(mesh);
          }
        });
      }

      for (const mesh of meshesToProcess) {
        const isSkinned = Boolean((mesh as THREE.SkinnedMesh).isSkinnedMesh);
        if (!mesh.userData.origGeometry) {
          mesh.userData.origGeometry = mesh.geometry;
        }
        if (!mesh.userData.origMaterial) {
          mesh.userData.origMaterial = mesh.material;
        }

        const extractBaseColor = (mat: THREE.Material | THREE.Material[]): number => {
          const single = Array.isArray(mat) ? mat[0] : mat;
          if (single && 'color' in single && (single as any).color?.isColor) {
            return (single as any).color.getHex();
          }
          return 0xe2e8f0;
        };

        const extractMap = (mat: THREE.Material | THREE.Material[]): THREE.Texture | null => {
          const single = Array.isArray(mat) ? mat[0] : mat;
          if (single && 'map' in single && (single as any).map) {
            return (single as any).map as THREE.Texture;
          }
          return null;
        };

        if (mode === 'silhouette') {
          if (mesh.userData.origGeometry && mesh.geometry !== mesh.userData.origGeometry) {
            mesh.geometry = mesh.userData.origGeometry;
          }
          if (!mesh.userData.silhouetteMaterial) {
            mesh.userData.silhouetteMaterial = new THREE.MeshBasicMaterial({
              color: 0x111827,
              side: THREE.DoubleSide,
            });
          }
          mesh.material = mesh.userData.silhouetteMaterial;
        } else if (mode === 'wireframe') {
          if (mesh.userData.origGeometry && mesh.geometry !== mesh.userData.origGeometry) {
            mesh.geometry = mesh.userData.origGeometry;
          }
          if (!mesh.userData.wireframeMaterial) {
            mesh.userData.wireframeMaterial = new THREE.MeshStandardMaterial({
              color: 0x38bdf8,
              roughness: 0.5,
              metalness: 0.1,
              wireframe: true,
            });
          }
          mesh.material = mesh.userData.wireframeMaterial;
        } else if (mode === 'toon') {
          if (mesh.userData.origGeometry && mesh.geometry !== mesh.userData.origGeometry) {
            mesh.geometry = mesh.userData.origGeometry;
          }
          if (!mesh.userData.toonMaterial) {
            const baseHex = mesh.userData.hasCustomMaterial
              ? extractBaseColor(mesh.userData.origMaterial)
              : 0xe8edf2;
            const baseMap = mesh.userData.hasCustomMaterial
              ? extractMap(mesh.userData.origMaterial)
              : null;
            mesh.userData.toonMaterial = new THREE.MeshToonMaterial({
              color: baseHex,
              map: baseMap,
              gradientMap: gradTex,
              side: THREE.DoubleSide,
              vertexColors: Boolean(mesh.userData.isStrands),
            });
          }
          mesh.material = mesh.userData.toonMaterial;
        } else if (mode === 'smooth') {
          // Never run mergeVertices on SkinnedMesh (would corrupt skinIndex/skinWeight binding!)
          if (!isSkinned && !mesh.userData.smoothGeometry && mesh.userData.origGeometry) {
            try {
              const cloned = mesh.userData.origGeometry.clone();
              const merged = BufferGeometryUtils.mergeVertices(cloned, 1e-4);
              mesh.userData.smoothGeometry = BufferGeometryUtils.toCreasedNormals(
                merged,
                (55 * Math.PI) / 180
              );
            } catch {
              const fallback = mesh.userData.origGeometry.clone();
              fallback.computeVertexNormals();
              mesh.userData.smoothGeometry = fallback;
            }
          }
          if (!isSkinned && mesh.userData.smoothGeometry) {
            mesh.geometry = mesh.userData.smoothGeometry;
          }

          const makeSmoothMat = (mat: THREE.Material): THREE.Material => {
            const smooth = mat.clone();
            if ('flatShading' in smooth) (smooth as any).flatShading = false;
            if ('roughness' in smooth && typeof (smooth as any).roughness === 'number') {
              (smooth as any).roughness = Math.max(0.12, roughness * 0.85);
            }
            smooth.needsUpdate = true;
            return smooth;
          };

          if (!mesh.userData.smoothMaterial) {
            if (mesh.userData.hasCustomMaterial && mesh.userData.origMaterial) {
              mesh.userData.smoothMaterial = Array.isArray(mesh.userData.origMaterial)
                ? mesh.userData.origMaterial.map(makeSmoothMat)
                : makeSmoothMat(mesh.userData.origMaterial);
            } else {
              mesh.userData.smoothMaterial = new THREE.MeshStandardMaterial({
                color: 0xdee4eb,
                roughness: Math.max(0.12, roughness * 0.85),
                metalness: 0.05,
                flatShading: false,
                side: THREE.DoubleSide,
              });
            }
          } else {
            const sm = mesh.userData.smoothMaterial;
            if (Array.isArray(sm)) {
              sm.forEach((m: any) => {
                if (typeof m.roughness === 'number') m.roughness = Math.max(0.12, roughness * 0.85);
              });
            } else if (typeof sm.roughness === 'number') {
              sm.roughness = Math.max(0.12, roughness * 0.85);
            }
          }
          mesh.material = mesh.userData.smoothMaterial;
        } else {
          // 'shaded' studio PBR
          if (mesh.userData.origGeometry && mesh.geometry !== mesh.userData.origGeometry) {
            mesh.geometry = mesh.userData.origGeometry;
          }
          if (mesh.userData.origMaterial && mesh.userData.hasCustomMaterial) {
            mesh.material = mesh.userData.origMaterial;
          } else {
            if (!mesh.userData.shadedMaterial) {
              mesh.userData.shadedMaterial = new THREE.MeshStandardMaterial({
                color: 0xe2e8f0,
                roughness,
                metalness: 0.08,
                side: THREE.DoubleSide,
              });
            } else {
              mesh.userData.shadedMaterial.roughness = roughness;
            }
            mesh.material = mesh.userData.shadedMaterial;
          }
        }

        if (enableOutline && mode !== 'wireframe') addOutline(mesh, figureMeshes.has(mesh));
      }
      painterRef.current?.restyled(roots);
      requestRender();
    },
    [requestRender]
  );

  applyShadingRef.current = applyShadingAndStyle;

  const {
    createPainter,
    onPointerDown: paintPointerDown,
    onPointerMove: paintPointerMove,
    onPointerUp: paintPointerUp,
    onPointerLeave: paintPointerLeave,
    hasUnsavedPaint,
    markSaved,
  } = useModelPaint({
    isOpen,
    sceneReadyVersion,
    scene: sceneRef,
    camera: cameraRef,
    objects: objectsRef,
    activeObject: activeObjectRef,
    painter: painterRef,
    requestRender,
    styleMeshes: () => {
      const s = use3DStore.getState();
      applyShadingAndStyle(s.shadingMode, s.materialRoughness, s.toonOutline);
    },
    commitHistory: commitHistoryNow,
    setActiveObject,
    clientToCanvas,
    canvasSize: () => viewportMetaRef.current.dimensions,
    shownRect: shownCanvasRect,
    cursor: paintCursorRef,
  });

  // Paint is lost with the stage unless the model was saved
  const closeStage = useCallback(async () => {
    await painterRef.current?.settled();
    if (hasUnsavedPaint()) {
      const confirmed = await uiStoreActions.confirmDialog({
        variant: 'danger',
        title: t('Close the 3D stage?'),
        message: t('The paint on your models is not saved and will be lost. To keep it, use Save Painted Model in the 3D Layers panel.'),
        confirmLabel: t('Close Without Saving'),
      });
      if (!confirmed) return;
    }
    onClose();
  }, [hasUnsavedPaint, onClose, t]);

  // Initialize Three.js scene strictly locally on a fresh canvas per lifecycle
  useEffect(() => {
    if (!isOpen || !canvasHostRef.current) return;

    const host = canvasHostRef.current;
    host.replaceChildren();
    setWebglError(null);

    const docW = Math.max(1, Math.round(dimensions.width));
    const docH = Math.max(1, Math.round(dimensions.height));
    const docAspect = docW / docH;
    const perf = performanceManager.getConfig();
    const MAX_PREVIEW = perf.preview3DMaxResolution || 1920;
    let previewW = docW;
    let previewH = docH;
    if (previewW > MAX_PREVIEW || previewH > MAX_PREVIEW) {
      if (previewW > previewH) {
        previewW = MAX_PREVIEW;
        previewH = Math.max(1, Math.round(MAX_PREVIEW / docAspect));
      } else {
        previewH = MAX_PREVIEW;
        previewW = Math.max(1, Math.round(MAX_PREVIEW * docAspect));
      }
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = createSafeWebGLRenderer({
        alpha: true,
        antialias: perf.preview3DAntialias,
        powerPreference: perf.gpuPowerPreference,
        preserveDrawingBuffer: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('Unable to initialize 3D WebGL context.');
      console.error('[3D] Renderer initialization failed:', err);
      setWebglError(msg);
      return;
    }

    const canvas = renderer.domElement;
    canvas.width = previewW;
    canvas.height = previewH;
    canvas.className = 'w-full h-full block';
    canvas.style.imageRendering = 'auto';
    host.appendChild(canvas);
    canvasRef.current = canvas;

    // 1. Scene
    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // 2. Perspective Camera
    const camera = new THREE.PerspectiveCamera(DEFAULT_CAMERA_VIEW.fov, docAspect);
    applyCameraView(camera, DEFAULT_CAMERA_VIEW);
    store3DActions.setCamera(DEFAULT_CAMERA_VIEW);
    cameraRef.current = camera;

    // 3. Configure WebGL Renderer (Shadows + Filmic Tone Mapping + DrawingBuffer verification)
    configureSafeBakeRendererSize(renderer, previewW, previewH);
    renderer.setClearColor(0x000000, 0);
    if ('toneMapping' in renderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
    }
    if (renderer.shadowMap) {
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }
    rendererRef.current = renderer;
    createPainter(renderer);

    // Toon gradient texture
    toonGradientTexRef.current = createToonGradientTexture();

    // 4. Floor Grid Helper (CSP-style studio grid)
    const gridHelper = new THREE.GridHelper(10, 20, 0x3b82f6, 0x334155);
    gridHelper.position.y = 0;
    gridHelper.userData.is3DHelper = true;
    scene.add(gridHelper);
    gridHelperRef.current = gridHelper;

    // 5. Shadow-Catching Ground Plane (Y = 0)
    const shadowGeo = new THREE.PlaneGeometry(14, 14);
    const shadowMat = new THREE.ShadowMaterial({ opacity: 0.32 });
    const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.001;
    shadowPlane.receiveShadow = true;
    shadowPlane.userData.is3DHelper = true;
    scene.add(shadowPlane);
    shadowPlaneRef.current = shadowPlane;

    // 6. Clip Studio Advanced Dual Lighting Setup
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x475569, 0.45);
    scene.add(hemiLight);
    hemiLightRef.current = hemiLight;

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.55);
    scene.add(ambientLight);
    ambientLightRef.current = ambientLight;

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
    keyLight.position.set(3, 4.5, 3.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 22;
    keyLight.shadow.camera.left = -4;
    keyLight.shadow.camera.right = 4;
    keyLight.shadow.camera.top = 4;
    keyLight.shadow.camera.bottom = -4;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02; // stops striped self-shadows on smooth curved bodies
    scene.add(keyLight);
    keyLightRef.current = keyLight;

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
    rimLight.position.set(-3.5, 2.5, -3.5);
    scene.add(rimLight);
    rimLightRef.current = rimLight;

    // 7. TransformControls for On-Canvas 3D Manipulator (Rotate / Translate / Scale)
    const transformControls = new TransformControls(camera, canvas);
    transformControls.size = 0.85;
    transformControls.setSpace(use3DStore.getState().gizmoSpace);

    // CRITICAL FIX: Override TransformControls pointer projection so gizmos work pixel-perfectly
    // under ANY 2D canvas pan, zoom, rotation, or horizontal/vertical flip!
    (transformControls as any)._getPointer = (event: PointerEvent) => {
      const ndc = clientToNDC(event.clientX, event.clientY);
      return { x: ndc.x, y: ndc.y, button: event.button };
    };

    const transformHelper = transformControls.getHelper();
    transformHelper.userData.is3DHelper = true;
    transformHelper.traverse((child) => {
      child.userData.is3DHelper = true;
    });
    transformHelper.visible = false;
    scene.add(transformHelper);

    transformControls.addEventListener('change', requestRender);

    // What the built-in figure's elbows and knees looked like when the current drag began
    let limbDrag: LimbDrag | null = null;
    let lastBend: number | null = null;

    transformControls.addEventListener('dragging-changed', (event: any) => {
      const dragged = transformControls.object;
      const body = mannequinBodyRef.current;
      limbDrag =
        event.value && body && dragged?.name.startsWith('IKHandle_')
          ? startLimbDrag(body, dragged.name.replace('IKHandle_', ''))
          : null;
      lastBend = event.value && body && dragged ? jointBend(body, dragged.name) : null;
      if (!event.value) {
        // A handle pulled out of reach goes back to its limb
        syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
        commitHistoryNow();
      }
      requestRender();
    });

    transformControls.addEventListener('objectChange', () => {
      const targetObj = transformControls.object;
      if (!targetObj) return;

      if (targetObj.name.startsWith('IKHandle_') && mannequinBonesRef.current) {
        const handleName = targetObj.name.replace('IKHandle_', '');
        const bones = mannequinBonesRef.current;
        const targetPos = targetObj.position.clone();
        const toWorldPole = (localPole: THREE.Vector3) =>
          modelRootRef.current ? modelRootRef.current.localToWorld(localPole.clone()) : localPole;

        if (limbDrag) {
          limbDrag.reach(targetPos);
        } else if (handleName === 'leftHand' && bones.leftUpperArm && bones.leftLowerArm && bones.leftHand) {
          solveTwoBoneIK(
            bones.leftUpperArm,
            bones.leftLowerArm,
            bones.leftHand,
            targetPos,
            toWorldPole(new THREE.Vector3(0.6, 1.2, -0.5))
          );
        } else if (handleName === 'rightHand' && bones.rightUpperArm && bones.rightLowerArm && bones.rightHand) {
          solveTwoBoneIK(
            bones.rightUpperArm,
            bones.rightLowerArm,
            bones.rightHand,
            targetPos,
            toWorldPole(new THREE.Vector3(-0.6, 1.2, -0.5))
          );
        } else if (handleName === 'leftFoot' && bones.leftUpperLeg && bones.leftLowerLeg && bones.leftFoot) {
          solveTwoBoneIK(
            bones.leftUpperLeg,
            bones.leftLowerLeg,
            bones.leftFoot,
            targetPos,
            toWorldPole(new THREE.Vector3(0.15, 0.5, 0.8))
          );
        } else if (handleName === 'rightFoot' && bones.rightUpperLeg && bones.rightLowerLeg && bones.rightFoot) {
          solveTwoBoneIK(
            bones.rightUpperLeg,
            bones.rightLowerLeg,
            bones.rightFoot,
            targetPos,
            toWorldPole(new THREE.Vector3(-0.15, 0.5, 0.8))
          );
        } else if (handleName === 'head' && bones.head) {
          const neck = bones.neck ?? bones.head.parent;
          if (neck && (neck as THREE.Bone).isBone) aimBoneAt(neck as THREE.Bone, bones.head, targetPos);
        }
      } else if (targetObj === modelRootRef.current) {
        // Enforce uniform scaling if locked in TransformControls scale mode
        if (
          transformControls.mode === 'scale' &&
          use3DStore.getState().modelTransform.uniformScale
        ) {
          const avg = Math.max(0.05, Math.min(10, (targetObj.scale.x + targetObj.scale.y + targetObj.scale.z) / 3));
          targetObj.scale.setScalar(avg);
        } else if (transformControls.mode === 'scale') {
          targetObj.scale.set(
            Math.max(0.05, Math.min(10, targetObj.scale.x)),
            Math.max(0.05, Math.min(10, targetObj.scale.y)),
            Math.max(0.05, Math.min(10, targetObj.scale.z))
          );
        }
        targetObj.updateMatrixWorld(true);
        syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
        scheduleTransformSyncToStore();
      } else if ((targetObj as THREE.Bone).isBone) {
        if (mannequinBodyRef.current) lastBend = limitJoint(mannequinBodyRef.current, targetObj.name, lastBend);
        targetObj.updateMatrixWorld(true);
        syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
      }
      requestRender();
    });

    transformControlsRef.current = transformControls;
    transformHelperRef.current = transformHelper;

    // 8. On-Demand WebGL Rendering (0 idle rAF ticks; repaints immediately on any dirty state)
    contextLostRef.current = false;
    renderDirtyRef.current = false;
    requestRender();

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      console.warn('[3D] WebGL context lost.');
      contextLostRef.current = true;
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
    const handleContextRestored = () => {
      contextLostRef.current = false;
      painterRef.current?.restore();
      requestRender();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        requestRender();
      }
    };
    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    setActiveObject(null);
    const initSnap = captureSceneSnapshot();
    if (initSnap) {
      historyStackRef.current.reset(initSnap);
      syncHistoryFlagsToStore();
    }
    setSceneReadyVersion((v) => v + 1);

    return () => {
      renderDirtyRef.current = false;
      contextLostRef.current = false;
      transformControls.removeEventListener('change', requestRender);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (historyDebounceTimerRef.current) {
        clearTimeout(historyDebounceTimerRef.current);
        historyDebounceTimerRef.current = null;
      }
      historyStackRef.current.clear();
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      if (transformSyncRafRef.current !== null) {
        cancelAnimationFrame(transformSyncRafRef.current);
        transformSyncRafRef.current = null;
      }
      if (perspectiveSyncRafRef.current !== null) {
        cancelAnimationFrame(perspectiveSyncRafRef.current);
        perspectiveSyncRafRef.current = null;
      }
      painterRef.current?.dispose();
      painterRef.current = null;
      objectPoolRef.current.forEach(disposeStageObject);
      objectPoolRef.current.clear();
      objectsRef.current = [];
      activeObjectRef.current = null;
      if (toonGradientTexRef.current) {
        toonGradientTexRef.current.dispose();
        toonGradientTexRef.current = null;
      }
      transformControls.dispose();
      disposeThreeResources(scene, renderer);
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
      canvasRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      rendererRef.current = null;
      transformControlsRef.current = null;
      transformHelperRef.current = null;
      modelRootRef.current = null;
      mannequinBonesRef.current = null;
      mannequinBodyRef.current = null;
      jointHandlesRef.current = null;
      ikHandlesRef.current = null;
      ikHandlesContainerRef.current = null;
      loadedFileKeyRef.current = null;
    };
  }, [
    isOpen,
    dimensions.width,
    dimensions.height,
    clientToNDC,
    createPainter,
    disposeStageObject,
    setActiveObject,
    requestRender,
    scheduleTransformSyncToStore,
    commitHistoryNow,
    captureSceneSnapshot,
    syncHistoryFlagsToStore,
  ]);

  // Sync Gizmo Mode, Space, Snap, and Tool Interactivity
  useEffect(() => {
    syncGizmoAttachment();
  }, [gizmoMode, gizmoSpace, activeTool, isReferenceVisible, isSpaceDown, sceneReadyVersion, syncGizmoAttachment]);

  useEffect(() => {
    const tc = transformControlsRef.current;
    if (!tc) return;
    tc.setRotationSnap(snapEnabled ? THREE.MathUtils.degToRad(15) : null);
    tc.setTranslationSnap(snapEnabled ? 0.1 : null);
    tc.setScaleSnap(snapEnabled ? 0.1 : null);
  }, [snapEnabled, sceneReadyVersion]);

  // Sync Floor Grid & IK Handle visibility (hide helpers when painting with 2D tools for clean reference view!)
  useEffect(() => {
    if (gridHelperRef.current) {
      gridHelperRef.current.visible = showGrid && is3DToolActive;
    }
    syncHandleVisibility();
    syncGizmoAttachment();
    requestRender();
  }, [showGrid, showIKHandles, poseMode, syncGizmoAttachment, syncHandleVisibility, is3DToolActive, sceneReadyVersion, requestRender]);

  // Sync Dual Lighting & Ground Shadow
  useEffect(() => {
    if (keyLightRef.current) {
      const pos = sphericalLightToVector(
        lighting.keyLight.azimuth,
        lighting.keyLight.elevation,
        lighting.keyLight.isBacklit,
        6
      );
      keyLightRef.current.position.set(pos.x, pos.y, pos.z);
      keyLightRef.current.intensity = lighting.keyLight.enabled ? lighting.keyLight.intensity * 1.4 : 0;
      keyLightRef.current.color.set(lighting.keyLight.color);
      keyLightRef.current.castShadow = lighting.keyLight.enabled && lighting.castGroundShadow;
    }
    if (rimLightRef.current) {
      const pos = sphericalLightToVector(
        lighting.rimLight.azimuth,
        lighting.rimLight.elevation,
        false,
        6
      );
      rimLightRef.current.position.set(pos.x, pos.y, pos.z);
      rimLightRef.current.intensity = lighting.rimLight.enabled ? lighting.rimLight.intensity * 1.2 : 0;
      rimLightRef.current.color.set(lighting.rimLight.color);
    }
    if (ambientLightRef.current) {
      ambientLightRef.current.intensity = lighting.ambientIntensity * 0.7;
      ambientLightRef.current.color.set(lighting.ambientColor);
    }
    if (hemiLightRef.current) {
      hemiLightRef.current.intensity = lighting.ambientIntensity * 0.55;
      hemiLightRef.current.color.set(lighting.ambientColor);
    }
    if (shadowPlaneRef.current) {
      shadowPlaneRef.current.visible = lighting.castGroundShadow && lighting.keyLight.enabled;
      const mat = shadowPlaneRef.current.material as THREE.ShadowMaterial;
      mat.opacity = lighting.shadowOpacity;
    }
    requestRender();
  }, [lighting, sceneReadyVersion, requestRender]);

  // Sync Shading Mode, Roughness & Toon Outline
  useEffect(() => {
    applyShadingAndStyle(shadingMode, materialRoughness, toonOutline);
  }, [shadingMode, materialRoughness, toonOutline, applyShadingAndStyle, sceneReadyVersion]);

  // Record history for store-driven lighting, shading, opacity, and grid changes
  useEffect(() => {
    scheduleDebouncedHistoryCommit();
  }, [
    lighting,
    shadingMode,
    materialRoughness,
    toonOutline,
    opacity,
    showGrid,
    scheduleDebouncedHistoryCommit,
  ]);

  // Sync Perspective Ruler when toggle is turned ON
  useEffect(() => {
    if (syncCameraPerspective) {
      schedulePerspectiveRulerSync(true);
    }
  }, [syncCameraPerspective, schedulePerspectiveRulerSync]);

  // Unified Camera & Object Transform Delta Execution (used by BOTH canvas drag & toolbar scrub-drag)
  const applyTransformDelta = useCallback(
    (mode: Tool3DMode | Resolved3DPointerAction, rawDx: number, rawDy: number, snap = false) => {
      const camera = cameraRef.current;
      const model = modelRootRef.current;
      if (!camera) return;
      const view = use3DStore.getState().camera;

      const meta = viewportMetaRef.current;
      const camState = navigation
        ? navigation.getCameraState()
        : { zoom: meta.zoom, rotation: meta.rotation, flipX: meta.flipX, flipY: meta.flipY };
      // How far one screen pixel reaches at a point, so that what is dragged stays under the cursor
      const unitsPerPixel = (at: THREE.Vector3) => {
        const depth = camera.getWorldDirection(new THREE.Vector3()).dot(at.clone().sub(camera.position));
        const height = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.max(0.1, depth);
        return height / Math.max(1, meta.dimensions.height * camState.zoom);
      };
      const { dx, dy } = mapScreenDeltaToCanvasDelta(
        rawDx,
        rawDy,
        camState.rotation,
        camState.flipX,
        camState.flipY
      );

      switch (mode) {
        case 'camera-orbit':
          moveCamera(orbitView(view, dx * 0.43, dy * 0.43));
          break;

        case 'camera-pan': {
          const speed = unitsPerPixel(new THREE.Vector3(...view.target));
          moveCamera(panView(view, camera, -dx * speed, dy * speed));
          break;
        }

        case 'camera-zoom':
          moveCamera({ ...view, size: view.size * Math.exp(dy * 0.009) });
          break;

        case 'model-move': {
          if (!model) return;
          const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
          const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
          const moveSpeed = unitsPerPixel(model.position);
          model.position.addScaledVector(camRight, dx * moveSpeed);
          model.position.addScaledVector(camUp, -dy * moveSpeed);
          if (snap) {
            model.position.set(
              snapPositionCoord(model.position.x, 0.1),
              snapPositionCoord(model.position.y, 0.1),
              snapPositionCoord(model.position.z, 0.1)
            );
          }
          model.updateMatrixWorld(true);
          syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
          scheduleTransformSyncToStore();
          break;
        }

        case 'model-plane-move': {
          if (!model) return;
          const forward = new THREE.Vector3();
          camera.getWorldDirection(forward);
          forward.y = 0;
          if (forward.lengthSq() > 0.0001) forward.normalize();
          else forward.set(0, 0, -1);
          const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
          const planeSpeed = unitsPerPixel(model.position);
          model.position.addScaledVector(right, dx * planeSpeed);
          model.position.addScaledVector(forward, -dy * planeSpeed);
          if (snap) {
            model.position.x = snapPositionCoord(model.position.x, 0.1);
            model.position.z = snapPositionCoord(model.position.z, 0.1);
          }
          model.updateMatrixWorld(true);
          syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
          scheduleTransformSyncToStore();
          break;
        }

        case 'model-rotate': {
          if (!model) return;
          const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
          const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
          const rotSpeed = 0.0085;
          const qYaw = new THREE.Quaternion().setFromAxisAngle(camUp, dx * rotSpeed);
          const qPitch = new THREE.Quaternion().setFromAxisAngle(camRight, dy * rotSpeed);
          model.quaternion.premultiply(qYaw).premultiply(qPitch).normalize();
          model.updateMatrixWorld(true);
          syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
          scheduleTransformSyncToStore();
          break;
        }

        case 'model-rotate-yaw': {
          if (!model) return;
          const worldUp = new THREE.Vector3(0, 1, 0);
          const q = new THREE.Quaternion().setFromAxisAngle(worldUp, dx * 0.01);
          model.quaternion.premultiply(q).normalize();
          model.updateMatrixWorld(true);
          syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
          scheduleTransformSyncToStore();
          break;
        }

        case 'model-rotate-roll': {
          if (!model) return;
          const camDir = new THREE.Vector3();
          camera.getWorldDirection(camDir);
          const q = new THREE.Quaternion().setFromAxisAngle(camDir, dx * 0.01);
          model.quaternion.premultiply(q).normalize();
          model.updateMatrixWorld(true);
          syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
          scheduleTransformSyncToStore();
          break;
        }

        case 'model-scale': {
          if (!model) return;
          const delta = (dx - dy) * 0.005;
          const factor = Math.exp(delta);
          const nextX = Math.max(0.05, Math.min(10, model.scale.x * factor));
          const nextY = Math.max(0.05, Math.min(10, model.scale.y * factor));
          const nextZ = Math.max(0.05, Math.min(10, model.scale.z * factor));
          if (snap) {
            model.scale.set(
              snapScaleFactor(nextX),
              snapScaleFactor(nextY),
              snapScaleFactor(nextZ)
            );
          } else {
            model.scale.set(nextX, nextY, nextZ);
          }
          model.updateMatrixWorld(true);
          syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
          scheduleTransformSyncToStore();
          break;
        }
      }
      requestRender();
    },
    [moveCamera, navigation, requestRender, scheduleTransformSyncToStore]
  );

  // Apply numeric transform directly from Tool Property Inspector
  const applyNumericTransform = useCallback(
    (next: Model3DTransformState) => {
      store3DActions.setModelTransform(next);
      const model = modelRootRef.current;
      if (!model) return;
      model.position.set(next.position[0], next.position[1], next.position[2]);
      const euler = new THREE.Euler(
        THREE.MathUtils.degToRad(next.rotation[0]),
        THREE.MathUtils.degToRad(next.rotation[1]),
        THREE.MathUtils.degToRad(next.rotation[2]),
        'YXZ'
      );
      model.quaternion.setFromEuler(euler);
      model.scale.set(
        Math.max(0.05, Math.min(10, next.scale[0])),
        Math.max(0.05, Math.min(10, next.scale[1])),
        Math.max(0.05, Math.min(10, next.scale[2]))
      );
      model.updateMatrixWorld(true);
      syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
      requestRender();
      scheduleDebouncedHistoryCommit();
    },
    [requestRender, scheduleDebouncedHistoryCommit]
  );

  // Magnet Action: Drop model flush to floor plane Y = 0
  const handleSnapToGround = useCallback(() => {
    const model = modelRootRef.current;
    if (!model) return;
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    if (Number.isFinite(box.min.y)) {
      model.position.y -= box.min.y;
      model.updateMatrixWorld(true);
      syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
      requestRender();
      scheduleTransformSyncToStore();
      commitHistoryNow();
    }
  }, [commitHistoryNow, requestRender, scheduleTransformSyncToStore]);

  // Reset Model Transform (preserves normalized inner scale!)
  const handleResetModelTransform = useCallback(() => {
    const model = modelRootRef.current;
    if (!model) return;
    model.position.set(0, 0, 0);
    model.quaternion.identity();
    model.scale.set(1, 1, 1);
    model.updateMatrixWorld(true);
    syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
    store3DActions.setModelTransform({
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    });
    requestRender();
    commitHistoryNow();
  }, [commitHistoryNow, requestRender]);

  // Quick Model Yaw Rotations
  const rotateModelYaw = useCallback(
    (degrees: number) => {
      const model = modelRootRef.current;
      if (!model) return;
      const q = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        THREE.MathUtils.degToRad(degrees)
      );
      model.quaternion.premultiply(q).normalize();
      model.updateMatrixWorld(true);
      syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
      requestRender();
      scheduleTransformSyncToStore();
      commitHistoryNow();
    },
    [commitHistoryNow, requestRender, scheduleTransformSyncToStore]
  );

  const setCamera = useCallback(
    (patch: Partial<Camera3DView>) => {
      moveCamera({ ...use3DStore.getState().camera, ...patch });
      scheduleDebouncedHistoryCommit();
    },
    [moveCamera, scheduleDebouncedHistoryCommit]
  );

  // Everything on the stage from the front, with some room around small models
  const frontView = useCallback((view: Camera3DView): Camera3DView => {
    const box = boundsOf(objectsRef.current.filter((o) => o.visible));
    const framed = frameBox(view, box, cameraRef.current?.aspect ?? 1);
    return { ...framed, size: Math.max(framed.size, 1.2) };
  }, []);

  const handleResetCamera = useCallback(() => {
    moveCamera(frontView(DEFAULT_CAMERA_VIEW));
    commitHistoryNow();
  }, [commitHistoryNow, frontView, moveCamera]);

  const frameCamera = useCallback(
    (what: 'selected' | 'all') => {
      const active = activeObjectRef.current;
      const shown = what === 'selected' && active ? [active] : objectsRef.current.filter((o) => o.visible);
      moveCamera(frameBox(use3DStore.getState().camera, boundsOf(shown), cameraRef.current?.aspect ?? 1));
      commitHistoryNow();
    },
    [commitHistoryNow, moveCamera]
  );

  // Put a prepared model on the stage and select it (scale 1 = 100% of the normalized size)
  const addStageObject = useCallback(
    (
      innerContent: THREE.Object3D,
      init: Pick<StageObject, 'name' | 'kind' | 'primitiveType' | 'file' | 'body' | 'mannequin'>,
      detectedBones: HumanoidBones | null,
      { dropAt, copyOf, preset, paint, pose }: Load3DModelOptions
    ) => {
      const scene = sceneRef.current;
      const camera = cameraRef.current;
      if (!scene || !camera) return;

      const root = new THREE.Group();
      root.name = 'UserModelRoot';
      root.add(innerContent);
      const { body } = init;
      const posable = Boolean(detectedBones && Object.values(detectedBones).some(Boolean));
      const obj: StageObject = {
        ...init,
        id: crypto.randomUUID(),
        visible: true,
        root,
        bones: posable ? detectedBones : null,
        joints: null,
        ikHandles: null,
        ikContainer: null,
      };
      if (obj.bones) {
        rememberRestPose(obj.bones);
        const { head, leftHand, rightHand, leftFoot, rightFoot } = obj.bones;
        if (body ? body.isFullFigure : head || leftHand || rightHand || leftFoot || rightFoot) {
          const { container, handles } = createIKHandles();
          obj.ikHandles = handles;
          obj.ikContainer = container;
        }
        obj.joints = createJointHandles(body ? mannequinHandleBones(body) : obj.bones);
      }

      const s = use3DStore.getState();
      const others = objectsRef.current.filter((o) => o.visible);
      if (copyOf) applyStageObjectSnapshot(obj, { ...copyOf, visible: true });
      if (preset) applyPreset(obj, preset);
      if (pose) pose.source.applyTo(obj, pose.frame);
      root.updateMatrixWorld(true);
      if (dropAt) {
        root.position.copy(
          floorPointAt(camera, new THREE.Vector3(...s.camera.target), clientToNDC(dropAt.clientX, dropAt.clientY))
        );
        root.updateMatrixWorld(true);
      } else {
        placeBeside(obj, others);
      }

      objectPoolRef.current.set(obj.id, obj);
      objectsRef.current = [...objectsRef.current, obj];
      attachStageObject(scene, obj);
      syncIKHandlesToBones(obj.bones, obj.ikHandles);
      applyShadingAndStyle(s.shadingMode, s.materialRoughness, s.toonOutline);
      const painter = painterRef.current;
      painter?.setPaint(obj, paint ? painter.unpack(paint) : copyOf?.paint);
      if (paint) markSaved(obj.id);
      setActiveObject(obj);

      // Leave the user's camera alone unless the new model would be out of sight
      if (!dropAt) {
        const seen = boundsOf([obj]).getCenter(new THREE.Vector3()).project(camera);
        const outOfSight = Math.abs(seen.x) > 0.85 || Math.abs(seen.y) > 0.85 || seen.z > 1;
        if (others.length === 0) {
          const { fov, parallel, roll } = s.camera;
          moveCamera(frontView({ ...DEFAULT_CAMERA_VIEW, fov, parallel, roll }));
        } else if (outOfSight) {
          moveCamera(frameBox(s.camera, boundsOf([...others, obj]), camera.aspect));
        }
      }
      commitHistoryNow();
      requestRender();
    },
    [applyShadingAndStyle, clientToNDC, commitHistoryNow, frontView, markSaved, moveCamera, requestRender, setActiveObject]
  );

  // Create a built-in 3D primitive (cube, sphere, capsule, cylinder, pyramid)
  const createPrimitive = useCallback(
    (type: Primitive3DType, options: Load3DModelOptions = {}) => {
      const { group, displayName } = createPrimitive3DObject(type);
      addStageObject(
        group,
        { name: displayName, kind: 'primitive', primitiveType: type, file: null, body: null, mannequin: null },
        null,
        options
      );
    },
    [addStageObject]
  );

  // Load 3D model from file (.glb, .gltf, .obj, .fbx) via direct buffer/text parsing (CSP-safe in Tauri & Web)
  const loadFromFile = useCallback(
    (file: File, options: Load3DModelOptions = {}) => {
      // Several models can load at once, but never into a stage that was closed or rebuilt meanwhile
      const scene = sceneRef.current;
      if (!scene) return;
      const format = model3DFormat(file.name);
      if (!format) {
        if (isPoseFileName(file.name)) void importPoseFile(file);
        else uiStoreActions.showToast(t('Unsupported 3D format. Please upload a .glb, .gltf, .obj, or .fbx file.'));
        return;
      }

      const fitAndAttach = (model: THREE.Group | THREE.Object3D) => {
        if (sceneRef.current !== scene) {
          disposeThreeResources(model, null);
          return;
        }

        const toRemove: THREE.Object3D[] = [];
        model.traverse((child) => {
          if ((child as any).isCamera || (child as any).isLight) {
            toRemove.push(child);
            return;
          }
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            if (mesh.material) {
              mesh.userData.origGeometry = mesh.geometry;
              mesh.userData.origMaterial = mesh.material;
              mesh.userData.hasCustomMaterial = true;
              const fixMat = (m: THREE.Material) => {
                m.side = THREE.DoubleSide;
                if ((m as any).transmission !== undefined && (m as any).transmission > 0) {
                  m.transparent = true;
                  if (m.opacity < 0.25) m.opacity = 0.85;
                }
              };
              if (Array.isArray(mesh.material)) mesh.material.forEach(fixMat);
              else fixMat(mesh.material);
            }
          }
        });
        toRemove.forEach((obj) => obj.parent?.remove(obj));

        model.position.set(0, 0, 0);
        model.scale.set(1, 1, 1);
        model.rotation.set(0, 0, 0);
        model.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(model);
        const center = new THREE.Vector3();
        const size = new THREE.Vector3();
        box.getCenter(center);
        box.getSize(size);

        const maxDim = Math.max(size.x, size.y, size.z);
        const targetDim = 2.0;
        const normScale = Number.isFinite(maxDim) && maxDim > 0.0001 ? targetDim / maxDim : 1;

        // Inner normalization wrapper: centers X/Z and places bottom flush at Y = 0
        const normalizedWrapper = new THREE.Group();
        normalizedWrapper.name = 'NormalizedModelWrapper';
        model.position.set(-center.x, -box.min.y, -center.z);
        normalizedWrapper.scale.setScalar(normScale);
        normalizedWrapper.add(model);

        const body = setupMannequinBody(model);
        let detectedBones = findHumanoidBones(model);
        let start: MannequinState | null = null;
        if (body) {
          Object.assign(detectedBones, mannequinJointBones(body));
          start = createDefaultMannequinState();
          Object.assign(start.shape, options.shape);
          applyBodyShape(body, start.shape);
        } else {
          // Limbs come last, so where joints overlap the limb is the one that gets clicked
          detectedBones = { ...findOtherBones(model, detectedBones), ...detectedBones };
        }
        // Models brought in from outside stay available in the 3D Materials panel
        if (!isLibraryFile(file)) {
          markLibraryFile(file);
          addModel3D(file).catch((err) => console.warn('[3D] Model was not added to the library:', err));
        }
        addStageObject(
          normalizedWrapper,
          {
            name: options.displayName ?? file.name.replace(/\.[^/.]+$/, ''),
            kind: 'imported',
            primitiveType: null,
            file,
            body,
            mannequin: start,
          },
          detectedBones,
          options
        );
      };

      void file
        .arrayBuffer()
        .then((data) => (sceneRef.current === scene ? parseModel3D(data, format) : null))
        .then((model) => model && fitAndAttach(model))
        .catch((err) => {
          console.error(`[3D] ${format} load error:`, err);
          if (sceneRef.current === scene) {
            uiStoreActions.showToast(t('Failed to load 3D model "{name}".', { name: file.name }));
          }
        });
    },
    [addStageObject, t]
  );

  const selectObject = useCallback(
    (id: string) => {
      const obj = objectsRef.current.find((o) => o.id === id);
      if (obj && obj !== activeObjectRef.current) setActiveObject(obj);
    },
    [setActiveObject]
  );

  const updateObject = useCallback(
    (id: string, patch: { name?: string; visible?: boolean }) => {
      const obj = objectsRef.current.find((o) => o.id === id);
      if (!obj) return;
      Object.assign(obj, patch);
      obj.root.visible = obj.visible;
      if (obj === activeObjectRef.current) setActiveObject(obj);
      else publishObjects();
      requestRender();
      commitHistoryNow();
    },
    [commitHistoryNow, publishObjects, requestRender, setActiveObject]
  );

  const duplicateObject = useCallback(
    (id: string) => {
      const obj = objectsRef.current.find((o) => o.id === id);
      if (!obj) return;
      const options = { displayName: obj.name, copyOf: { ...captureStageObject(obj), paint: painterRef.current?.paintOf(id) ?? undefined } };
      if (obj.primitiveType) createPrimitive(obj.primitiveType, options);
      else if (obj.file) loadFromFile(obj.file, options);
    },
    [createPrimitive, loadFromFile]
  );

  const removeObject = useCallback(
    (id: string) => {
      const obj = objectsRef.current.find((o) => o.id === id);
      if (!obj) return;
      // Detached, not freed: undo can bring it back
      detachStageObject(obj);
      objectsRef.current = objectsRef.current.filter((o) => o !== obj);
      if (obj === activeObjectRef.current) setActiveObject(objectsRef.current[objectsRef.current.length - 1] ?? null);
      else publishObjects();
      requestRender();
      commitHistoryNow();
    },
    [commitHistoryNow, publishObjects, requestRender, setActiveObject]
  );

  // Body, face, and finger sliders. History is committed by the panel when a slider is released.
  const updateMannequin = useCallback(
    (next: MannequinState) => {
      const body = mannequinBodyRef.current;
      const prev = use3DStore.getState().mannequin;
      if (!body || !prev) return;
      if (JSON.stringify([prev.shape, prev.face]) !== JSON.stringify([next.shape, next.face])) {
        applyBodyShape(body, next.shape, next.face);
        applyGaze(body, next.face);
        if (activeObjectRef.current) painterRef.current?.reshaped(activeObjectRef.current.id);
      }
      applyHandCurls(body, 'left', next.hands.left, prev.hands.left);
      applyHandCurls(body, 'right', next.hands.right, prev.hands.right);
      setActiveMannequin(next);
      const look = ({ view, shape, face }: MannequinState) => JSON.stringify([view, shape, face]);
      if (look(prev) !== look(next)) syncFigureViews();
      syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
      requestRender();
    },
    [requestRender, setActiveMannequin, syncFigureViews]
  );

  const captureActivePreset = useCallback((choice: Preset3DChoice) => {
    const obj = activeObjectRef.current;
    const data = obj && capturePreset(obj, choice);
    if (!obj || !data) return null;
    const painter = painterRef.current;
    const packed = choice.kind === 'model' && !isPaintEmpty(painter?.paintOf(obj.id)) ? painter!.pack(obj.id) : null;
    if (!packed) return { data, thumbnail: presetThumbnail(obj, choice) };
    const returnTextures = painter!.lendTextures();
    try {
      const thumbnail = presetThumbnail(obj, choice, hasPaintOn);
      return {
        data: { ...data, painted: true },
        thumbnail,
        paint: packed,
        ...(obj.file && !obj.body ? { modelFile: obj.file } : {}),
        onSaved: () => markSaved(obj.id),
      };
    } finally {
      returnTextures();
    }
  }, [markSaved]);

  const applyPresetToStage = useCallback(
    (data: Preset3DData, dropAt?: Load3DModelOptions['dropAt']): boolean => {
      let target: StageObject | null | undefined = activeObjectRef.current;
      let side = sideOfHandle(use3DStore.getState().activeIKHandle);
      if (dropAt) {
        const camera = cameraRef.current;
        if (!camera) return false;
        const ndc = clientToNDC(dropAt.clientX, dropAt.clientY);
        const ray = new THREE.Raycaster();
        ray.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
        for (const { body } of objectsRef.current) {
          // Measured for an earlier pose
          if (body) Object.assign(body.mesh, { boundingBox: null, boundingSphere: null });
        }
        const hits = objectsRef.current
          .filter((o) => o.visible)
          .flatMap((o) => ray.intersectObject(o.root, true).slice(0, 1).map((hit) => ({ o, hit })))
          .sort((a, b) => a.hit.distance - b.hit.distance);
        target = hits[0]?.o;
        side = target && handAt(target, hits[0].hit.point);
      }
      if (!target || !canApplyPreset(data, presetRig(target))) return false;
      applyPreset(target, data, side);
      if (data.shape || data.face) painterRef.current?.reshaped(target.id);
      setActiveObject(target);
      syncIKHandlesToBones(target.bones, target.ikHandles);
      requestRender();
      commitHistoryNow();
      return true;
    },
    [clientToNDC, commitHistoryNow, requestRender, setActiveObject]
  );

  const applyPoseImport = useCallback(
    (pose: PoseImport, frame: number): boolean => {
      const active = activeObjectRef.current;
      const target = [active, ...objectsRef.current.filter((o) => o !== active && o.visible)].find((o) => o && pose.applyTo(o, frame));
      if (!target) return false;
      setActiveObject(target);
      syncIKHandlesToBones(target.bones, target.ikHandles);
      requestRender();
      commitHistoryNow();
      return true;
    },
    [commitHistoryNow, requestRender, setActiveObject]
  );

  // Select IK target limb (either from clicking sphere on canvas or clicking button in inspector)
  const selectIKTarget = useCallback(
    (targetName: string | null) => {
      store3DActions.setActiveIKHandle(targetName);
      syncGizmoAttachment();
    },
    [syncGizmoAttachment]
  );

  // Put one joint or the whole figure back the way the model came in
  const handleResetPose = useCallback(
    (scope: 'joint' | 'all') => {
      const bones = mannequinBonesRef.current;
      if (!bones) return;
      if (scope === 'joint') {
        const key = use3DStore.getState().activeIKHandle?.replace(JOINT_HANDLE_PREFIX, '');
        const bone = key ? bones[key] : undefined;
        if (!bone) return;
        resetJoint(bone);
      } else {
        const body = mannequinBodyRef.current;
        const mannequin = use3DStore.getState().mannequin;
        if (body && mannequin) {
          resetMannequinPose(body);
          applyGaze(body, mannequin.face); // part of the face, not of the pose
          setActiveMannequin({ ...mannequin, hands: createDefaultMannequinState().hands });
        } else {
          Object.values(bones).forEach((bone) => bone && resetJoint(bone));
        }
      }
      syncIKHandlesToBones(bones, ikHandlesRef.current);
      requestRender();
      commitHistoryNow();
    },
    [commitHistoryNow, requestRender, setActiveMannequin]
  );

  const handleMirrorPose = useCallback(() => {
    const target = activeObjectRef.current;
    if (!target?.body) return;
    mirrorPose(target);
    setActiveMannequin(target.mannequin!);
    syncIKHandlesToBones(target.bones, target.ikHandles);
    requestRender();
    commitHistoryNow();
  }, [commitHistoryNow, requestRender, setActiveMannequin]);

  // Hand scanner: poses hands live, and history gets only the pose that is kept
  const handScanRef = useRef<{
    obj: StageObject;
    hands: Map<HandSide, { before: Preset3DData; smoother: HandPoseSmoother; lastTime: number }>;
  } | null>(null);

  const showScannedHand = useCallback(
    (obj: StageObject) => {
      if (obj === activeObjectRef.current && obj.mannequin) setActiveMannequin(obj.mannequin);
      syncIKHandlesToBones(obj.bones, obj.ikHandles);
      requestRender();
    },
    [requestRender, setActiveMannequin]
  );

  const finishHandScan = useCallback(
    (keep: boolean) => {
      const scan = handScanRef.current;
      if (!scan) return;
      handScanRef.current = null;
      if (keep) {
        commitHistoryNow();
        return;
      }
      for (const [side, { before }] of scan.hands) applyPreset(scan.obj, before, side);
      showScannedHand(scan.obj);
    },
    [commitHistoryNow, showScannedHand]
  );

  const startHandScan = useCallback(
    (sides: HandSide[]): boolean => {
      finishHandScan(false);
      const obj = activeObjectRef.current;
      if (!obj?.body) return false;
      const hands: NonNullable<typeof handScanRef.current>['hands'] = new Map();
      for (const side of sides) {
        const before = obj.body.hands.includes(side) ? capturePreset(obj, { kind: 'hand', side }) : null;
        if (before) hands.set(side, { before, smoother: new HandPoseSmoother(), lastTime: performance.now() });
      }
      if (!hands.size) return false;
      handScanRef.current = { obj, hands };
      return true;
    },
    [finishHandScan]
  );

  const poseScannedHands = useCallback(
    (seen: Array<[HandSide, TrackedHand]>) => {
      const scan = handScanRef.current;
      const body = scan?.obj.body;
      if (!scan || !body) return;
      const now = performance.now();
      for (const [side, hand] of seen) {
        const target = scan.hands.get(side);
        const solved = target && solveHandPose(body, side, hand);
        const mannequin = scan.obj.mannequin;
        if (!target || !solved || !mannequin) continue;
        const pose = target.smoother.next(solved, now - target.lastTime);
        target.lastTime = now;
        applyHandPose(body, pose);
        scan.obj.mannequin = { ...mannequin, hands: { ...mannequin.hands, [side]: pose.curls } };
      }
      showScannedHand(scan.obj);
    },
    [showScannedHand]
  );

  // Load initialFile if supplied when opening 3D stage
  useEffect(() => {
    if (initialFile && isOpen && sceneRef.current) {
      const fileKey = `${initialFile.name}-${initialFile.size}-${initialFile.lastModified}`;
      if (loadedFileKeyRef.current !== fileKey) {
        loadedFileKeyRef.current = fileKey;
        loadFromFile(initialFile);
      }
    }
  }, [initialFile, isOpen, loadFromFile, sceneReadyVersion]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    files.forEach((file) => loadFromFile(file));
  };

  // Baking draws with another renderer, which needs textures of its own
  const withLentPaint = useCallback(async <T,>(bake: () => Promise<T>): Promise<T> => {
    const painter = painterRef.current;
    await painter?.settled();
    const takeBack = painter?.lendTextures();
    try {
      return await bake();
    } finally {
      if (painterRef.current === painter) takeBack?.();
    }
  }, []);

  // Helper to toggle scene helper objects around baking
  const setHelpersVisible = useCallback((visible: boolean) => {
    const s = use3DStore.getState();
    if (visible) syncGizmoAttachment();
    else if (transformHelperRef.current) transformHelperRef.current.visible = false;
    if (gridHelperRef.current) {
      gridHelperRef.current.visible = visible && s.showGrid && activeToolRef.current === '3d';
    }
    syncHandleVisibility(visible);
    if (visible) {
      requestRender();
    }
  }, [requestRender, syncGizmoAttachment, syncHandleVisibility]);

  // Live preview render for the standalone LT Extraction Modal (fast capped resolution, non-destructive)
  const handleRenderLTPreview = useCallback(
    async (settings: LTConversionSettings): Promise<LTPreviewBuffers | null> => {
      if (!sceneRef.current || !cameraRef.current || !modelRootRef.current) return null;

      const MAX_PREVIEW_DIM = 680;
      const aspect = dimensions.width / Math.max(1, dimensions.height);
      let previewW = dimensions.width;
      let previewH = dimensions.height;
      if (previewW > MAX_PREVIEW_DIM || previewH > MAX_PREVIEW_DIM) {
        if (previewW >= previewH) {
          previewW = MAX_PREVIEW_DIM;
          previewH = Math.max(1, Math.round(MAX_PREVIEW_DIM / aspect));
        } else {
          previewH = MAX_PREVIEW_DIM;
          previewW = Math.max(1, Math.round(MAX_PREVIEW_DIM * aspect));
        }
      }

      const prevShadowVis = shadowPlaneRef.current?.visible ?? false;
      try {
        setHelpersVisible(false);
        if (shadowPlaneRef.current) shadowPlaneRef.current.visible = false;

        const docDpi = dimensions.dpi ?? 600;
        const previewScale = previewW / Math.max(1, dimensions.width);
        const previewDpi = Math.max(72, Math.round(docDpi * previewScale));

        const result = await withLentPaint(() => bake3DToLineAndTone({
          scene: sceneRef.current!,
          camera: cameraRef.current!,
          dimensions: { width: previewW, height: previewH, dpi: previewDpi },
          dpi: previewDpi,
          activeRenderer: rendererRef.current,
          lineWidth: settings.lineWidth,
          lineThreshold: settings.lineThreshold,
          toneCount: settings.toneCount,
          toneFrequencies: settings.toneFrequencies,
          antiAliasing: settings.antiAliasing ?? false,
          disposeOnComplete: false,
          previewOnly: true,
        }));

        return {
          lineCanvas: result.lineCanvas,
          toneCanvases: result.toneCanvases,
        };
      } finally {
        setHelpersVisible(true);
        if (shadowPlaneRef.current) {
          shadowPlaneRef.current.visible = prevShadowVis;
        }
        // `bake3DToLineAndTone` temporarily resizes the shared activeRenderer; repaint live preview
        requestRender();
      }
    },
    [dimensions.height, dimensions.width, requestRender, setHelpersVisible]
  );

  // 3D LT Lineart & Screentone Extraction
  const handleExtractLineAndTone = useCallback(
    async (settings?: LTConversionSettings) => {
      const s = use3DStore.getState();
      if (!sceneRef.current || !cameraRef.current || !modelRootRef.current || s.isBaking) return;
      store3DActions.setIsBaking(true);

      try {
        setHelpersVisible(false);
        if (shadowPlaneRef.current) shadowPlaneRef.current.visible = false;

        const effectiveLineWidth = settings?.lineWidth ?? 1;
        const effectiveThreshold = settings?.lineThreshold ?? 0.28;
        const effectiveToneCount = settings?.toneCount ?? 2;
        const modelDisplayName = s.loadedModelName
          ? s.loadedModelName.replace(/\.[^/.]+$/, '')
          : '3D Model';
        const targetFolderName =
          settings?.folderName?.trim() ||
          t('3D Extraction [{name}]', { name: td(modelDisplayName) });

        const extracted = await withLentPaint(() => bake3DToLineAndTone({
          scene: sceneRef.current!,
          camera: cameraRef.current!,
          dimensions,
          dpi: dimensions.dpi ?? 600,
          activeRenderer: rendererRef.current,
          modelName: modelDisplayName,
          targetFolderName,
          lineWidth: effectiveLineWidth,
          lineThreshold: effectiveThreshold,
          toneCount: effectiveToneCount,
          toneFrequencies: settings?.toneFrequencies,
          antiAliasing: settings?.antiAliasing ?? false,
          disposeOnComplete: false,
          onInsertLayers: (layers, canvases) => {
            for (let i = layers.length - 1; i >= 0; i--) {
              onInsertRasterLayer(layers[i], canvases[i]);
            }
          },
        }));
        for (const c of extracted.allCanvases) {
          c.width = 0;
          c.height = 0;
        }

        store3DActions.setIsBaking(false);
        setIsLTModalOpen(false);
        setHelpersVisible(true);
        await closeStage();
      } catch (err) {
        console.error('[3D] Failed to extract line & tone:', err);
        store3DActions.setIsBaking(false);
        setHelpersVisible(true);
        if (shadowPlaneRef.current) {
          shadowPlaneRef.current.visible =
            use3DStore.getState().lighting.castGroundShadow &&
            use3DStore.getState().lighting.keyLight.enabled;
        }
        requestRender();
      }
    },
    [closeStage, dimensions, onInsertRasterLayer, requestRender, setHelpersVisible, t, td]
  );

  // Bake 3D view into a standard 2D Raster Layer
  const handleBakeTo2D = useCallback(
    async (closeAfter = true) => {
      const s = use3DStore.getState();
      if (!sceneRef.current || !cameraRef.current || !modelRootRef.current || s.isBaking) return;
      store3DActions.setIsBaking(true);

      try {
        setHelpersVisible(false);
        const result = await withLentPaint(() => bake3DToRasterLayer({
          scene: sceneRef.current!,
          camera: cameraRef.current!,
          dimensions,
          activeRenderer: rendererRef.current,
          layerName: s.loadedModelName
            ? t('3D ({name})', { name: td(s.loadedModelName) })
            : t('3D Model'),
          opacity: s.opacity,
          blendMode: 'normal',
          disposeOnComplete: false,
          onInsertLayer: (layer, rasterCanvas) => {
            onInsertRasterLayer(layer, rasterCanvas);
          },
        }));
        result.canvas.width = 0;
        result.canvas.height = 0;

        onBakeSuccess?.(result.layer);
        store3DActions.setIsBaking(false);
        setHelpersVisible(true);
        if (closeAfter) await closeStage();
      } catch (err) {
        console.error('[3D] Failed to rasterize 3D layer:', err);
        store3DActions.setIsBaking(false);
        setHelpersVisible(true);
      }
    },
    [closeStage, dimensions, onBakeSuccess, onInsertRasterLayer, setHelpersVisible, t, td]
  );

  // Register imperative bridge for ToolPropertyInspector & Global Ctrl+Z / Ctrl+Y
  useEffect(() => {
    if (!isOpen) return;
    scene3DBridge.triggerFilePicker = () => fileInputRef.current?.click();
    scene3DBridge.loadFile = loadFromFile;
    scene3DBridge.createPrimitive = createPrimitive;
    scene3DBridge.selectObject = selectObject;
    scene3DBridge.updateObject = updateObject;
    scene3DBridge.duplicateObject = duplicateObject;
    scene3DBridge.removeObject = removeObject;
    scene3DBridge.updateMannequin = updateMannequin;
    scene3DBridge.capturePreset = captureActivePreset;
    scene3DBridge.applyPreset = applyPresetToStage;
    scene3DBridge.applyPoseImport = applyPoseImport;
    scene3DBridge.applyNumericTransform = applyNumericTransform;
    scene3DBridge.applyTransformDelta = applyTransformDelta;
    scene3DBridge.rotateModelYaw = rotateModelYaw;
    scene3DBridge.snapToGround = handleSnapToGround;
    scene3DBridge.resetModelTransform = handleResetModelTransform;
    scene3DBridge.resetCamera = handleResetCamera;
    scene3DBridge.setCamera = setCamera;
    scene3DBridge.frameCamera = frameCamera;
    scene3DBridge.resetPose = handleResetPose;
    scene3DBridge.mirrorPose = handleMirrorPose;
    scene3DBridge.startHandScan = startHandScan;
    scene3DBridge.poseScannedHands = poseScannedHands;
    scene3DBridge.finishHandScan = finishHandScan;
    scene3DBridge.selectIKTarget = selectIKTarget;
    scene3DBridge.syncPerspectiveRulerNow = () => schedulePerspectiveRulerSync(true);
    scene3DBridge.bakeTo2D = handleBakeTo2D;
    scene3DBridge.extractLineAndTone = handleExtractLineAndTone;
    scene3DBridge.commitHistoryNow = commitHistoryNow;
    scene3DBridge.undo = handleUndo3D;
    scene3DBridge.redo = handleRedo3D;
    scene3DBridge.canUndo = () =>
      historyStackRef.current.canUndo() || historyDebounceTimerRef.current !== null || painterRef.current?.isBusy === true;
    scene3DBridge.canRedo = () => historyStackRef.current.canRedo();
    // After this commit's effects, so a stage that is still being set up doesn't swallow the model
    const readyTimer = setTimeout(() => {
      const { onReady } = scene3DBridge;
      scene3DBridge.onReady = undefined;
      onReady?.forEach((place) => place());
    });

    return () => {
      clearTimeout(readyTimer);
      scene3DBridge.triggerFilePicker = undefined;
      scene3DBridge.loadFile = undefined;
      scene3DBridge.createPrimitive = undefined;
      scene3DBridge.selectObject = undefined;
      scene3DBridge.updateObject = undefined;
      scene3DBridge.duplicateObject = undefined;
      scene3DBridge.removeObject = undefined;
      scene3DBridge.updateMannequin = undefined;
      scene3DBridge.capturePreset = undefined;
      scene3DBridge.applyPreset = undefined;
      scene3DBridge.applyPoseImport = undefined;
      scene3DBridge.applyNumericTransform = undefined;
      scene3DBridge.applyTransformDelta = undefined;
      scene3DBridge.rotateModelYaw = undefined;
      scene3DBridge.snapToGround = undefined;
      scene3DBridge.resetModelTransform = undefined;
      scene3DBridge.resetCamera = undefined;
      scene3DBridge.setCamera = undefined;
      scene3DBridge.frameCamera = undefined;
      scene3DBridge.resetPose = undefined;
      scene3DBridge.mirrorPose = undefined;
      scene3DBridge.startHandScan = undefined;
      scene3DBridge.poseScannedHands = undefined;
      scene3DBridge.finishHandScan = undefined;
      scene3DBridge.selectIKTarget = undefined;
      scene3DBridge.syncPerspectiveRulerNow = undefined;
      scene3DBridge.bakeTo2D = undefined;
      scene3DBridge.extractLineAndTone = undefined;
      scene3DBridge.commitHistoryNow = undefined;
      scene3DBridge.undo = undefined;
      scene3DBridge.redo = undefined;
      scene3DBridge.canUndo = undefined;
      scene3DBridge.canRedo = undefined;
    };
  }, [
    isOpen,
    loadFromFile,
    createPrimitive,
    selectObject,
    updateObject,
    duplicateObject,
    removeObject,
    updateMannequin,
    captureActivePreset,
    applyPresetToStage,
    applyPoseImport,
    applyNumericTransform,
    applyTransformDelta,
    rotateModelYaw,
    handleSnapToGround,
    handleResetModelTransform,
    handleResetCamera,
    setCamera,
    frameCamera,
    handleResetPose,
    handleMirrorPose,
    startHandScan,
    poseScannedHands,
    finishHandScan,
    selectIKTarget,
    schedulePerspectiveRulerSync,
    handleBakeTo2D,
    handleExtractLineAndTone,
    commitHistoryNow,
    handleUndo3D,
    handleRedo3D,
  ]);

  // Non-passive Wheel listener: Unmodified wheel dollies 3D camera; Ctrl/Meta+Wheel zooms 2D canvas
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !isOpen) return;

    const handleWheel = (e: WheelEvent) => {
      if (painterRef.current?.isDrawing) {
        // The view can't change under a stroke
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const wheelAction = resolve3DWheelAction({
        activeTool: isPaintingOnModels(activeToolRef.current) ? '3d' : activeToolRef.current,
        isSpaceDown: isSpaceDownRef.current,
        isReferenceVisible: use3DStore.getState().isReferenceVisible,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      });
      if (wheelAction === 'camera-zoom') {
        e.preventDefault();
        e.stopPropagation();
        const delta = Math.sign(e.deltaY) * Math.min(80, Math.abs(e.deltaY));
        applyTransformDelta('camera-zoom', 0, delta * 0.45, false);
        scheduleDebouncedHistoryCommit();
      }
    };

    mount.addEventListener('wheel', handleWheel, { passive: false });
    return () => mount.removeEventListener('wheel', handleWheel);
  }, [isOpen, applyTransformDelta, scheduleDebouncedHistoryCommit]);

  // Arrow-key fine nudge when 3D tool is active (Arrows = move, Shift+Arrows = 15° rotate)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (activeToolRef.current !== '3d' || !modelRootRef.current) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (use3DStore.getState().activeIKHandle) {
          e.preventDefault();
          selectIKTarget(null);
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        const active = activeObjectRef.current;
        if (!active || !use3DStore.getState().isReferenceVisible || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        // Otherwise the same key goes on to clear the 2D layer
        e.stopImmediatePropagation();
        removeObject(active.id);
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const model = modelRootRef.current;
        if (e.shiftKey) {
          const stepRad = THREE.MathUtils.degToRad(15);
          if (e.key === 'ArrowLeft') {
            model.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -stepRad));
          } else if (e.key === 'ArrowRight') {
            model.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), stepRad));
          } else if (e.key === 'ArrowUp') {
            model.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -stepRad));
          } else if (e.key === 'ArrowDown') {
            model.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), stepRad));
          }
          model.quaternion.normalize();
        } else {
          const step = 0.08;
          if (e.key === 'ArrowLeft') model.position.x -= step;
          if (e.key === 'ArrowRight') model.position.x += step;
          if (e.key === 'ArrowUp') model.position.y += step;
          if (e.key === 'ArrowDown') model.position.y -= step;
        }
        model.updateMatrixWorld(true);
        syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
        requestRender();
        scheduleTransformSyncToStore();
        scheduleDebouncedHistoryCommit();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, removeObject, requestRender, selectIKTarget, scheduleTransformSyncToStore, scheduleDebouncedHistoryCommit]);

  // Capture-phase guard: Alt+Left, Middle-click, or Right-click ALWAYS suppress TransformControls so camera control never gets blocked by gizmo rings
  const handleHostPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isInteractive || use3DStore.getState().isBaking) return;
    const tc = transformControlsRef.current;
    if (tc && (e.altKey || e.button !== 0)) {
      tc.enabled = false;
      gizmoSuppressedRef.current = true;
    }
  };

  // While painting, the right button turns the camera and the middle one moves it, as with the 3D tool
  const startPaintPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (paintPointerDown(e) || use3DStore.getState().isBaking) return;
    if ((e.button !== 1 && e.button !== 2) || painterRef.current?.isDrawing) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    canvasDragRef.current = {
      action: e.button === 1 ? 'camera-pan' : 'camera-orbit',
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
      accumYawDeg: 0,
      accumPitchDeg: 0,
      accumRollDeg: 0,
      startQuat: null,
      startScale: null,
      startPos: null,
      totalDx: 0,
      totalDy: 0,
    };
  };

  // Unified deterministic Pointer Down handler (obeys resolve3DPointerAction rules)
  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isPaintActive) {
      startPaintPointer(e);
      return;
    }
    if (!isInteractive || use3DStore.getState().isBaking) return;

    const tc = transformControlsRef.current;
    const isGizmoHit = Boolean(tc && tc.enabled && (tc.dragging || tc.axis !== null));
    const state = use3DStore.getState();

    // Raycast IK handles & model meshes in exact canvas NDC space
    let hitIKName: string | null = null;
    let hitObject: StageObject | undefined;
    let hitFace: THREE.Face | null | undefined;
    if (cameraRef.current && e.button === 0 && !e.altKey) {
      const ndc = clientToNDC(e.clientX, e.clientY);
      raycasterRef.current.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), cameraRef.current);

      if (!isGizmoHit && ikHandlesContainerRef.current && ikHandlesContainerRef.current.visible) {
        const ikHits = raycasterRef.current.intersectObjects(ikHandlesContainerRef.current.children, true);
        if (ikHits.length > 0) {
          const found = ikHits[0].object;
          hitIKName =
            found.userData?.ikHandleName || found.parent?.userData?.ikHandleName || null;
        }
      }

      if (!isGizmoHit && jointHandlesRef.current?.points.visible) {
        const joint = jointHandlesRef.current.pick(ndc.x, ndc.y);
        if (joint) hitIKName = JOINT_HANDLE_PREFIX + joint;
      }

      if (!hitIKName) {
        const shown = objectsRef.current.filter((o) => o.visible);
        const hit = raycasterRef.current
          .intersectObjects(shown.map((o) => o.root), true)
          .find((h) => !h.object.userData?.is3DHelper);
        for (let node = hit?.object ?? null; node && !hitObject; node = node.parent) {
          hitObject = shown.find((o) => o.root === node);
        }
        if (hitObject?.body?.hasFace) hitFace = hit?.face;
      }
    }

    const action = resolve3DPointerAction({
      activeTool: activeToolRef.current,
      isSpaceDown: isSpaceDownRef.current,
      isReferenceVisible: state.isReferenceVisible,
      button: e.button,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      activeMode: state.activeMode,
      gizmoMode: state.gizmoMode,
      isGizmoHit,
      isIKHandleHit: Boolean(hitIKName),
      isModelHit: Boolean(hitObject),
      hasModel: Boolean(modelRootRef.current),
    });

    if (action === 'pass-through-2d') {
      return;
    }

    e.stopPropagation();

    // The gizmo covers part of a head, so a click that lands on it counts too
    facePressRef.current =
      hitFace && hitObject?.body && (action === 'gizmo-drag' || action.startsWith('model-'))
        ? {
            part: faceGroupAt(
              hitObject.body.shapeDeltas,
              [hitFace.a, hitFace.b, hitFace.c].map((v) => originalVertex(hitObject!.body!.mesh.geometry, v)) as [number, number, number]
            ),
            x: e.clientX,
            y: e.clientY,
          }
        : null;

    if (action === 'gizmo-drag') {
      // TransformControls owns this drag cleanly
      return;
    }

    if (action === 'ik-select' && hitIKName) {
      e.preventDefault();
      selectIKTarget(hitIKName);
      return;
    }

    // Begin our unified camera/model drag
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (hitObject && hitObject !== activeObjectRef.current && action.startsWith('model-')) {
      setActiveObject(hitObject);
    }
    const model = modelRootRef.current;
    canvasDragRef.current = {
      action,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
      accumYawDeg: 0,
      accumPitchDeg: 0,
      accumRollDeg: 0,
      startQuat: model ? model.quaternion.clone() : null,
      startScale: model ? model.scale.clone() : null,
      startPos: model ? model.position.clone() : null,
      totalDx: 0,
      totalDy: 0,
    };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isPaintActive && paintPointerMove(e)) return;
    const drag = canvasDragRef.current;
    if (!drag) return;

    const dx = e.clientX - drag.lastX;
    const dy = e.clientY - drag.lastY;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    drag.totalDx += dx;
    drag.totalDy += dy;

    if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 3) {
      drag.moved = true;
    }

    const snap = e.shiftKey || use3DStore.getState().snapEnabled;
    const model = modelRootRef.current;
    const camera = cameraRef.current;

    // Clean 15° rotation snapping relative to drag start quaternion when Shift/Snap is active
    if (
      snap &&
      model &&
      camera &&
      drag.startQuat &&
      (drag.action === 'model-rotate' ||
        drag.action === 'model-rotate-yaw' ||
        drag.action === 'model-rotate-roll')
    ) {
      const meta = viewportMetaRef.current;
      const camState = navigation
        ? navigation.getCameraState()
        : { rotation: meta.rotation, flipX: meta.flipX, flipY: meta.flipY };
      const mapped = mapScreenDeltaToCanvasDelta(
        drag.totalDx,
        drag.totalDy,
        camState.rotation,
        camState.flipX,
        camState.flipY
      );
      const degPerPx = 0.55;
      model.quaternion.copy(drag.startQuat);

      if (drag.action === 'model-rotate') {
        const yawDeg = snapAngleDeg(mapped.dx * degPerPx, 15);
        const pitchDeg = snapAngleDeg(mapped.dy * degPerPx, 15);
        const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
        const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
        model.quaternion
          .premultiply(new THREE.Quaternion().setFromAxisAngle(camUp, THREE.MathUtils.degToRad(yawDeg)))
          .premultiply(new THREE.Quaternion().setFromAxisAngle(camRight, THREE.MathUtils.degToRad(pitchDeg)))
          .normalize();
      } else if (drag.action === 'model-rotate-yaw') {
        const yawDeg = snapAngleDeg(mapped.dx * degPerPx, 15);
        model.quaternion
          .premultiply(
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(yawDeg))
          )
          .normalize();
      } else if (drag.action === 'model-rotate-roll') {
        const rollDeg = snapAngleDeg(mapped.dx * degPerPx, 15);
        const camDir = new THREE.Vector3();
        camera.getWorldDirection(camDir);
        model.quaternion
          .premultiply(new THREE.Quaternion().setFromAxisAngle(camDir, THREE.MathUtils.degToRad(rollDeg)))
          .normalize();
      }
      model.updateMatrixWorld(true);
      syncIKHandlesToBones(mannequinBonesRef.current, ikHandlesRef.current);
      requestRender();
      scheduleTransformSyncToStore();
      return;
    }

    if (dx !== 0 || dy !== 0) {
      applyTransformDelta(drag.action, dx, dy, snap);
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (paintPointerUp(e, e.type === 'pointercancel')) return;
    if (gizmoSuppressedRef.current) {
      gizmoSuppressedRef.current = false;
      syncGizmoAttachment();
    }

    const press = facePressRef.current;
    facePressRef.current = null;
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4) {
      store3DActions.setFaceGroup(press.part);
      store3DActions.setFigureTab('face');
    }

    const drag = canvasDragRef.current;
    if (!drag) return;

    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    // Clicking empty space (without dragging) deselects an active IK handle so model gizmo returns
    if (!drag.moved && drag.action === 'camera-orbit' && use3DStore.getState().activeIKHandle) {
      selectIKTarget(null);
    } else if (drag.moved) {
      commitHistoryNow();
    }

    canvasDragRef.current = null;
  };

  if (!isOpen) return null;

  const cursorClass = isPaintActive
    ? activeTool === 'pipette'
      ? 'cursor-crosshair'
      : 'cursor-none'
    : !isInteractive
    ? ''
    : activeMode.startsWith('camera') || activeMode === 'smart'
      ? 'cursor-grab active:cursor-grabbing'
      : activeMode === 'model-scale'
        ? 'cursor-nesw-resize'
        : activeMode.startsWith('model-rotate')
          ? 'cursor-crosshair'
          : 'cursor-move';

  return (
    <>
      {/* 3D WebGL Canvas Stage (pointer-events-none when drawing with 2D tools or holding Space!) */}
      <div
        ref={mountRef}
        data-testid="local-3d-stage"
        className={`absolute inset-0 z-30 select-none overflow-visible ${
          isInteractive || isPaintActive ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
        style={{
          width: `${dimensions.width}px`,
          height: `${dimensions.height}px`,
          visibility: isReferenceVisible ? 'visible' : 'hidden',
        }}
        onContextMenu={(e) => {
          if (isInteractive || isPaintActive) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <div
          ref={canvasHostRef}
          onPointerDownCapture={handleHostPointerDownCapture}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
          onPointerLeave={paintPointerLeave}
          className={`w-full h-full block ${cursorClass}`}
          style={{ opacity }}
        />
        {isPaintActive && activeTool !== 'pipette' && (
          <div
            ref={paintCursorRef}
            className="absolute left-0 top-0 rounded-full pointer-events-none mix-blend-difference"
            style={{
              visibility: 'hidden',
              width: `${Math.max(2 / zoom, brushSize)}px`,
              height: `${Math.max(2 / zoom, brushSize)}px`,
              boxShadow: `0 0 0 ${1 / zoom}px #fff`,
            }}
          />
        )}
      </div>

      {/* Compact On-Canvas Floating 3D Bar & Separate LT Preview Modal (Rendered via Portal) */}
      {createPortal(
        <>
          {webglError && (
            <div className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none">
              <div
                data-native-occluder="true"
                className="bg-ui-floating border border-ui-danger/50 rounded-ui-lg px-5 py-4 flex flex-col items-center space-y-2.5 pointer-events-auto shadow-ui-popover text-center max-w-xs"
              >
                <p className="text-xs font-medium text-ui-danger">{t('3D Viewport Unavailable')}</p>
                <p className="text-[11px] text-ui-muted break-words">{webglError}</p>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1 bg-ui-control hover:bg-ui-control-hover border border-ui-subtle text-ui-primary rounded-ui-sm text-xs transition-colors cursor-pointer"
                >
                  {t('Close')}
                </button>
              </div>
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={STAGE_FILE_ACCEPT}
            className="hidden"
            onChange={handleFileUpload}
          />
          <Csp3DToolbar
            is3DToolActive={is3DToolActive}
            onActivate3DTool={() => toolStoreActions.selectTool('3d')}
            onDirectDrag={(mode, dx, dy, snap) => applyTransformDelta(mode, dx, dy, snap)}
            onDirectDragEnd={commitHistoryNow}
            onTriggerImport={() => fileInputRef.current?.click()}
            onCreatePrimitive={createPrimitive}
            onSnapToGround={handleSnapToGround}
            onUndo={() => {
              handleUndo3D();
            }}
            onRedo={() => {
              handleRedo3D();
            }}
            onOpenLTModal={() => setIsLTModalOpen(true)}
            isLTModalOpen={isLTModalOpen}
            onBakeTo2D={(closeAfter) => {
              void handleBakeTo2D(closeAfter);
            }}
            onClose={() => void closeStage()}
          />
          {isHandScannerOpen && (
            <React.Suspense fallback={null}>
              <LazyHandScanner />
            </React.Suspense>
          )}
          <LTExtractionModal
            isOpen={isLTModalOpen}
            modelName={loadedModelName || '3D Model'}
            dimensions={dimensions}
            isExtracting={isBaking}
            onRenderPreview={handleRenderLTPreview}
            onExtract={(settings) => {
              void handleExtractLineAndTone(settings);
            }}
            onClose={() => setIsLTModalOpen(false)}
          />
        </>,
        document.body
      )}
    </>
  );
};
