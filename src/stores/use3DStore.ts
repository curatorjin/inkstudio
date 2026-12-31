import { createStore } from './createStore';
import {
  DEFAULT_3D_LIGHTING,
  Gizmo3DMode,
  Gizmo3DSpace,
  Object3DSnapshot,
  Scene3DLightingSettings,
  Shading3DMode,
  Tool3DMode,
} from '../utils/tool3DRules';
import type { BodyShape, HandSide, MannequinState } from '../utils/mannequinBody';
import type { TrackedHand } from '../utils/handTracking';
import type { Preset3DChoice, Preset3DData } from '../utils/presets3D';
import { DEFAULT_CAMERA_VIEW, type Camera3DView } from '../utils/camera3D';
import type { Primitive3DType } from '../utils/primitives3D';
import type { PoseImport } from '../utils/poseImport';
import type { ModelPaint, PaintLayer, PaintSize } from '../utils/paint3D/paintState';
import type { ModelPainter, PaintPackage } from '../utils/paint3D/modelPainter';
import { DEFAULT_STRAND_STYLE, type StrandStyle } from '../utils/paint3D/strandStyle';
import { LTConversionSettings } from '../types/editor';

export interface Model3DTransformState {
  position: [number, number, number];
  rotation: [number, number, number]; // degrees
  scale: [number, number, number]; // multiplier (1 = 100%)
  uniformScale: boolean;
}

export const INITIAL_MODEL_3D_TRANSFORM: Model3DTransformState = {
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
  uniformScale: true,
};

/** `limbs`: drag hands, feet, and head. `joints`: rotate any single joint. */
export type PoseMode = 'limbs' | 'joints';

/** Tabs of the figure settings */
export type FigureTab = 'pose' | 'body' | 'face' | 'hands';

/** A model on the stage as the 3D Layers panel lists it */
export interface Stage3DObjectInfo {
  id: string;
  name: string;
  visible: boolean;
  posable: boolean;
  primitiveType: Primitive3DType | null;
}

export interface Paint3DSettings {
  /** Strokes become strands with a volume of their own instead of paint on the surface */
  volume: boolean;
  symmetry: boolean;
  /** See `PaintOptions.angleLimit` */
  angleLimit: number;
  /** Texture size of models that aren't painted yet */
  size: PaintSize;
  /** Shows the colors as they were picked, without light and shadow */
  unlit: boolean;
  strands: StrandStyle;
}

export interface Scene3DStoreState {
  /** Everything on the stage, oldest first. The fields about "the model" below describe the selected one. */
  objects: Stage3DObjectInfo[];
  activeObjectId: string | null;
  activeMode: Tool3DMode;
  gizmoMode: Gizmo3DMode;
  gizmoSpace: Gizmo3DSpace;
  snapEnabled: boolean;
  isReferenceVisible: boolean;
  loadedModelName: string | null;
  modelKind: 'none' | 'imported' | 'primitive';
  activePrimitiveType: Primitive3DType | null;
  isMannequinActive: boolean;
  mannequin: MannequinState | null; // sliders of the built-in mannequin, null for other models
  mannequinHands: HandSide[];
  /** The model has face sliders */
  mannequinHasFace: boolean;
  /** Null until the user picks one: the panel then opens on what the model is mostly about */
  figureTab: FigureTab | null;
  /** Part of the face whose sliders are shown */
  faceGroup: string;
  /** Limb (IK) handles exist: true for figures, false for separate hands */
  hasLimbHandles: boolean;
  poseMode: PoseMode;
  activeIKHandle: string | null;
  showIKHandles: boolean;
  /** The window that poses a hand with the camera */
  isHandScannerOpen: boolean;
  /** Hands it poses, as picked on the Hands tab */
  handScannerSide: HandSide | 'both';
  isBaking: boolean;
  /** Brushes and erasers paint on the models instead of the layer */
  isPainting3D: boolean;
  paint3D: Paint3DSettings;
  /** Paint of every model that was painted on, by model */
  paints: Record<string, ModelPaint>;
  /** Model that is being laid out for painting */
  preparingPaintId: string | null;
  canUndo3D: boolean;
  canRedo3D: boolean;
  modelTransform: Model3DTransformState;
  lighting: Scene3DLightingSettings;
  shadingMode: Shading3DMode;
  materialRoughness: number; // 0.1..1.0
  toonOutline: boolean;
  opacity: number; // 0.1..1.0
  showGrid: boolean;
  /** Change it through `scene3DBridge.setCamera`, which also moves the real camera */
  camera: Camera3DView;
  syncCameraPerspective: boolean;
  previousToolBefore3D: string | null;
}

