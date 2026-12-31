import * as THREE from 'three';
import type { MannequinBody } from '../mannequinBody';
import { addOutlineNormals } from '../outline3D';
import { evalBrushWidth, smoothPolylineForPreview, type ScratchpadSamplePoint } from '../scratchpadRenderer';
import { drawStrokePicture, strandColor, strokeMode, type StrokeBrush } from './brushPicture';
import { worldPerPixel, type FrameView } from './frameView';
import { PaintGpu } from './paintGpu';
import {
  applyPaintLayout,
  createPaintLayout,
  layoutFits,
  originalGeometry,
  paintableMeshes,
  type ModelPaintLayout,
} from './paintLayout';
import { createPaintUniforms, showPaintOn } from './paintMaterial';
import { createPaintLayer, isPaintEmpty, type ModelPaint, type PaintLayer, type PaintSize } from './paintState';
import { PaintStore } from './paintStore';
import { PaintSurface } from './paintSurface';
import { PosedModel, ProjectedModel, type ModelPart } from './posedModel';
import {
  buildStrandGeometry,
  createStrandMesh,
  eraseStrand,
  mirrorStrand,
  rootScale,
  strandOnStage,
  tiePoint,
  type Strand,
  type Tie,
} from './strands';
import type { StrandStyle } from './strandStyle';

/** What painting needs to know about a model on the stage */
export interface PaintTarget {
  id: string;
  root: THREE.Object3D;
  body: MannequinBody | null;
}

export interface PaintOptions {
  symmetry: boolean;
  /** See `StrokeLook.angleLimit` */
  angleLimit: number;
  /** Texture size of models that have no paint yet */
  size: PaintSize;
  strands: StrandStyle;
}

export interface PainterHooks {
  scene: () => THREE.Scene | null;
  /** Models on the stage that can be seen */
  shownRoots: () => THREE.Object3D[];
  requestRender: () => void;
  /** New meshes need the materials of the current shading mode */
  styleMeshes: () => void;
  /** The layers of a model changed */
  onChange: (id: string) => void;
  /** Name of a new layer */
  layerName: (kind: PaintLayer['kind'], number: number) => string;
}

interface PaintedModel {
  target: PaintTarget;
  meshes: THREE.Mesh[];
  model: PosedModel;
  surface: PaintSurface;
  paint: ModelPaint;
  /** By layer, one for every mesh of the model that has strands of it */
  strandMeshes: Map<string, Map<ModelPart, THREE.Mesh>>;
  /** Sets the strand meshes were made from */
  builtSets: Map<string, string | null>;
}

interface Stroke {
  painted: PaintedModel;
  layer: PaintLayer;
  frame: FrameView;
  brush: StrokeBrush;
  options: PaintOptions;
  points: ScratchpadSamplePoint[];
  kind: 'texture' | 'strand' | 'erase-strands';
  surface: ProjectedModel | null;
  /** Everything is drawn once the stroke before this one is finished */
  ready: Promise<void>;
  canceled: boolean;
  drawing: boolean;
  again: boolean;
  strands: Strand[];
  /** Strands of the layer without what was erased so far, and how far the eraser got */
  left: Strand[];
  erasedTo: number;
  places: Map<Strand, THREE.Vector3[][]>;
}

export interface PaintPackage {
  layout: ModelPaintLayout;
  paint: ModelPaint;
  /** Deflated pixels by tile id */
  tiles: Record<string, Uint8Array>;
  strands: Record<string, Strand[]>;
}

export type StrokeProblem = 'locked' | 'hidden' | 'bones';

const PREVIEW = 'preview';

/** Paint on the models of one 3D stage: their textures, strands, and the stroke that is being drawn. */
export class ModelPainter {
  readonly store = new PaintStore();
  private readonly gpu: PaintGpu;
  private readonly models = new Map<string, PaintedModel>();
  private readonly preparing = new Map<string, Promise<PaintedModel>>();
  private readonly layouts = new Map<string, ModelPaintLayout>();
  private readonly unlit = { value: 0 };
  /** For models without paint and for strands, which only need the light switched off */
  private readonly plain = createPaintUniforms(this.unlit);
  private stroke: Stroke | null = null;
  private finishing: Promise<void> = Promise.resolve();
  private unfinished = 0;
  private everUnlit = false;
  private disposed = false;

  constructor(renderer: THREE.WebGLRenderer, private readonly hooks: PainterHooks) {
    this.gpu = new PaintGpu(renderer);
  }

  paintOf(id: string): ModelPaint | null {
    return this.models.get(id)?.paint ?? null;
  }

