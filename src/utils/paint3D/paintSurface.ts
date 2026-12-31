import * as THREE from 'three';
import { worldPerPixel, type FrameView } from './frameView';
import { createPaintTarget, type PaintGpu, type TexelRect } from './paintGpu';
import { createPaintUniforms, type PaintUniforms } from './paintMaterial';
import { COMBINE_MODES } from './paintShaders';
import { blendCode, TILE, type PaintLayer, type PaintSize } from './paintState';
import type { PaintStore } from './paintStore';
import type { BlendMode } from '../../types/editor';
import { ProjectedModel, type PosedModel } from './posedModel';

export type StrokeMode = BlendMode | keyof typeof COMBINE_MODES;

export interface StrokeLook {
  mode: StrokeMode;
  symmetry: boolean;
  /** Angle between the surface and the line of sight, in degrees, at which paint no longer sticks */
  angleLimit: number;
}

const FADE_ANGLE = 5;

interface ActiveStroke {
  layerId: string;
  keepAlpha: boolean;
  look: StrokeLook;
  frame: FrameView;
  projected: ProjectedModel[];
  /** Triangles drawn so far, so each is measured once */
  touched: Uint8Array;
  tiles: Set<number>;
  rect: TexelRect | null;
}

const modeCode = (mode: StrokeMode): number =>
  mode in COMBINE_MODES ? COMBINE_MODES[mode as keyof typeof COMBINE_MODES] : blendCode(mode as BlendMode);