const cloneDefaultLighting = (): Scene3DLightingSettings => ({
  keyLight: { ...DEFAULT_3D_LIGHTING.keyLight },
  rimLight: { ...DEFAULT_3D_LIGHTING.rimLight },
  ambientIntensity: DEFAULT_3D_LIGHTING.ambientIntensity,
  ambientColor: DEFAULT_3D_LIGHTING.ambientColor,
  castGroundShadow: DEFAULT_3D_LIGHTING.castGroundShadow,
  shadowOpacity: DEFAULT_3D_LIGHTING.shadowOpacity,
});

const createInitial3DState = (): Scene3DStoreState => ({
  objects: [],
  activeObjectId: null,
  activeMode: 'smart',
  gizmoMode: 'rotate',
  gizmoSpace: 'local',
  snapEnabled: false,
  isReferenceVisible: true,
  loadedModelName: null,
  modelKind: 'none',
  activePrimitiveType: null,
  isMannequinActive: false,
  mannequin: null,
  mannequinHands: [],
  mannequinHasFace: false,
  figureTab: null,
  faceGroup: 'eyes',
  hasLimbHandles: false,
  poseMode: 'limbs',
  activeIKHandle: null,
  showIKHandles: true,
  isHandScannerOpen: false,
  handScannerSide: 'right',
  isBaking: false,
  isPainting3D: false,
  paint3D: {
    volume: false,
    symmetry: false,
    angleLimit: 85,
    size: 2048,
    unlit: false,
    strands: { ...DEFAULT_STRAND_STYLE },
  },
  paints: {},
  preparingPaintId: null,
  canUndo3D: false,
  canRedo3D: false,
  modelTransform: {
    position: [...INITIAL_MODEL_3D_TRANSFORM.position],
    rotation: [...INITIAL_MODEL_3D_TRANSFORM.rotation],
    scale: [...INITIAL_MODEL_3D_TRANSFORM.scale],
    uniformScale: true,
  },
  lighting: cloneDefaultLighting(),
  shadingMode: 'shaded',
  materialRoughness: 0.4,
  toonOutline: false,
  opacity: 0.92,
  showGrid: true,
  camera: DEFAULT_CAMERA_VIEW,
  syncCameraPerspective: false,
  previousToolBefore3D: null,
});

export const use3DStore = createStore<Scene3DStoreState>(createInitial3DState);