  hasPaint(): boolean {
    return [...this.models.values()].some((m) => !isPaintEmpty(m.paint));
  }

  layoutOf(id: string): ModelPaintLayout | null {
    const paint = this.paintOf(id);
    return (paint && this.layouts.get(paint.layoutId)) || null;
  }

  addLayout(layout: ModelPaintLayout): void {
    this.layouts.set(layout.id, layout);
  }

  get isBusy(): boolean {
    return this.stroke !== null || this.unfinished > 0;
  }

  /** Resolves when everything that was drawn is on the model. */
  settled(): Promise<void> {
    return this.finishing;
  }

  /** Lays the model out for painting. Large ones take a few seconds the first time. */
  prepare(target: PaintTarget, size: PaintSize): Promise<PaintedModel> {
    const known = this.models.get(target.id);
    if (known) return Promise.resolve(known);
    let job = this.preparing.get(target.id);
    if (!job) {
      const meshes = paintableMeshes(target.root);
      target.root.updateMatrixWorld(true);
      job = (meshes.length ? createPaintLayout(meshes) : Promise.reject(new Error('This model has no surface to paint on.')))
        .then((layout) => {
          if (this.disposed) throw new Error('The 3D stage was closed.');
          // An undo step or a preset may have brought its own layout meanwhile
          const attached = this.models.get(target.id);
          if (attached) return attached;
          this.layouts.set(layout.id, layout);
          return this.attach(target, meshes, { layoutId: layout.id, size, layers: [], activeLayerId: null });
        })
        .finally(() => this.preparing.delete(target.id));
      this.preparing.set(target.id, job);
    }
    return job;
  }

  /** Gives a model paint from an undo step, another model, or a file. Its layout has to be known. */
  setPaint(target: PaintTarget, paint: ModelPaint | null | undefined): void {
    const known = this.models.get(target.id);
    if (!known) {
      if (!paint) return;
      const layout = this.layouts.get(paint.layoutId);
      const meshes = paintableMeshes(target.root);
      if (!layout || !layoutFits(meshes, layout)) return;
      target.root.updateMatrixWorld(true);
      this.attach(target, meshes, paint);
    } else {
      this.show(known, paint ?? { ...known.paint, layers: [], activeLayerId: null });
    }
    this.hooks.onChange(target.id);
  }

  private attach(target: PaintTarget, meshes: THREE.Mesh[], paint: ModelPaint): PaintedModel {
    applyPaintLayout(meshes, this.layouts.get(paint.layoutId)!);
    const model = new PosedModel(meshes, (mesh) => (mesh === target.body?.mesh ? target.body.restPositions : null));
    model.update();
    const painted: PaintedModel = {
      target,
      meshes,
      model,
      surface: new PaintSurface(this.gpu, model, paint.size, this.store, this.unlit),
      paint: { ...paint, layers: [] },
      strandMeshes: new Map(),
      builtSets: new Map(),
    };
    this.models.set(target.id, painted);
    this.hooks.styleMeshes();
    this.show(painted, paint);
    return painted;
  }

  /** Brings textures and strands to a state. */
  private show(painted: PaintedModel, paint: ModelPaint): void {
    if (paint.size !== painted.surface.size) {
      painted.surface.dispose();
      painted.surface = new PaintSurface(this.gpu, painted.model, paint.size, this.store, this.unlit);
      this.showOnMaterials(painted);
      painted.surface.drawBase();
    }
    painted.paint = paint;
    painted.surface.setLayers(paint.layers);
    this.syncStrands(painted);
    this.hooks.requestRender();
  }

  private change(painted: PaintedModel, patch: Partial<ModelPaint>): void {
    this.show(painted, { ...painted.paint, ...patch });
    this.hooks.onChange(painted.target.id);
  }

  // Materials

  private showOnMaterials(painted: PaintedModel): void {
    for (const mesh of painted.meshes) {
      if (this.showsColor(mesh)) [mesh.material].flat().forEach((m) => showPaintOn(m, painted.surface.uniforms));
    }
  }

  private showsColor(mesh: THREE.Mesh): boolean {
    const { silhouetteMaterial, wireframeMaterial } = mesh.userData;
    return mesh.material !== silhouetteMaterial && mesh.material !== wireframeMaterial;
  }

