import * as THREE from 'three';
import {
  ATLAS_VERTEX,
  BASE_FRAGMENT,
  BASE_VERTEX,
  COMBINE_FRAGMENT,
  composeFragment,
  COPY_FRAGMENT,
  FILL_FRAGMENT,
  FLOOD_FRAGMENT,
  PROJECT_FRAGMENT,
  QUAD_VERTEX,
  SEED_FRAGMENT,
  STRETCH_FRAGMENT,
} from './paintShaders';
import { TILE } from './paintState';

/** A part of a paint texture, in texels from its first row */
export interface TexelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const LAYERS_PER_PASS = 6;

const shader = (
  vertexShader: string,
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
  defines: Record<string, string> = {}
): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms,
    defines,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

export function createPaintTarget(size: number, filtered = false): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(size, size, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    colorSpace: THREE.NoColorSpace,
    depthBuffer: false,
    stencilBuffer: false,
    magFilter: filtered ? THREE.LinearFilter : THREE.NearestFilter,
    minFilter: filtered ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter,
    generateMipmaps: filtered,
    anisotropy: filtered ? 8 : 1,
  });
  return target;
}

/** Everything the paint textures of all models are drawn with. Belongs to the renderer of the stage. */
export class PaintGpu {
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly scene = new THREE.Scene();
  private readonly composers: THREE.ShaderMaterial[] = [];
  private readonly shared = new Map<string, THREE.WebGLRenderTarget>();
  private readonly tileTexture = new THREE.DataTexture(new Uint8Array(TILE * TILE * 4), TILE, TILE);
  private depth: THREE.WebGLRenderTarget | null = null;
  private readonly depthMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
  readonly seedMaterial = shader(ATLAS_VERTEX, SEED_FRAGMENT, {});
  readonly projectMaterials = [{}, { MIRROR: '' }].map((defines) =>
    shader(
      ATLAS_VERTEX,
      PROJECT_FRAGMENT,
      {
        strokeMap: { value: null },
        depthMap: { value: null },
        toFrame: { value: new THREE.Matrix4() },
        eye: { value: new THREE.Vector3() },
        depthRange: { value: new THREE.Vector2() },
        fade: { value: new THREE.Vector2() },
        pixel: { value: new THREE.Vector2() },
      },
      defines as Record<string, string>
    )
  );
  private readonly flood = shader(QUAD_VERTEX, FLOOD_FRAGMENT, {
    seedMap: { value: null },
    jump: { value: 1 },
    size: { value: 1 },
  });
  private readonly combineMaterial = shader(QUAD_VERTEX, COMBINE_FRAGMENT, {
    layerMap: { value: null },
    strokeMap: { value: null },
    mode: { value: 0 },
    keepAlpha: { value: false },
  });
  private readonly copyMaterial = shader(QUAD_VERTEX, COPY_FRAGMENT, {
    source: { value: null },
    origin: { value: new THREE.Vector2() },
  });

  private readonly fillMaterial = shader(QUAD_VERTEX, FILL_FRAGMENT, { source: { value: null }, seedMap: { value: null } });
  private readonly stretchMaterial = shader(QUAD_VERTEX, STRETCH_FRAGMENT, { source: { value: null }, size: { value: 1 } });

  constructor(readonly renderer: THREE.WebGLRenderer) {
    this.quad.frustumCulled = false;
  }

  /** Working textures all models of one size take turns with */
  target(name: string, size: number): THREE.WebGLRenderTarget {
    const key = `${name}-${size}`;
    let target = this.shared.get(key);
    if (!target) this.shared.set(key, (target = createPaintTarget(size)));
    return target;
  }

  /** Draws into a texture and leaves the renderer the way it was. */
  draw(
    target: THREE.WebGLRenderTarget,
    what: THREE.ShaderMaterial | THREE.Object3D,
    { rect, clear, viewport }: { rect?: TexelRect; clear?: readonly [number, number]; viewport?: TexelRect } = {}
  ): void {
    const { renderer } = this;
    if ((what as THREE.ShaderMaterial).isShaderMaterial) {
      this.quad.material = what as THREE.ShaderMaterial;
      this.scene.add(this.quad);
    } else this.scene.add(what as THREE.Object3D);
    const before = {
      target: renderer.getRenderTarget(),
      autoClear: renderer.autoClear,
      shadows: renderer.shadowMap.autoUpdate,
      color: renderer.getClearColor(new THREE.Color()),
      alpha: renderer.getClearAlpha(),
    };
    const area = rect ?? { x: 0, y: 0, width: target.width, height: target.height };
    target.scissorTest = Boolean(rect);
    target.scissor.set(area.x, area.y, area.width, area.height);
    const shown = viewport ?? { x: 0, y: 0, width: target.width, height: target.height };
    target.viewport.set(shown.x, shown.y, shown.width, shown.height);
    renderer.shadowMap.autoUpdate = false;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    if (clear) {
      renderer.setClearColor(new THREE.Color().setScalar(clear[0]), clear[1]);
      renderer.clear(true, false, false);
    }
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(before.target);
    renderer.autoClear = before.autoClear;
    renderer.shadowMap.autoUpdate = before.shadows;
    renderer.setClearColor(before.color, before.alpha);
    this.scene.clear();
  }

