import * as THREE from 'three';
import { COLOR_GLSL } from './paintShaders';

/** Shared by all materials of a model, so a change shows on all of them */
export interface PaintUniforms {
  /** Color with paint, alpha is how much of it is paint */
  paintMap: { value: THREE.Texture | null };
  /** Color without paint at the same resolution */
  paintBase: { value: THREE.Texture | null };
  paintUnlit: { value: number };
}

const patched = new WeakMap<THREE.Material, { uniforms: PaintUniforms; painted: boolean }>();

export const createPaintUniforms = (paintUnlit: PaintUniforms['paintUnlit']): PaintUniforms => ({
  paintMap: { value: null },
  paintBase: { value: null },
  paintUnlit,
});

/** Whether a material was given paint, and not only the switch for the light */
export const hasPaintOn = (material: THREE.Material | THREE.Material[]): boolean =>
  [material].flat().some((m) => patched.get(m)?.painted);

/**
 * Makes a material show the paint. Works with every material of the stage: they all have their color in
 * `diffuseColor` before light falls on it.
 */
export function showPaintOn(material: THREE.Material, uniforms: PaintUniforms): void {
  if ((material as THREE.ShaderMaterial).isShaderMaterial) return;
  // Before the first texture there is no paint, but the light can be off already
  const painted = uniforms.paintMap.value !== null;
  const known = patched.get(material);
  if (known?.uniforms === uniforms && known.painted === painted) return;
  patched.set(material, { uniforms, painted });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    if (painted) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 paintUv;\nvarying vec2 vPaintUv;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPaintUv = paintUv;');
    }
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${painted ? 'varying vec2 vPaintUv;\nuniform sampler2D paintMap;\nuniform sampler2D paintBase;' : ''}
        uniform float paintUnlit;
        ${COLOR_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        ${
          painted
            ? `{
          vec4 paint = texture2D(paintMap, vPaintUv);
          // The model's own texture may be sharper than the paint. Its details stay where nothing is painted.
          vec3 detail = paintEncode(diffuseColor.rgb) - texture2D(paintBase, vPaintUv).rgb;
          diffuseColor.rgb = paintDecode(paint.rgb + detail * (1.0 - paint.a));
        }`
            : ''
        }
        vec3 paintFlat = diffuseColor.rgb;`
      )
      .replace(
        '#include <colorspace_fragment>',
        `#include <colorspace_fragment>
        if (paintUnlit > 0.5) gl_FragColor.rgb = linearToOutputTexel(vec4(paintFlat, 1.0)).rgb;`
      );
  };
  material.customProgramCacheKey = () => (painted ? 'model-paint' : 'model-unlit');
  material.needsUpdate = true;
}