  /** After the shading mode gave the meshes other materials. `roots` are all models of the stage. */
  restyled(roots: readonly THREE.Object3D[]): void {
    for (const painted of this.models.values()) {
      this.showOnMaterials(painted);
      // Silhouettes and wires show no paint, and their color isn't the model's own
      if (painted.meshes.every((m) => this.showsColor(m))) painted.surface.drawBase();
      this.styleStrands(painted);
    }
    if (!this.everUnlit) return;
    const own = new Set([...this.models.values()].flatMap((m) => m.meshes));
    for (const root of roots) {
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || own.has(mesh) || mesh.userData.is3DOutline || mesh.userData.is3DHelper) return;
        [mesh.material].flat().forEach((m) => showPaintOn(m, this.plain));
      });
    }
  }

  setUnlit(unlit: boolean): void {
    this.unlit.value = unlit ? 1 : 0;
    if (unlit && !this.everUnlit) {
      this.everUnlit = true;
      this.hooks.styleMeshes();
    }
    this.hooks.requestRender();
  }

  // Strands

  private partsOf(painted: PaintedModel, strands: readonly Strand[]): Map<ModelPart, THREE.BufferGeometry> {
    const out = new Map<ModelPart, THREE.BufferGeometry>();
    const scale = rootScale(painted.target.root);
    for (const part of painted.model.parts) {
      const geometry = buildStrandGeometry(painted.model, part, strands, scale);
      if (geometry) out.set(part, geometry);
    }
    return out;
  }

  private setStrandMeshes(painted: PaintedModel, key: string, strands: readonly Strand[]): void {
    let own = painted.strandMeshes.get(key);
    if (!own) painted.strandMeshes.set(key, (own = new Map()));
    const geometries = strands.length ? this.partsOf(painted, strands) : new Map<ModelPart, THREE.BufferGeometry>();
    let added = false;
    for (const part of painted.model.parts) {
      const mesh = own.get(part);
      const geometry = geometries.get(part);
      if (mesh && !geometry) {
        disposeStrandMesh(mesh);
        own.delete(part);
      } else if (mesh && geometry) replaceGeometry(mesh, geometry);
      else if (geometry) {
        own.set(part, createStrandMesh(part.mesh, geometry));
        added = true;
      }
    }
    if (added) this.hooks.styleMeshes();
  }

  private syncStrands(painted: PaintedModel): void {
    const { paint, strandMeshes, builtSets } = painted;
    const wanted = new Set(paint.layers.filter((l) => l.kind === 'strands').map((l) => l.id));
    for (const [id, meshes] of strandMeshes) {
      if (wanted.has(id) || id === PREVIEW) continue;
      meshes.forEach(disposeStrandMesh);
      strandMeshes.delete(id);
      builtSets.delete(id);
    }
    const changed = paint.layers.filter((l) => l.kind === 'strands' && (builtSets.get(l.id) ?? null) !== l.strands);
    if (changed.length) painted.model.update();
    for (const layer of changed) {
      builtSets.set(layer.id, layer.strands);
      this.setStrandMeshes(painted, layer.id, this.store.strandSet(layer.strands));
    }
    this.styleStrands(painted);
  }

  private styleStrands(painted: PaintedModel): void {
    for (const [id, meshes] of painted.strandMeshes) {
      const layer = painted.paint.layers.find((l) => l.id === (id === PREVIEW ? this.stroke?.layer.id : id));
      if (!layer) continue;
      for (const mesh of meshes.values()) {
        mesh.visible = layer.visible;
        for (const material of [mesh.material].flat()) {
          const seeThrough = layer.opacity < 1;
          if (material.transparent !== seeThrough) material.needsUpdate = true;
          material.transparent = seeThrough;
          material.opacity = layer.opacity;
        }
      }
    }
  }

  /** Body and face sliders changed the surface: strands have to be laid on the new one. */
  reshaped(id: string): void {
    const painted = this.models.get(id);
    if (!painted?.paint.layers.some((l) => l.strands)) return;
    painted.model.update();
    for (const layer of painted.paint.layers) {
      if (layer.strands) this.setStrandMeshes(painted, layer.id, this.store.strandSet(layer.strands));
    }
    this.styleStrands(painted);
  }

  // Layers

  addLayer(id: string, kind: PaintLayer['kind'], patch: Partial<PaintLayer> = {}): PaintLayer | null {
    const painted = this.models.get(id);
    if (!painted) return null;
    const { layers, activeLayerId } = painted.paint;
    const number = layers.filter((l) => l.kind === kind).length + 1;
    const layer = { ...createPaintLayer(kind, this.hooks.layerName(kind, number)), ...patch };
    const at = layers.findIndex((l) => l.id === activeLayerId);
    const next = [...layers];
    next.splice(at < 0 ? layers.length : at + 1, 0, layer);
    this.change(painted, { layers: next, activeLayerId: layer.id });
    return layer;
  }

  selectLayer(id: string, layerId: string): void {
    const painted = this.models.get(id);
    if (!painted || painted.paint.activeLayerId === layerId) return;
    painted.paint = { ...painted.paint, activeLayerId: layerId };
    this.hooks.onChange(id);
  }

  updateLayer(id: string, layerId: string, patch: Partial<Omit<PaintLayer, 'id' | 'kind' | 'tiles' | 'strands'>>): void {
    const painted = this.models.get(id);
    if (!painted) return;
    this.change(painted, { layers: painted.paint.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)) });
  }

  /** `to` is the new place counted from the bottom. */
  moveLayer(id: string, layerId: string, to: number): void {
    const painted = this.models.get(id);
    const layer = painted?.paint.layers.find((l) => l.id === layerId);
    if (!painted || !layer) return;
    const layers = painted.paint.layers.filter((l) => l !== layer);
    layers.splice(Math.min(layers.length, Math.max(0, to)), 0, layer);
    this.change(painted, { layers });
  }

  duplicateLayer(id: string, layerId: string): void {
    const layer = this.paintOf(id)?.layers.find((l) => l.id === layerId);
    const painted = this.models.get(id);
    if (!painted || !layer) return;
    this.selectLayer(id, layerId);
    this.addLayer(id, layer.kind, { ...layer, id: crypto.randomUUID(), tiles: { ...layer.tiles } });
  }

  clearLayer(id: string, layerId: string): void {
    const painted = this.models.get(id);
    if (!painted) return;
    this.change(painted, {
      layers: painted.paint.layers.map((l) => (l.id === layerId ? { ...l, tiles: {}, strands: null } : l)),
    });
  }

  removeLayer(id: string, layerId: string): void {
    const painted = this.models.get(id);
    if (!painted) return;
    const { layers, activeLayerId } = painted.paint;
    const at = layers.findIndex((l) => l.id === layerId);
    const rest = layers.filter((l) => l.id !== layerId);
    this.change(painted, {
      layers: rest,
      activeLayerId: activeLayerId === layerId ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : activeLayerId,
    });
  }

  /** Gives all strands of a layer another look. */
  restyleStrands(id: string, layerId: string, style: StrandStyle): void {
    const painted = this.models.get(id);
    if (!painted) return;
    this.change(painted, {
      layers: painted.paint.layers.map((l) =>
        l.id === layerId && l.strands
          ? { ...l, strands: this.store.putStrands(this.store.strandSet(l.strands).map((s) => ({ ...s, style: { ...style } }))) }
          : l
      ),
    });
  }

  /** Paint is carried over to textures of another size. */
  setSize(id: string, size: PaintSize): void {
    const painted = this.models.get(id);
    if (!painted || painted.paint.size === size) return;
    const layers = painted.paint.layers.map((l) =>
      l.kind === 'texture' ? { ...l, tiles: painted.surface.resized(l.id, size) } : l
    );
    this.change(painted, { size, layers });
  }

  // Strokes

  /** The layer a stroke goes to. Creates one of the wanted kind if there is none. */
  private layerFor(painted: PaintedModel, volume: boolean, erase: boolean): PaintLayer | null {
    const { layers, activeLayerId } = painted.paint;
    const kind = volume ? 'strands' : 'texture';
    const active = layers.find((l) => l.id === activeLayerId);
    if (active && (erase || active.kind === kind)) return active;
    const other = [...layers].reverse().find((l) => l.kind === kind);
    if (other) {
      this.selectLayer(painted.target.id, other.id);
      return other;
    }
    return erase ? null : this.addLayer(painted.target.id, kind);
  }

  /** Starts a stroke, or says why it can't. The model has to be prepared. */
  begin(id: string, volume: boolean, brush: StrokeBrush, options: PaintOptions, frame: FrameView): StrokeProblem | null {
    const painted = this.models.get(id);
    if (!painted || this.stroke) return null;
    if (painted.target.body && !painted.target.body.mesh.visible) return 'bones';
    const mode = strokeMode(brush.tool, brush.settings);
    const layer = this.layerFor(painted, volume, mode === 'erase');
    if (!layer) return null;
    if (layer.locked) return 'locked';
    if (!layer.visible) return 'hidden';
    const stroke: Stroke = {
      painted,
      layer,
      frame,
      brush,
      options,
      points: [],
      kind: layer.kind === 'texture' ? 'texture' : mode === 'erase' ? 'erase-strands' : 'strand',
      surface: null,
      ready: this.finishing,
      canceled: false,
      drawing: false,
      again: false,
      strands: [],
      left: [],
      erasedTo: 0,
      places: new Map(),
    };
    this.stroke = stroke;
    stroke.ready = this.finishing.then(async () => {
      if (options.symmetry) await painted.model.loadMirror();
      if (!stroke.canceled && !this.disposed) this.startDrawing(stroke, mode);
    });
    stroke.ready.catch((err) => console.error('[3D paint] Stroke could not start:', err));
    void this.draw(stroke);
    return null;
  }

  private startDrawing(stroke: Stroke, mode: ReturnType<typeof strokeMode>): void {
    const { painted, frame, options } = stroke;
    const scene = this.hooks.scene();
    if (!scene) return;
    scene.updateMatrixWorld();
    painted.model.update();
    if (stroke.kind === 'texture') {
      // The stroke before this one may have changed the layer
      const layer = painted.paint.layers.find((l) => l.id === stroke.layer.id) ?? stroke.layer;
      const depth = this.gpu.drawDepth(scene, new Set(this.hooks.shownRoots()), frame.camera, frame);
      stroke.surface = painted.surface.beginStroke(
        layer,
        { mode, symmetry: options.symmetry, angleLimit: options.angleLimit },
        frame,
        depth
      );
    } else {
      stroke.surface = new ProjectedModel(painted.model, frame);
      const layer = painted.paint.layers.find((l) => l.id === stroke.layer.id);
      stroke.left = [...this.store.strandSet(layer?.strands ?? null)];
    }
  }

  get isDrawing(): boolean {
    return this.stroke !== null;
  }

  /** More points of the stroke, in canvas pixels. */
  extend(points: readonly ScratchpadSamplePoint[]): void {
    const { stroke } = this;
    if (!stroke) return;
    for (const p of points) {
      const at = { ...p, x: p.x - stroke.frame.left, y: p.y - stroke.frame.top };
      const last = stroke.points[stroke.points.length - 1];
      if (last && last.x === at.x && last.y === at.y && last.pressure >= at.pressure) continue;
      stroke.points.push(at);
    }
    void this.draw(stroke);
  }

  /** Draws the stroke as far as it got. Points that come meanwhile wait for the next picture. */
  private async draw(stroke: Stroke, finished = false): Promise<void> {
    if (stroke.drawing && !finished) {
      stroke.again = true;
      return;
    }
    stroke.drawing = true;
    try {
      await stroke.ready;
      do {
        stroke.again = false;
        if (stroke.canceled || this.disposed || !stroke.surface || !stroke.points.length) break;
        if (stroke.kind === 'texture') await this.drawTexture(stroke, finished);
        else if (stroke.kind === 'strand') this.drawStrand(stroke);
        else this.eraseStrands(stroke);
        this.hooks.requestRender();
        // Give the pen and the picture their turn
        if (stroke.again && !finished) await new Promise(requestAnimationFrame);
      } while (stroke.again && !finished && this.stroke === stroke);
    } catch (err) {
      console.error('[3D paint] Stroke could not be drawn:', err);
    } finally {
      stroke.drawing = false;
    }
  }

  private async drawTexture(stroke: Stroke, finished: boolean): Promise<void> {
    const picture = await drawStrokePicture(stroke.brush, stroke.points, stroke.frame, finished);
    if (!picture) return;
    // The finished picture may have overtaken this one
    const late = !finished && this.stroke !== stroke;
    if (picture.area && !stroke.canceled && !late && !this.disposed) {
      stroke.painted.surface.drawStroke(picture.texture, picture.area);
    }
    picture.texture.dispose();
  }

  private drawStrand(stroke: Stroke): void {
    const { painted, brush, options } = stroke;
    const strand = this.makeStrand(stroke);
    stroke.strands = strand ? [strand] : [];
    const twin = strand && options.symmetry ? mirrorStrand(painted.model, strand) : null;
    if (twin) stroke.strands.push({ ...twin, seed: brush.seed ^ 0x5bd1e995 });
    this.setStrandMeshes(painted, PREVIEW, stroke.strands);
    this.styleStrands(painted);
  }

  private makeStrand({ painted, brush, frame, options, points: raw, surface }: Stroke): Strand | null {
    const { settings } = brush;
    const { model } = painted;
    const scale = rootScale(painted.target.root);
    // A hand is less steady than hair
    const steady = Math.max(settings.stabilization ?? 0, 16);
    const smooth = smoothPolylineForPreview(raw, steady, (settings.postCorrection ?? 0) + 2);
    const step = Math.max(1.5, settings.size * 0.18);
    const points = resample(smooth, step);

    const hits = points.map((p) => surface!.pick(p.x, p.y));
    const first = hits.findIndex(Boolean);
    if (first < 0) return null;
    // All of it is tied to the mesh it starts on, or its bones would pull it apart
    const host = model.partOf(hits[first]!.triangle);
    const root: Tie = { triangle: hits[first]!.triangle, shares: hits[first]!.shares };
    let tie = root;
    const depths = evenDepths(hits.map((hit) => hit?.depth ?? null));
    const eye = frame.camera.position;
    const strandPoints = points.map((p, i) => {
      const hit = hits[i];
      if (hit && model.partOf(hit.triangle) === host) tie = { triangle: hit.triangle, shares: hit.shares };
      const world = unproject(frame, p.x, p.y, depths[i], eye);
      const width = evalBrushWidth({ ...settings, size: 100 }, p.pressure, brush.pressureCurve) / 100;
      return tiePoint(model, tie, root, world, width, scale);
    });
    return {
      color: strandColor(brush.color),
      radius: ((settings.size / 2) * worldPerPixel(frame, hits[first]!.depth)) / scale,
      style: { ...options.strands },
      root,
      points: strandPoints,
      range: [0, 1],
      seed: brush.seed,
    };
  }

  private eraseStrands(stroke: Stroke): void {
    const { painted, brush, frame, options, points } = stroke;
    const scale = rootScale(painted.target.root);
    const e = frame.matrix.elements;
    const fresh = points.slice(Math.max(0, stroke.erasedTo - 1));
    stroke.erasedTo = points.length;
    const radius = (p: ScratchpadSamplePoint) => evalBrushWidth(brush.settings, p.pressure, brush.pressureCurve) / 2;
    const margin = painted.model.size * 0.03;
    const erased = (at: THREE.Vector3): boolean => {
      const w = e[3] * at.x + e[7] * at.y + e[11] * at.z + e[15];
      if (w <= 0) return false;
      const x = ((e[0] * at.x + e[4] * at.y + e[8] * at.z + e[12]) / w * 0.5 + 0.5) * frame.width;
      const y = (0.5 - (e[1] * at.x + e[5] * at.y + e[9] * at.z + e[13]) / w * 0.5) * frame.height;
      const hit = fresh.some((p, i) => distanceToSegment(x, y, p, fresh[i + 1] ?? p) <= radius(p));
      if (!hit) return false;
      // What is behind the model stays
      const cover = stroke.surface!.pick(x, y);
      return !cover || cover.depth > w - margin;
    };
    const next: Strand[] = [];
    let changed = false;
    for (const strand of stroke.left) {
      let places = stroke.places.get(strand);
      if (!places) {
        const twin = options.symmetry ? mirrorStrand(painted.model, strand) : null;
        places = [strandOnStage(painted.model, strand, scale), ...(twin ? [strandOnStage(painted.model, twin, scale)] : [])];
        stroke.places.set(strand, places);
      }
      let pieces: Strand[] | null = null;
      for (const place of places) {
        pieces = eraseStrand(strand, place, erased);
        if (pieces) break;
      }
      if (pieces) changed = true;
      next.push(...(pieces ?? [strand]));
    }
    if (!changed) return;
    stroke.left = next;
    this.setStrandMeshes(painted, stroke.layer.id, next);
    this.styleStrands(painted);
    // A piece may still lie under its mirrored eraser
    if (options.symmetry) this.eraseAgain(stroke);
  }

  private eraseAgain(stroke: Stroke): void {
    stroke.erasedTo = Math.max(0, stroke.erasedTo - 1);
    stroke.again = true;
  }

  /** Finishes the stroke. Resolves to whether it changed anything. */
  end(): Promise<boolean> {
    const { stroke } = this;
    if (!stroke) return Promise.resolve(false);
    this.stroke = null;
    this.unfinished++;
    const done = (async () => {
      try {
        while (stroke.drawing) await new Promise((resolve) => setTimeout(resolve, 1));
        await this.draw(stroke, true);
        return !this.disposed && this.keep(stroke);
      } finally {
        this.unfinished--;
      }
    })();
    this.finishing = done.then(
      () => {},
      (err) => console.error('[3D paint] Stroke could not be kept:', err)
    );
    return done;
  }

  private keep(stroke: Stroke): boolean {
    const { painted, kind } = stroke;
    const layer = painted.paint.layers.find((l) => l.id === stroke.layer.id);
    let patch: Partial<PaintLayer> | null = null;
    if (kind === 'texture') {
      const tiles = stroke.surface ? painted.surface.endStroke() : null;
      if (tiles) patch = { tiles };
    } else if (kind === 'strand') {
      this.setStrandMeshes(painted, PREVIEW, []);
      if (stroke.strands.length) {
        patch = { strands: this.store.putStrands([...this.store.strandSet(layer?.strands ?? null), ...stroke.strands]) };
      }
    } else if (stroke.places.size && layer) {
      const before = this.store.strandSet(layer.strands);
      if (stroke.left.length !== before.length || stroke.left.some((s, i) => s !== before[i])) {
        patch = { strands: this.store.putStrands(stroke.left) };
      }
    }
    if (!patch || !layer) return false;
    this.change(painted, { layers: painted.paint.layers.map((l) => (l === layer ? { ...l, ...patch } : l)) });
    return true;
  }

  cancel(): void {
    const { stroke } = this;
    if (!stroke) return;
    this.stroke = null;
    stroke.canceled = true;
    this.finishing = stroke.ready.then(
      () => {
        if (this.disposed) return;
        if (stroke.kind === 'texture' && stroke.surface) stroke.painted.surface.cancelStroke();
        this.setStrandMeshes(stroke.painted, PREVIEW, []);
        if (stroke.kind === 'erase-strands') {
          stroke.painted.builtSets.delete(stroke.layer.id);
          this.syncStrands(stroke.painted);
        }
        this.hooks.requestRender();
      },
      () => {}
    );
  }

  /** The color under a point of the picture (-1..1), without light. Null beside the models. */
  colorAt(camera: THREE.PerspectiveCamera, x: number, y: number): string | null {
    const scene = this.hooks.scene();
    if (!scene) return null;
    const { renderer } = this.gpu;
    const before = this.unlit.value;
    if (!this.everUnlit) this.setUnlit(true);
    this.unlit.value = 1;
    // Three writes linear colors into textures, and 8 bits are too few for dark ones
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType });
    const eye = camera.clone();
    const SIZE = 2048;
    const [w, h] = [Math.round(SIZE * camera.aspect), SIZE];
    eye.setViewOffset(w, h, Math.floor((x * 0.5 + 0.5) * w), Math.floor((0.5 - y * 0.5) * h), 1, 1);
    eye.updateMatrixWorld(true);
    const roots = new Set(this.hooks.shownRoots());
    const hidden = scene.children.filter((o) => o.visible && !roots.has(o) && !(o as THREE.Light).isLight);
    hidden.forEach((o) => (o.visible = false));
    const old = { target: renderer.getRenderTarget(), color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
    const pixel = new Float32Array(4);
    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.render(scene, eye);
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
    } finally {
      renderer.setRenderTarget(old.target);
      renderer.setClearColor(old.color, old.alpha);
      hidden.forEach((o) => (o.visible = true));
      this.unlit.value = before;
      target.dispose();
    }
    if (pixel[3] < 0.05) return null;
    return `#${new THREE.Color(pixel[0], pixel[1], pixel[2]).getHexString(THREE.SRGBColorSpace)}`;
  }

  // Other renderers, saving

  /** Lets another renderer show the paint until the returned function is called. */
  lendTextures(): () => void {
    const back = [...this.models.values()]
      .filter((m) => !isPaintEmpty(m.paint))
      .map((m) => m.surface.lendTextures());
    return () => back.forEach((f) => f());
  }

  /** The finished texture of a model with its first row at the bottom of the picture */
  textureOf(id: string): { size: number; pixels: Uint8Array<ArrayBuffer> } | null {
    const painted = this.models.get(id);
    return painted ? { size: painted.surface.size, pixels: painted.surface.readComposite() } : null;
  }

  /** All paint of a model with everything needed to put it on the same model again */
  pack(id: string): PaintPackage | null {
    const paint = this.paintOf(id);
    const layout = this.layoutOf(id);
    if (!paint || !layout) return null;
    const out: PaintPackage = { layout, paint, tiles: {}, strands: {} };
    for (const layer of paint.layers) {
      for (const tile of Object.values(layer.tiles)) {
        const bytes = this.store.packed(tile);
        if (bytes) out.tiles[tile] = bytes;
      }
      if (layer.strands) out.strands[layer.strands] = [...this.store.strandSet(layer.strands)];
    }
    return out;
  }

  /** Takes in saved paint. Give the result to `setPaint`. */
  unpack({ layout, paint, tiles, strands }: PaintPackage): ModelPaint {
    if (!this.layouts.has(layout.id)) this.layouts.set(layout.id, layout);
    const own = new Map(Object.entries(tiles).map(([id, bytes]) => [id, this.store.putPacked(bytes)]));
    const sets = new Map(Object.entries(strands).map(([id, list]) => [id, this.store.putStrands(list)]));
    return {
      ...paint,
      layers: paint.layers.map((l) => ({
        ...l,
        tiles: Object.fromEntries(Object.entries(l.tiles).flatMap(([at, id]) => (own.has(id) ? [[at, own.get(id)!]] : []))),
        strands: l.strands ? (sets.get(l.strands) ?? null) : null,
      })),
    };
  }

  /** After the graphics card lost everything. */
  restore(): void {
    this.gpu.forget();
    for (const painted of this.models.values()) painted.surface.restore();
  }

  /** The model was removed for good. */
  forget(id: string): void {
    const painted = this.models.get(id);
    if (!painted) return;
    if (this.stroke?.painted === painted) this.cancel();
    painted.strandMeshes.forEach((meshes) => meshes.forEach(disposeStrandMesh));
    painted.surface.dispose();
    this.models.delete(id);
  }

  /** Drops pixels and strands no undo step or model needs. */
  keepOnly(paints: Iterable<ModelPaint | null | undefined>): void {
    if (this.isBusy) return;
    this.store.keepOnly([...paints, ...[...this.models.values()].map((m) => m.paint)]);
  }

  dispose(): void {
    this.disposed = true;
    if (this.stroke) this.stroke.canceled = true;
    this.stroke = null;
    for (const id of [...this.models.keys()]) this.forget(id);
    this.gpu.dispose();
    this.store.dispose();
  }
}