  /** Spreads the seeds in `target` over all of it. `spare` is of the same size. */
  floodSeeds(target: THREE.WebGLRenderTarget, spare: THREE.WebGLRenderTarget): void {
    let [from, to] = [target, spare];
    const { seedMap, jump, size } = this.flood.uniforms;
    size.value = target.width;
    // One more round of single steps repairs the few texels jump flooding gets wrong
    const jumps: number[] = [];
    for (let j = target.width / 2; j >= 1; j /= 2) jumps.push(j);
    jumps.push(1);
    if (jumps.length % 2) jumps.push(1);
    for (const j of jumps) {
      seedMap.value = from.texture;
      jump.value = j;
      this.draw(to, this.flood);
      [from, to] = [to, from];
    }
  }

  combine(
    target: THREE.WebGLRenderTarget,
    layer: THREE.Texture,
    stroke: THREE.Texture,
    mode: number,
    keepAlpha: boolean,
    rect: TexelRect
  ): void {
    const { uniforms } = this.combineMaterial;
    uniforms.layerMap.value = layer;
    uniforms.strokeMap.value = stroke;
    uniforms.mode.value = mode;
    uniforms.keepAlpha.value = keepAlpha;
    this.draw(target, this.combineMaterial, { rect });
  }

  copy(target: THREE.WebGLRenderTarget, source: THREE.Texture, rect: TexelRect): void {
    this.copyMaterial.uniforms.source.value = source;
    this.copyMaterial.uniforms.origin.value.set(0, 0);
    this.draw(target, this.copyMaterial, { rect });
  }

  /** `from` with its gaps filled, stretched over `to`. */
  resize(to: THREE.WebGLRenderTarget, from: THREE.Texture, seeds: THREE.Texture, size: number): void {
    const filled = createPaintTarget(size, true);
    const { uniforms } = this.fillMaterial;
    uniforms.source.value = from;
    uniforms.seedMap.value = seeds;
    this.draw(filled, this.fillMaterial);
    this.stretchMaterial.uniforms.source.value = filled.texture;
    this.stretchMaterial.uniforms.size.value = to.width;
    this.draw(to, this.stretchMaterial);
    filled.dispose();
  }

  putTile(target: THREE.WebGLRenderTarget, x: number, y: number, bytes: Uint8Array): void {
    this.tileTexture.image.data = bytes as Uint8Array<ArrayBuffer>;
    this.tileTexture.needsUpdate = true;
    this.copyMaterial.uniforms.source.value = this.tileTexture;
    this.copyMaterial.uniforms.origin.value.set(x, y);
    this.draw(target, this.copyMaterial, { rect: { x, y, width: TILE, height: TILE } });
  }

  compose(
    target: THREE.WebGLRenderTarget,
    seeds: THREE.Texture,
    base: THREE.Texture,
    layers: ReadonlyArray<{ texture: THREE.Texture; opacity: number; mode: number }>,
    rect?: TexelRect
  ): void {
    const passes = Math.max(1, Math.ceil(layers.length / LAYERS_PER_PASS));
    let under = base;
    for (let p = 0; p < passes; p++) {
      const some = layers.slice(p * LAYERS_PER_PASS, (p + 1) * LAYERS_PER_PASS);
      const material = this.composer(some.length);
      const u = material.uniforms;
      u.seedMap.value = seeds;
      u.under.value = under;
      u.first.value = p === 0;
      some.forEach((layer, i) => {
        u[`layer${i}`].value = layer.texture;
        u[`opacity${i}`].value = layer.opacity;
        u[`mode${i}`].value = layer.mode;
      });
      const to = p === passes - 1 ? target : this.target(`pass${p % 2}`, target.width);
      this.draw(to, material, { rect });
      under = to.texture;
    }
  }

