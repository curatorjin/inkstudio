/** Shaders of the paint textures. Colors in them are sRGB values, the way layers of the canvas are blended. */

export const COLOR_GLSL = /* glsl */ `
  vec3 paintEncode(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(1.055 * pow(c, vec3(0.41666)) - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
  }
  vec3 paintDecode(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(pow(c * 0.9478672986 + 0.0521327014, vec3(2.4)), c * 0.0773993808, vec3(lessThanEqual(c, vec3(0.04045))));
  }
`;

/** The same formulas as in crates/ink-engine/src/compositor/shaders/blend_modes.rs */
export const BLEND_GLSL = /* glsl */ `
  float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
  vec3 clipColor(vec3 c) {
    float l = clamp(lum(c), 0.0, 1.0);
    float n = min(min(c.r, c.g), c.b);
    if (n < 0.0) c = l + ((c - l) * l) / max(0.0001, l - n);
    float x = max(max(c.r, c.g), c.b);
    if (x > 1.0) c = l + ((c - l) * (1.0 - l)) / max(0.0001, x - l);
    return clamp(c, 0.0, 1.0);
  }
  vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }
  float sat(vec3 c) { return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b); }
  vec3 setSat(vec3 c, float s) {
    float low = min(min(c.r, c.g), c.b);
    float d = max(max(c.r, c.g), c.b) - low;
    return d <= 0.0001 ? vec3(0.0) : (c - low) * s / d;
  }
  float dodge(float b, float s) { return s >= 1.0 ? 1.0 : min(1.0, b / max(0.0001, 1.0 - s)); }
  float burn(float b, float s) { return b >= 1.0 ? 1.0 : s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / max(0.0001, s)); }
  float blendChannel(float b, float s, int mode) {
    switch (mode) {
      case 1: return b * s;
      case 2: return b + s - b * s;
      case 3: return b < 0.5 ? 2.0 * b * s : 1.0 - 2.0 * (1.0 - b) * (1.0 - s);
      case 4: return min(b, s);
      case 5: return max(b, s);
      case 6: return b <= 0.0 ? 0.0 : dodge(b, s);
      case 7: return burn(b, s);
      case 8: return s < 0.5 ? 2.0 * b * s : 1.0 - 2.0 * (1.0 - b) * (1.0 - s);
      case 9: {
        float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(max(0.0, b));
        return s <= 0.5 ? b - (1.0 - 2.0 * s) * b * (1.0 - b) : b + (2.0 * s - 1.0) * (d - b);
      }
      case 10: return abs(b - s);
      case 11: return b + s - 2.0 * b * s;
      case 13: return max(0.0, b + s - 1.0);
      case 14: return min(1.0, b + s);
      case 15: return dodge(b, s);
      case 16: return s <= 0.0001 ? 1.0 : clamp(b / s, 0.0, 1.0);
      case 17: {
        if (s <= 0.5) return s <= 0.0 ? 0.0 : burn(b, 2.0 * s);
        float s2 = 2.0 * (s - 0.5);
        return s2 >= 1.0 ? 1.0 : b <= 0.0 ? 0.0 : dodge(b, s2);
      }
      case 18: return clamp(b + 2.0 * s - 1.0, 0.0, 1.0);
      case 19: return s <= 0.5 ? min(b, 2.0 * s) : max(b, 2.0 * (s - 0.5));
      case 20: return step(1.0, b + s);
      case 21: return max(0.0, b - s);
      default: return s;
    }
  }
  vec3 blendColors(vec3 b, vec3 s, int mode) {
    switch (mode) {
      case 22: return lum(s) < lum(b) ? s : b;
      case 23: return lum(s) > lum(b) ? s : b;
      case 24: return setLum(setSat(s, sat(b)), lum(b));
      case 25: return setLum(setSat(b, sat(s)), lum(b));
      case 26: return setLum(s, lum(b));
      case 27: return setLum(b, lum(s));
      default: return vec3(blendChannel(b.r, s.r, mode), blendChannel(b.g, s.g, mode), blendChannel(b.b, s.b, mode));
    }
  }
  vec3 straight(vec4 c) { return c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0); }
`;

export const QUAD_VERTEX = /* glsl */ `
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** Every texel knows itself: the start of the search for the closest painted surface */
export const SEED_FRAGMENT = /* glsl */ `
  out vec4 result;
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    result = vec4(at.x & 255, at.x >> 8, at.y & 255, at.y >> 8) / 255.0;
  }
`;

export const SEED_READ_GLSL = /* glsl */ `
  uniform highp sampler2D seedMap;
  ivec2 seedAt(ivec2 at) {
    ivec4 s = ivec4(texelFetch(seedMap, at, 0) * 255.0 + 0.5);
    return ivec2(s.x + s.y * 256, s.z + s.w * 256);
  }