function replaceGeometry(mesh: THREE.Mesh, geometry: THREE.BufferGeometry): void {
  mesh.userData.smoothGeometry?.dispose();
  mesh.userData.smoothGeometry = null;
  originalGeometry(mesh).dispose();
  mesh.userData.origGeometry = geometry;
  mesh.geometry = geometry;
  for (const child of mesh.children) {
    if (!child.userData.is3DOutline) continue;
    addOutlineNormals(geometry);
    (child as THREE.Mesh).geometry = geometry;
  }
}

function disposeStrandMesh(mesh: THREE.Mesh): void {
  mesh.removeFromParent();
  mesh.userData.smoothGeometry?.dispose();
  originalGeometry(mesh).dispose();
  const materials = new Set([mesh.material, mesh.userData.origMaterial].flat() as THREE.Material[]);
  for (const key of ['silhouetteMaterial', 'smoothMaterial', 'toonMaterial', 'wireframeMaterial']) {
    if (mesh.userData[key]) [mesh.userData[key]].flat().forEach((m: THREE.Material) => materials.add(m));
  }
  for (const child of mesh.children) [(child as THREE.Mesh).material].flat().forEach((m) => materials.add(m));
  materials.forEach((m) => m.dispose());
}

/**
 * Seen from its side, a surface that turns away from the camera makes every wobble of the hand a
 * wave. The strand is stretched over it like a string instead: never behind the surface, and never
 * beside the line that was drawn. Off the model it goes on at the distance it had.
 */