  private composer(layers: number): THREE.ShaderMaterial {
    this.composers[layers] ??= shader(QUAD_VERTEX, composeFragment(layers), {
      seedMap: { value: null },
      under: { value: null },
      first: { value: true },
      ...Object.fromEntries(
        Array.from({ length: layers }, (_, i) => [
          [`layer${i}`, { value: null }],
          [`opacity${i}`, { value: 1 }],
          [`mode${i}`, { value: 0 }],
        ]).flat()
      ),
    });
    return this.composers[layers];
  }

  /** Material that draws what a mesh looks like without light, laid out flat */
  baseMaterial(material: THREE.Material): THREE.ShaderMaterial {
    const { color, map, vertexColors } = material as THREE.MeshStandardMaterial;
    const defines: Record<string, string> = {};
    if (map) {
      map.updateMatrix();
      defines.USE_BASE_MAP = '';
      defines.MAP_UV = map.channel ? `uv${map.channel}` : 'uv';
      if (map.channel) defines.MAP_UV_EXTRA = '';
    }
    if (vertexColors) defines.USE_VERTEX_COLOR = '';
    return shader(
      BASE_VERTEX,
      BASE_FRAGMENT,
      {
        baseColor: { value: color?.isColor ? color : new THREE.Color(1, 1, 1) },
        baseMap: { value: map ?? null },
        mapTransform: { value: map?.matrix ?? new THREE.Matrix3() },
      },
      defines
    );
  }

  /** How far away everything is that can hide the model from the camera. Up to 2048 pixels on a side. */
  drawDepth(
    stage: THREE.Scene,
    roots: ReadonlySet<THREE.Object3D>,
    camera: THREE.PerspectiveCamera,
    frame: { width: number; height: number }
  ): THREE.WebGLRenderTarget {
    // Finer than the picture, or contours would leave steps in the paint behind them
    const scale = Math.min(3, 2048 / Math.max(frame.width, frame.height));
    const width = Math.max(1, Math.round(frame.width * scale));
    const height = Math.max(1, Math.round(frame.height * scale));
    if (!this.depth || this.depth.width !== width || this.depth.height !== height) {
      this.depth?.depthTexture?.dispose();
      this.depth?.dispose();
      this.depth = new THREE.WebGLRenderTarget(width, height, {
        depthTexture: new THREE.DepthTexture(width, height, THREE.FloatType),
        generateMipmaps: false,
      });
      const { depthTexture } = this.depth;
      depthTexture!.minFilter = THREE.NearestFilter;
      depthTexture!.magFilter = THREE.NearestFilter;
    }
    const { renderer } = this;
    const hidden: THREE.Object3D[] = [];
    const hide = (o: THREE.Object3D) => {
      if (!o.visible) return;
      o.visible = false;
      hidden.push(o);
    };
    for (const child of stage.children) {
      if (!roots.has(child)) hide(child);
      else child.traverse((o) => (o.userData.is3DOutline || o.userData.is3DHelper ? hide(o) : undefined));
    }
    const before = {
      target: renderer.getRenderTarget(),
      override: stage.overrideMaterial,
      background: stage.background,
      shadows: renderer.shadowMap.autoUpdate,
      autoClear: renderer.autoClear,
    };
    stage.overrideMaterial = this.depthMaterial;
    stage.background = null;
    renderer.shadowMap.autoUpdate = false;
    renderer.autoClear = true;
    renderer.setRenderTarget(this.depth);
    try {
      renderer.render(stage, camera);
    } finally {
      renderer.setRenderTarget(before.target);
      stage.overrideMaterial = before.override;
      stage.background = before.background;
      renderer.shadowMap.autoUpdate = before.shadows;
      renderer.autoClear = before.autoClear;
      hidden.forEach((o) => (o.visible = true));
    }
    return this.depth;
  }

  read(target: THREE.WebGLRenderTarget, { x, y, width, height }: TexelRect): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(width * height * 4);
    this.renderer.readRenderTargetPixels(target, x, y, width, height, out);
    return out;
  }

  /** Working textures are made anew when they are needed next. */
  forget(): void {
    this.shared.forEach((target) => target.dispose());
    this.shared.clear();
    this.depth?.depthTexture?.dispose();
    this.depth?.dispose();
    this.depth = null;
  }

  dispose(): void {
    this.forget();
    this.quad.geometry.dispose();
    this.tileTexture.dispose();
    for (const material of [
      this.depthMaterial,
      this.seedMaterial,
      this.flood,
      this.combineMaterial,
      this.copyMaterial,
      this.fillMaterial,
      this.stretchMaterial,
      ...this.projectMaterials,
      ...this.composers,
    ]) {
      material?.dispose();
    }
  }
}