export const store3DActions = {
  setActiveMode(activeMode: Tool3DMode): void {
    use3DStore.setState({ activeMode });
  },

  setGizmoMode(gizmoMode: Gizmo3DMode): void {
    use3DStore.setState({ gizmoMode });
  },

  setGizmoSpace(gizmoSpace: Gizmo3DSpace): void {
    use3DStore.setState({ gizmoSpace });
  },

  setSnapEnabled(snapEnabled: boolean): void {
    use3DStore.setState({ snapEnabled });
  },

  setReferenceVisible(isReferenceVisible: boolean): void {
    use3DStore.setState({ isReferenceVisible });
  },

  toggleReferenceVisible(): void {
    use3DStore.setState((prev) => ({ isReferenceVisible: !prev.isReferenceVisible }));
  },

  setObjects(objects: Stage3DObjectInfo[], activeObjectId: string | null): void {
    use3DStore.setState({ objects, activeObjectId });
  },

  setLoadedModel(
    loadedModelName: string | null,
    modelKind: 'none' | 'imported' | 'primitive',
    isMannequinActive: boolean,
    activePrimitiveType: Primitive3DType | null = null
  ): void {
    use3DStore.setState({
      loadedModelName,
      modelKind,
      activePrimitiveType: modelKind === 'primitive' ? activePrimitiveType : null,
      isMannequinActive,
      activeIKHandle: null,
    });
  },

  setMannequin(mannequin: MannequinState | null, parts?: { hands: HandSide[]; hasFace: boolean }): void {
    use3DStore.setState((prev) => {
      if (!parts) return { mannequin };
      const sameKind = parts.hasFace === prev.mannequinHasFace && parts.hands.length === prev.mannequinHands.length;
      return {
        mannequin,
        mannequinHands: parts.hands,
        mannequinHasFace: parts.hasFace,
        figureTab: sameKind ? prev.figureTab : null,
      };
    });
  },

  setFigureTab(figureTab: FigureTab): void {
    use3DStore.setState({ figureTab });
  },

  setFaceGroup(faceGroup: string): void {
    use3DStore.setState({ faceGroup });
  },

  setLimbHandles(hasLimbHandles: boolean): void {
    use3DStore.setState((prev) => ({
      hasLimbHandles,
      poseMode: hasLimbHandles ? prev.poseMode : 'joints',
    }));
  },

  setPoseMode(poseMode: PoseMode): void {
    use3DStore.setState({ poseMode, activeIKHandle: null });
  },

  setActiveIKHandle(activeIKHandle: string | null): void {
    use3DStore.setState({ activeIKHandle });
  },

  setShowIKHandles(showIKHandles: boolean): void {
    use3DStore.setState({ showIKHandles });
  },

  openHandScanner(handScannerSide: HandSide | 'both'): void {
    use3DStore.setState({ isHandScannerOpen: true, handScannerSide });
  },

  closeHandScanner(): void {
    use3DStore.setState({ isHandScannerOpen: false });
  },

  setIsBaking(isBaking: boolean): void {
    use3DStore.setState({ isBaking });
  },

  setPainting3D(isPainting3D: boolean): void {
    use3DStore.setState({ isPainting3D });
  },

  updatePaint3D(patch: Partial<Paint3DSettings>): void {
    use3DStore.setState((prev) => ({ paint3D: { ...prev.paint3D, ...patch } }));
  },

  setModelPaint(id: string, paint: ModelPaint | null): void {
    use3DStore.setState((prev) => {
      const paints = { ...prev.paints };
      if (paint) paints[id] = paint;
      else delete paints[id];
      return { paints };
    });
  },

  setPreparingPaint(preparingPaintId: string | null): void {
    use3DStore.setState({ preparingPaintId });
  },

  setHistoryFlags(canUndo3D: boolean, canRedo3D: boolean): void {
    use3DStore.setState({ canUndo3D, canRedo3D });
  },

  setModelTransform(patch: Partial<Model3DTransformState>): void {
    use3DStore.setState((prev) => ({
      modelTransform: { ...prev.modelTransform, ...patch },
    }));
  },

  updateLighting(patch: Partial<Scene3DLightingSettings>): void {
    use3DStore.setState((prev) => ({
      lighting: { ...prev.lighting, ...patch },
    }));
  },

  updateKeyLight(patch: Partial<Scene3DLightingSettings['keyLight']>): void {
    use3DStore.setState((prev) => ({
      lighting: {
        ...prev.lighting,
        keyLight: { ...prev.lighting.keyLight, ...patch },
      },
    }));
  },

  updateRimLight(patch: Partial<Scene3DLightingSettings['rimLight']>): void {
    use3DStore.setState((prev) => ({
      lighting: {
        ...prev.lighting,
        rimLight: { ...prev.lighting.rimLight, ...patch },
      },
    }));
  },

  resetLighting(): void {
    use3DStore.setState({ lighting: cloneDefaultLighting() });
  },

  setShadingMode(shadingMode: Shading3DMode): void {
    use3DStore.setState({ shadingMode });
  },

  setMaterialRoughness(materialRoughness: number): void {
    use3DStore.setState({ materialRoughness: Math.max(0.08, Math.min(1.0, materialRoughness)) });
  },

  setToonOutline(toonOutline: boolean): void {
    use3DStore.setState({ toonOutline });
  },

  setOpacity(opacity: number): void {
    use3DStore.setState({ opacity: Math.max(0.1, Math.min(1.0, opacity)) });
  },

  setShowGrid(showGrid: boolean): void {
    use3DStore.setState({ showGrid });
  },

  setCamera(camera: Camera3DView): void {
    use3DStore.setState({ camera });
  },

  setSyncCameraPerspective(syncCameraPerspective: boolean): void {
    use3DStore.setState({ syncCameraPerspective });
  },

  setPreviousToolBefore3D(previousToolBefore3D: string | null): void {
    use3DStore.setState({ previousToolBefore3D });
  },

  resetSceneMeta(): void {
    use3DStore.setState({
      objects: [],
      activeObjectId: null,
      loadedModelName: null,
      modelKind: 'none',
      activePrimitiveType: null,
      isMannequinActive: false,
      mannequin: null,
      mannequinHands: [],
      mannequinHasFace: false,
      hasLimbHandles: false,
      activeIKHandle: null,
      isHandScannerOpen: false,
      isBaking: false,
      isPainting3D: false,
      paints: {},
      preparingPaintId: null,
      canUndo3D: false,
      canRedo3D: false,
      isReferenceVisible: true,
      modelTransform: {
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        uniformScale: true,
      },
    });
  },
};

export interface Load3DModelOptions {
  displayName?: string;
  /** Starting body sliders, for the built-in mannequin */
  shape?: Partial<BodyShape>;
  /** Screen point the model was dropped on. Without it, the model goes beside the others. */
  dropAt?: { clientX: number; clientY: number };
  /** Makes the new model a copy of this one, pose included */
  copyOf?: Object3DSnapshot;
  /** Saved pose, body, face, or whole model to give the new model */
  preset?: Preset3DData;
  /** Saved paint for the new model */
  paint?: PaintPackage;
  /** Pose from a file for the new model */
  pose?: { source: PoseImport; frame: number };
}