export function evenDepths(hits: readonly (number | null)[]): number[] {
  const known = hits.find((d) => d !== null) ?? 1;
  let last = known;
  let depths = hits.map((d) => (last = d ?? last));
  for (let pass = 0; pass < 30; pass++) {
    depths = depths.map((d, i) => {
      if (i === 0 || i === depths.length - 1) return d;
      const even = 0.25 * depths[i - 1] + 0.5 * d + 0.25 * depths[i + 1];
      return hits[i] === null ? even : Math.min(even, hits[i]!);
    });
  }
  return depths;
}

function resample(points: readonly ScratchpadSamplePoint[], step: number): ScratchpadSamplePoint[] {
  if (points.length < 2) return [...points];
  const out = [points[0]];
  let left = step;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    let at = left;
    for (; at <= length; at += step) {
      const t = at / length;
      out.push({ ...b, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, pressure: a.pressure + (b.pressure - a.pressure) * t });
    }
    left = at - length;
  }
  const [last, end] = [out[out.length - 1], points[points.length - 1]];
  if (Math.hypot(end.x - last.x, end.y - last.y) > step * 0.3) out.push(end);
  return out;
}

function distanceToSegment(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const l = dx * dx + dy * dy;
  const t = l ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / l)) : 0;
  return Math.hypot(x - a.x - dx * t, y - a.y - dy * t);
}

/** Point of the picture at a distance from the camera, measured along its line of sight */
function unproject(frame: FrameView, x: number, y: number, depth: number, eye: THREE.Vector3): THREE.Vector3 {
  const { camera } = frame;
  const far = new THREE.Vector3((x / frame.width) * 2 - 1, 1 - (y / frame.height) * 2, 0.5)
    .applyMatrix4(camera.projectionMatrixInverse)
    .applyMatrix4(camera.matrixWorld);
  const direction = far.sub(eye);
  const forward = camera.getWorldDirection(new THREE.Vector3());
  return eye.clone().addScaledVector(direction, depth / direction.dot(forward));
}