`;

/** Jump flooding (Rong and Tan, 2006): fills the gaps between charts with their closest texel */
export const FLOOD_FRAGMENT = /* glsl */ `
  ${SEED_READ_GLSL}
  uniform int jump;
  uniform int size;
  out vec4 result;
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    ivec2 best = ivec2(65535);
    float closest = 1e20;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        ivec2 from = at + ivec2(x, y) * jump;
        if (from.x < 0 || from.y < 0 || from.x >= size || from.y >= size) continue;
        ivec2 seed = seedAt(from);
        if (seed.x == 65535) continue;
        vec2 d = vec2(seed - at);
        float l = dot(d, d);
        if (l < closest) { closest = l; best = seed; }
      }
    }
    result = vec4(best.x & 255, best.x >> 8, best.y & 255, best.y >> 8) / 255.0;
  }
`;

/** Lays the model out flat: every triangle is drawn where it is in the paint textures. */
export const ATLAS_VERTEX = /* glsl */ `
  in vec2 paintUv;
  in vec3 posed;
  in vec3 posedNormal;
  #ifdef MIRROR
    in vec4 twin;
    in vec3 twinNormal;
    out vec4 vTwin;
    out vec3 vTwinNormal;
  #endif
  out vec3 vPosed;
  out vec3 vNormal;
  void main() {
    vPosed = posed;
    vNormal = posedNormal;
    #ifdef MIRROR
      vTwin = twin;
      vTwinNormal = twinNormal;
    #endif
    gl_Position = vec4(paintUv * 2.0 - 1.0, 0.0, 1.0);
  }
`;

/** Takes the stroke from the picture to the surface. */
export const PROJECT_FRAGMENT = /* glsl */ `
  uniform sampler2D strokeMap;
  uniform highp sampler2D depthMap;
  uniform mat4 toFrame;
  uniform vec3 eye;
  uniform vec2 depthRange;
  uniform vec2 fade;
  /** World size of a depth pixel at distance 1, and the size of the model */
  uniform vec2 pixel;
  in vec3 vPosed;
  in vec3 vNormal;
  #ifdef MIRROR
    in vec4 vTwin;
    in vec3 vTwinNormal;
  #endif
  out vec4 result;

  float distanceAt(ivec2 at) {
    float z = texelFetch(depthMap, at, 0).r * 2.0 - 1.0;
    return 2.0 * depthRange.x * depthRange.y / (depthRange.y + depthRange.x - z * (depthRange.y - depthRange.x));
  }

  vec4 strokeOn(vec3 p, vec3 n, float slack) {
    vec4 clip = toFrame * vec4(p, 1.0);
    vec2 at = clip.xy / clip.w * 0.5 + 0.5;
    // Outside of any branch: the picture is filtered by how fast this changes
    vec4 stroke = texture(strokeMap, at);
    if (clip.w <= 0.0 || at.x <= 0.0 || at.y <= 0.0 || at.x >= 1.0 || at.y >= 1.0) return vec4(0.0);
    float facing = abs(dot(normalize(n), normalize(eye - p)));
    float strength = smoothstep(fade.x, fade.y, facing);
    if (strength <= 0.0) return vec4(0.0);
    float world = pixel.x * clip.w;
    float slope = sqrt(max(0.0, 1.0 - facing * facing)) / max(facing, 0.04);
    float limit = clip.w - world * (1.5 + 2.0 * slope) - pixel.y * (0.0004 + slack);
    ivec2 size = textureSize(depthMap, 0);
    ivec2 center = ivec2(at * vec2(size));
    // One visible neighbor is enough, or a bare line would stay along everything that stands in front
    float seen = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        seen = max(seen, step(limit, distanceAt(clamp(center + ivec2(x, y), ivec2(0), size - 1))));
      }
    }
    return stroke * strength * seen;
  }

  void main() {
    result = strokeOn(vPosed, vNormal, 0.0);
    #ifdef MIRROR
      if (vTwin.w > 0.99) {
        vec4 other = strokeOn(vTwin.xyz, vTwinNormal, 0.004);
        if (other.a > result.a) result = other;
      }
    #endif
  }