export interface Captured3DPreset {
  data: Preset3DData;
  thumbnail: string;
  /** Paint of a whole model */
  paint?: PaintPackage;
  /** The user's own model, which has to be kept with the paint */
  modelFile?: File;
  /** Call after it was saved: closing the stage then asks no more about this paint */
  onSaved?: () => void;
}

/** What the panels do with paint on models. Models are painted on once `prepare` is done. */
export interface Paint3DBridge {
  prepare: (id: string) => Promise<boolean>;
  addLayer: (id: string, kind: PaintLayer['kind']) => void;
  selectLayer: (id: string, layerId: string) => void;
  /** `done` is false while a slider still moves */
  updateLayer: (id: string, layerId: string, patch: Parameters<ModelPainter['updateLayer']>[2], done?: boolean) => void;
  moveLayer: (id: string, layerId: string, to: number) => void;
  duplicateLayer: (id: string, layerId: string) => void;
  clearLayer: (id: string, layerId: string) => void;
  removeLayer: (id: string, layerId: string) => void;
  restyleStrands: (id: string, layerId: string) => void;
  setSize: (id: string, size: PaintSize) => void;
  exportTexture: (id: string) => Promise<void>;
  exportModel: (id: string) => Promise<void>;
}

export interface Scene3DCommandBridge {
  paint?: Paint3DBridge;
  triggerFilePicker?: () => void;
  loadFile?: (file: File, options?: Load3DModelOptions) => void;
  /** One-shot callbacks waiting for the stage to take models, see `whenStageReady` */
  onReady?: Array<() => void>;
  createPrimitive?: (type: Primitive3DType, options?: Load3DModelOptions) => void;
  selectObject?: (id: string) => void;
  updateObject?: (id: string, patch: { name?: string; visible?: boolean }) => void;
  duplicateObject?: (id: string) => void;
  removeObject?: (id: string) => void;
  updateMannequin?: (next: MannequinState) => void;
  capturePreset?: (choice: Preset3DChoice) => Captured3DPreset | null;
  /** False if no model on the stage can take the preset: the selected one, or the one under `dropAt` */
  applyPreset?: (data: Preset3DData, dropAt?: Load3DModelOptions['dropAt']) => boolean;
  /** Poses the selected figure, or another one on the stage. False if there is none to pose. */
  applyPoseImport?: (pose: PoseImport, frame: number) => boolean;
  applyNumericTransform?: (next: Model3DTransformState) => void;
  applyTransformDelta?: (mode: Tool3DMode, dx: number, dy: number, snap?: boolean) => void;
  rotateModelYaw?: (degrees: number) => void;
  snapToGround?: () => void;
  resetModelTransform?: () => void;
  /** Models keep their size in the picture when only the lens or the projection changes */
  setCamera?: (patch: Partial<Camera3DView>) => void;
  /** Moves the camera to the selected model or to all of them, without turning it */
  frameCamera?: (what: 'selected' | 'all') => void;
  resetCamera?: () => void;
  resetPose?: (scope: 'joint' | 'all') => void;
  mirrorPose?: () => void;
  /** Starts posing hands of the selected model with the camera. A scan that is still running is undone. */
  startHandScan?: (sides: HandSide[]) => boolean;
  poseScannedHands?: (hands: Array<[HandSide, TrackedHand]>) => void;
  finishHandScan?: (keep: boolean) => void;
  selectIKTarget?: (targetName: string | null) => void;
  syncPerspectiveRulerNow?: () => void;
  bakeTo2D?: (closeAfter?: boolean) => Promise<void>;
  extractLineAndTone?: (settings?: LTConversionSettings) => Promise<void>;
  commitHistoryNow?: () => void;
  undo?: () => boolean;
  redo?: () => boolean;
  canUndo?: () => boolean;
  canRedo?: () => boolean;
}

/** Tools that work on the models themselves while painting is on */
const PAINT_3D_TOOLS: ReadonlySet<string> = new Set(['brush', 'decoration', 'eraser', 'pipette']);

export const isPaintingOnModels = (tool: string, isPainting = use3DStore.getState().isPainting3D): boolean =>
  isPainting && PAINT_3D_TOOLS.has(tool);

/** Undo and redo belong to the 3D stage while its models are posed or painted. */
export const uses3DHistory = (tool: string): boolean => tool === '3d' || isPaintingOnModels(tool);

export const scene3DBridge: Scene3DCommandBridge = {};