const joinRects = (a: TexelRect | null, b: TexelRect | null): TexelRect | null => {
  if (!a || !b) return a ?? b;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

/** The paint textures of one model. */
export class PaintSurface {
  readonly uniforms: PaintUniforms;
  private readonly layers = new Map<string, { target: THREE.WebGLRenderTarget; tiles: Record<string, string> }>();
  private shown: readonly PaintLayer[] = [];
  private readonly seeds: THREE.WebGLRenderTarget;
  private readonly base: THREE.WebGLRenderTarget;
  /** The base with the gaps between charts filled */
  private readonly plain: THREE.WebGLRenderTarget;
  private readonly composite: THREE.WebGLRenderTarget;
  private readonly flat = new THREE.BufferGeometry();
  private readonly flatMesh: THREE.Mesh;
  private stroke: ActiveStroke | null = null;

  constructor(
    private readonly gpu: PaintGpu,
    readonly model: PosedModel,
    readonly size: PaintSize,
    private readonly store: PaintStore,
    unlit: PaintUniforms['paintUnlit']
  ) {
    this.uniforms = createPaintUniforms(unlit);
    this.seeds = createPaintTarget(size);
    this.base = createPaintTarget(size);
    this.plain = createPaintTarget(size, true);
    this.composite = createPaintTarget(size, true);
    const vertices = model.position.length / 3;
    this.flat.setAttribute('position', new THREE.BufferAttribute(model.position, 3));
    this.flat.setAttribute('paintUv', new THREE.BufferAttribute(model.uv, 2));
    this.flat.setAttribute('posed', this.flat.attributes.position);
    this.flat.setAttribute('posedNormal', new THREE.BufferAttribute(model.normal, 3));
    this.flat.setAttribute('twin', new THREE.BufferAttribute(new Float32Array(vertices * 4), 4));
    this.flat.setAttribute('twinNormal', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
    this.flat.setIndex(new THREE.BufferAttribute(model.index, 1));
    this.flatMesh = new THREE.Mesh(this.flat);
    this.flatMesh.frustumCulled = false;
    this.uniforms.paintMap.value = this.composite.texture;
    this.uniforms.paintBase.value = this.plain.texture;
    this.drawSeeds();
  }

  private drawSeeds(): void {
    this.flatMesh.material = this.gpu.seedMaterial;
    this.gpu.draw(this.seeds, this.flatMesh, { clear: [1, 1] });
    this.gpu.floodSeeds(this.seeds, this.gpu.target('spare', this.size));
  }

  /** Takes over the colors the model has without paint. They depend on the shading mode. */
  drawBase(): void {
    const group = new THREE.Group();
    const materials: THREE.ShaderMaterial[] = [];
    for (const { mesh, geometry } of this.model.parts) {
      const own = [mesh.material].flat().map((m) => this.gpu.baseMaterial(m));
      materials.push(...own);
      const flat = new THREE.Mesh(geometry, Array.isArray(mesh.material) ? own : own[0]);
      flat.frustumCulled = false;
      group.add(flat);
    }
    this.gpu.draw(this.base, group, { clear: [1, 0] });
    group.clear();
    materials.forEach((m) => m.dispose());
    this.gpu.compose(this.plain, this.seeds.texture, this.base.texture, []);
    this.compose();
  }

  /** Everything again after the graphics card lost its memory. */
  restore(): void {
    const { shown } = this;
    this.layers.forEach((layer) => layer.target.dispose());
    this.layers.clear();
    this.drawSeeds();
    this.setLayers(shown);
    this.drawBase();
  }

  /** Brings the textures to the given state. Only tiles that differ are sent to the graphics card. */
  setLayers(layers: readonly PaintLayer[]): void {
    this.shown = layers;
    const wanted = new Set(layers.filter((l) => l.kind === 'texture').map((l) => l.id));
    for (const [id, { target }] of this.layers) {
      if (wanted.has(id)) continue;
      target.dispose();
      this.layers.delete(id);
    }
    for (const layer of layers) {
      if (layer.kind !== 'texture') continue;
      const known = this.layers.get(layer.id);
      if (!known && Object.keys(layer.tiles).length === 0) continue;
      const own = known ?? this.addLayer(layer.id);
      for (const key of new Set([...Object.keys(own.tiles), ...Object.keys(layer.tiles)])) {
        if (own.tiles[key] === layer.tiles[key]) continue;
        const [x, y] = key.split(',').map((v) => Number(v) * TILE);
        const bytes = layer.tiles[key] ? this.store.tile(layer.tiles[key]) : null;
        this.gpu.putTile(own.target, x, y, bytes ?? new Uint8Array(TILE * TILE * 4));
      }
      own.tiles = { ...layer.tiles };
    }
    this.compose();
  }

  private addLayer(id: string): { target: THREE.WebGLRenderTarget; tiles: Record<string, string> } {
    const layer = { target: createPaintTarget(this.size), tiles: {} };
    this.gpu.draw(layer.target, new THREE.Group(), { clear: [0, 0] });
    this.layers.set(id, layer);
    return layer;
  }

  /** `instead` is the layer that is being painted on, with the stroke. */
  private compose(rect?: TexelRect, instead?: { id: string; texture: THREE.Texture }): void {
    const visible = this.shown.flatMap((l) => {
      const texture = instead?.id === l.id ? instead.texture : this.layers.get(l.id)?.target.texture;
      return l.visible && l.opacity > 0 && texture ? [{ texture, opacity: l.opacity, mode: blendCode(l.blendMode) }] : [];
    });
    this.gpu.compose(this.composite, this.seeds.texture, this.base.texture, visible, rect);
  }

  get isPainting(): boolean {
    return this.stroke !== null;
  }

  /** The model has its pose already. Returns the surface as the camera sees it. */
  beginStroke(layer: PaintLayer, look: StrokeLook, frame: FrameView, depth: THREE.WebGLRenderTarget): ProjectedModel {
    const { model, flat } = this;
    const mirrored = look.symmetry ? model.mirrored() : null;
    for (const name of ['position', 'posedNormal']) flat.attributes[name].needsUpdate = true;
    if (mirrored) {
      (flat.attributes.twin.array as Float32Array).set(mirrored.position);
      (flat.attributes.twinNormal.array as Float32Array).set(mirrored.normal);
      flat.attributes.twin.needsUpdate = true;
      flat.attributes.twinNormal.needsUpdate = true;
    }
    const projected = [new ProjectedModel(model, frame)];
    if (mirrored) projected.push(new ProjectedModel(model, frame, mirrored.position));
    const { camera } = frame;
    const material = this.gpu.projectMaterials[mirrored ? 1 : 0];
    const u = material.uniforms;
    u.depthMap.value = depth.depthTexture;
    u.toFrame.value.copy(frame.matrix);
    u.eye.value.setFromMatrixPosition(camera.matrixWorld);
    u.depthRange.value.set(camera.near, camera.far);
    const limit = Math.max(20, look.angleLimit);
    // Paint thins out over the last degrees. At 90 it sticks to everything that can be seen.
    if (limit >= 90) u.fade.value.set(-1, -0.5);
    else u.fade.value.set(Math.cos(THREE.MathUtils.degToRad(limit)), Math.cos(THREE.MathUtils.degToRad(limit - FADE_ANGLE)));
    u.pixel.value.set((worldPerPixel(frame, 1) * frame.height) / depth.height, model.size);
    this.flatMesh.material = material;
    const own = this.layers.get(layer.id) ?? this.addLayer(layer.id);
    // All of the layer, because the display also reads outside of what the stroke changes
    this.gpu.copy(this.gpu.target('work', this.size), own.target.texture, { x: 0, y: 0, width: this.size, height: this.size });
    this.stroke = {
      layerId: layer.id,
      keepAlpha: layer.alphaLock,
      look,
      frame,
      projected,
      touched: new Uint8Array(model.triangles),
      tiles: new Set(),
      rect: null,
    };
    return projected[0];
  }

  /** Shows the stroke as it is now. `area` is what it covers of the frame: left, top, right, bottom in canvas pixels. */
  drawStroke(picture: THREE.Texture, area: readonly [number, number, number, number]): void {
    const { stroke, model, size, gpu } = this;
    if (!stroke) return;
    const grown = { box: [Infinity, Infinity, -Infinity, -Infinity] };
    for (const surface of stroke.projected) {
      surface.eachIn(area, (t) => {
        if (stroke.touched[t]) return;
        stroke.touched[t] = 1;
        const [a, b, c] = [model.index[t * 3] * 2, model.index[t * 3 + 1] * 2, model.index[t * 3 + 2] * 2];
        const { uv } = model;
        const [x0, x1] = [Math.min(uv[a], uv[b], uv[c]) * size, Math.max(uv[a], uv[b], uv[c]) * size];
        const [y0, y1] = [Math.min(uv[a + 1], uv[b + 1], uv[c + 1]) * size, Math.max(uv[a + 1], uv[b + 1], uv[c + 1]) * size];
        grown.box = [
          Math.min(grown.box[0], x0), Math.min(grown.box[1], y0),
          Math.max(grown.box[2], x1), Math.max(grown.box[3], y1),
        ];
        const last = size / TILE - 1;
        const tile = (v: number) => Math.min(last, Math.max(0, Math.floor(v / TILE)));
        for (let y = tile(y0 - 1); y <= tile(y1 + 1); y++) {
          for (let x = tile(x0 - 1); x <= tile(x1 + 1); x++) stroke.tiles.add(y * 1000 + x);
        }
      });
    }
    if (grown.box[2] >= grown.box[0]) {
      // With the gap around the charts, which is filled from their edges
      const pad = Math.ceil((size / 2048) * 6) + 2;
      const x = Math.max(0, Math.floor(grown.box[0]) - pad);
      const y = Math.max(0, Math.floor(grown.box[1]) - pad);
      stroke.rect = joinRects(stroke.rect, {
        x,
        y,
        width: Math.min(size, Math.ceil(grown.box[2]) + pad) - x,
        height: Math.min(size, Math.ceil(grown.box[3]) + pad) - y,
      });
    }
    const { rect } = stroke;
    if (!rect) return;
    const paint = gpu.target('stroke', size);
    (this.flatMesh.material as THREE.ShaderMaterial).uniforms.strokeMap.value = picture;
    gpu.draw(paint, this.flatMesh, { rect, clear: [0, 0] });
    const work = gpu.target('work', size);
    const layer = this.layers.get(stroke.layerId)!;
    gpu.combine(work, layer.target.texture, paint.texture, modeCode(stroke.look.mode), stroke.keepAlpha, rect);
    this.compose(rect, { id: stroke.layerId, texture: work.texture });
  }

  /** Keeps the stroke. Returns the new tiles of the layer, or null if nothing changed. */
  endStroke(): Record<string, string> | null {
    const { stroke, gpu, size } = this;
    this.stroke = null;
    if (!stroke?.rect) return null;
    const layer = this.layers.get(stroke.layerId)!;
    gpu.copy(layer.target, gpu.target('work', size).texture, stroke.rect);
    const tiles = { ...layer.tiles };
    let changed = false;
    for (const at of stroke.tiles) {
      const [x, y] = [at % 1000, Math.floor(at / 1000)];
      const key = `${x},${y}`;
      const bytes = gpu.read(layer.target, { x: x * TILE, y: y * TILE, width: TILE, height: TILE });
      const words = new Uint32Array(bytes.buffer);
      const before = tiles[key] ? new Uint32Array(sameBytes(this.store.tile(tiles[key]))) : null;
      if (before ? words.every((w, i) => w === before[i]) : words.every((w) => w === 0)) continue;
      changed = true;
      if (words.every((w) => w === 0)) delete tiles[key];
      else tiles[key] = this.store.putTile(bytes);
    }
    layer.tiles = tiles;
    // Also the far corners of the gaps, which the preview left alone
    this.compose();
    return changed ? { ...tiles } : null;
  }

  cancelStroke(): void {
    this.stroke = null;
    this.compose();
  }

  /** Tiles of a layer for textures of another size */
  resized(id: string, size: PaintSize): Record<string, string> {
    const layer = this.layers.get(id);
    const tiles: Record<string, string> = {};
    if (!layer) return tiles;
    const target = createPaintTarget(size);
    this.gpu.resize(target, layer.target.texture, this.seeds.texture, this.size);
    for (let y = 0; y < size / TILE; y++) {
      for (let x = 0; x < size / TILE; x++) {
        const bytes = this.gpu.read(target, { x: x * TILE, y: y * TILE, width: TILE, height: TILE });
        if (new Uint32Array(bytes.buffer).some((w) => w !== 0)) tiles[`${x},${y}`] = this.store.putTile(bytes);
      }
    }
    target.dispose();
    return tiles;
  }

  /** The finished texture, first row at v = 0. */
  readComposite(): Uint8Array<ArrayBuffer> {
    return this.gpu.read(this.composite, { x: 0, y: 0, width: this.size, height: this.size });
  }

  /** Other renderers can't use textures of this one. Until the returned function is called, plain copies are shown. */
  lendTextures(): () => void {
    const { paintMap, paintBase } = this.uniforms;
    const own = [paintMap.value, paintBase.value];
    const copies = [this.composite, this.plain].map((target) => {
      const pixels = this.gpu.read(target, { x: 0, y: 0, width: this.size, height: this.size });
      const copy = new THREE.DataTexture(pixels, this.size, this.size);
      copy.magFilter = THREE.LinearFilter;
      copy.minFilter = THREE.LinearMipmapLinearFilter;
      copy.generateMipmaps = true;
      copy.anisotropy = 8;
      copy.needsUpdate = true;
      return copy;
    });
    [paintMap.value, paintBase.value] = copies;
    return () => {
      [paintMap.value, paintBase.value] = own;
      copies.forEach((copy) => copy.dispose());
    };
  }

  dispose(): void {
    this.layers.forEach((layer) => layer.target.dispose());
    this.layers.clear();
    for (const target of [this.seeds, this.base, this.plain, this.composite]) target.dispose();
    this.flat.dispose();
  }
}

/** The buffer of a tile, whether or not its bytes start at its beginning */
const sameBytes = (bytes: Uint8Array | null): ArrayBuffer =>
  bytes ? (bytes.slice().buffer as ArrayBuffer) : new ArrayBuffer(TILE * TILE * 4);