`;

/** What the model looks like without paint */
export const BASE_VERTEX = /* glsl */ `
  in vec2 paintUv;
  #ifdef USE_BASE_MAP
    #ifdef MAP_UV_EXTRA
      // three declares only the first coordinates by itself
      in vec2 MAP_UV;
    #endif
    uniform mat3 mapTransform;
    out vec2 vMapUv;
  #endif
  #ifdef USE_VERTEX_COLOR
    in vec3 color;
    out vec3 vColor;
  #endif
  void main() {
    #ifdef USE_BASE_MAP
      vMapUv = (mapTransform * vec3(MAP_UV, 1.0)).xy;
    #endif
    #ifdef USE_VERTEX_COLOR
      vColor = color;
    #endif
    gl_Position = vec4(paintUv * 2.0 - 1.0, 0.0, 1.0);
  }
`;

export const BASE_FRAGMENT = /* glsl */ `
  ${COLOR_GLSL}
  uniform vec3 baseColor;
  #ifdef USE_BASE_MAP
    uniform sampler2D baseMap;
    in vec2 vMapUv;
  #endif
  #ifdef USE_VERTEX_COLOR
    in vec3 vColor;
  #endif
  out vec4 result;
  void main() {
    vec3 c = baseColor;
    #ifdef USE_BASE_MAP
      c *= texture(baseMap, vMapUv).rgb;
    #endif
    #ifdef USE_VERTEX_COLOR
      c *= vColor;
    #endif
    // Nothing is painted yet, that is what alpha counts here
    result = vec4(paintEncode(c), 0.0);
  }
`;

/** Puts a stroke onto a layer. `mode` is a blend mode, or one of the ways only brushes have. */
export const COMBINE_MODES = { erase: 100, behind: 101, density: 102 } as const;

export const COMBINE_FRAGMENT = /* glsl */ `
  ${BLEND_GLSL}
  uniform sampler2D layerMap;
  uniform sampler2D strokeMap;
  uniform int mode;
  uniform bool keepAlpha;
  out vec4 result;
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    vec4 l = texelFetch(layerMap, at, 0);
    vec4 s = texelFetch(strokeMap, at, 0);
    if (mode == ${COMBINE_MODES.erase}) result = keepAlpha ? l : l * (1.0 - s.a);
    else if (keepAlpha) {
      vec3 c = mode == 0 || mode > 99 ? straight(s) : blendColors(straight(l), straight(s), mode);
      result = vec4(mix(l.rgb, c * l.a, s.a), l.a);
    }
    else if (mode == ${COMBINE_MODES.behind}) result = l + s * (1.0 - l.a);
    else if (mode == ${COMBINE_MODES.density}) result = s.a >= l.a ? s : l;
    else {
      vec3 c = blendColors(straight(l), straight(s), mode);
      result = vec4(s.rgb * (1.0 - l.a) + l.rgb * (1.0 - s.a) + c * s.a * l.a, s.a + l.a * (1.0 - s.a));
    }
  }
`;

/** Lays up to `layers` layers over what is below them. */
export const composeFragment = (layers: number): string => /* glsl */ `
  ${BLEND_GLSL}
  ${SEED_READ_GLSL}
  uniform sampler2D under;
  /** The first pass reads the model's own color, which has no filled gaps yet */
  uniform bool first;
  ${Array.from({ length: layers }, (_, i) => `
  uniform sampler2D layer${i};
  uniform float opacity${i};
  uniform int mode${i};`).join('')}
  out vec4 result;
  vec4 over(vec4 below, vec4 layer, float opacity, int mode) {
    float a = layer.a * opacity;
    if (a <= 0.0) return below;
    return vec4(mix(below.rgb, blendColors(below.rgb, straight(layer), mode), a), 1.0 - (1.0 - below.a) * (1.0 - a));
  }
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    ivec2 from = seedAt(at);
    if (from.x == 65535) { result = vec4(0.0); return; }
    vec4 c = texelFetch(under, first ? from : at, 0);
    ${Array.from({ length: layers }, (_, i) => `c = over(c, texelFetch(layer${i}, from, 0), opacity${i}, mode${i});`).join('\n    ')}
    result = c;
  }
`;

export const COPY_FRAGMENT = /* glsl */ `
  uniform sampler2D source;
  uniform ivec2 origin;
  out vec4 result;
  void main() { result = texelFetch(source, ivec2(gl_FragCoord.xy) - origin, 0); }
`;

export const FILL_FRAGMENT = /* glsl */ `
  ${SEED_READ_GLSL}
  uniform sampler2D source;
  out vec4 result;
  void main() {
    ivec2 from = seedAt(ivec2(gl_FragCoord.xy));
    result = from.x == 65535 ? vec4(0.0) : texelFetch(source, from, 0);
  }
`;

export const STRETCH_FRAGMENT = /* glsl */ `
  uniform sampler2D source;
  uniform float size;
  out vec4 result;
  void main() { result = texture(source, gl_FragCoord.xy / size); }
`;
