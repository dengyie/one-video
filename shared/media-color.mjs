// @ts-check
import { colorSpaceMatrix, colorSpaceTransform } from "./colorspace.mjs";
import { cubeTransform } from "./cube.mjs";

/** @typedef {import("./colorspace.mjs").ColorSpace} ColorSpace */
/** @typedef {import("./cube.mjs").Cube} Cube */
/** @typedef {{ colorSpace?: ColorSpace, cube?: Cube | null }} MediaColorSpec */

/** Whether a media node needs per-pixel color work (otherwise it keeps the plain <Img>/<video> path). @param {MediaColorSpec} spec */
export const needsMediaColor = ({ colorSpace, cube }) => Boolean(cube) || Boolean(colorSpaceMatrix(colorSpace));

/**
 * CPU reference: in-place RGBA8 transform in contract order (input space → working space, then the
 * `.cube` LUT), or null when there is nothing to do.
 * @param {MediaColorSpec} spec
 */
export function mediaColorTransform({ colorSpace, cube }) {
  const steps = [colorSpaceTransform(colorSpace), cube ? cubeTransform(cube) : null].filter((f) => f !== null);
  if (!steps.length) return null;
  return (/** @type {Uint8ClampedArray} */ rgba) => { for (const step of steps) step(rgba); };
}

/**
 * Why the WebGL backend cannot run this frame (the caller then uses the CPU path), or null.
 * @param {{ maxTextureSize: number, max3dTextureSize: number, width: number, height: number, lutSize?: number }} limits
 */
export function webglLimitReason({ maxTextureSize, max3dTextureSize, width, height, lutSize }) {
  if (width > maxTextureSize || height > maxTextureSize) return `frame ${width}x${height} exceeds MAX_TEXTURE_SIZE ${maxTextureSize}`;
  if (lutSize && lutSize > max3dTextureSize) return `LUT size ${lutSize} exceeds MAX_3D_TEXTURE_SIZE ${max3dTextureSize}`;
  return null;
}

export const MEDIA_COLOR_VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// The same contract and 8-bit rounding points as the CPU path; the LUT is interpolated by hand with
// texelFetch so no hardware filtering precision is involved.
export const MEDIA_COLOR_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
uniform sampler2D u_src;
uniform sampler3D u_lut;
uniform bool u_useMatrix;
uniform bool u_useLut;
uniform mat3 u_matrix;
uniform int u_size;
uniform vec3 u_min;
uniform vec3 u_max;
out vec4 o;
float dec(float v) { return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4); }
float enc(float v) { return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1.0 / 2.4) - 0.055; }
vec3 bytes(vec3 v) { return floor(255.0 * v + 0.5); }
vec3 at(ivec3 p) { return texelFetch(u_lut, p, 0).rgb; }
void main() {
  vec4 s = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0);
  if (s.a == 0.0) { o = s; return; }
  vec3 c = bytes(s.rgb);
  if (u_useMatrix) {
    vec3 l = clamp(u_matrix * vec3(dec(c.r / 255.0), dec(c.g / 255.0), dec(c.b / 255.0)), 0.0, 1.0);
    c = bytes(vec3(enc(l.r), enc(l.g), enc(l.b)));
  }
  if (u_useLut) {
    vec3 p = clamp((c / 255.0 - u_min) / (u_max - u_min), 0.0, 1.0) * float(u_size - 1);
    ivec3 i = min(ivec3(floor(p)), ivec3(u_size - 2));
    vec3 t = p - vec3(i);
    vec3 near = mix(mix(at(i), at(i + ivec3(1, 0, 0)), t.x), mix(at(i + ivec3(0, 1, 0)), at(i + ivec3(1, 1, 0)), t.x), t.y);
    vec3 far = mix(mix(at(i + ivec3(0, 0, 1)), at(i + ivec3(1, 0, 1)), t.x), mix(at(i + ivec3(0, 1, 1)), at(i + ivec3(1, 1, 1)), t.x), t.y);
    c = bytes(mix(near, far, t.z));
  }
  o = vec4(c / 255.0, s.a);
}`;
