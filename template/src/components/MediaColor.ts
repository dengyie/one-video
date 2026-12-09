import { colorSpaceMatrix } from "../../../shared/colorspace.mjs";
import type { Cube } from "../../../shared/cube.mjs";
import { MEDIA_COLOR_FRAGMENT, MEDIA_COLOR_VERTEX, mediaColorTransform, needsMediaColor, webglLimitReason } from "../../../shared/media-color.mjs";
import type { Asset, Timeline } from "../engine/types";

// Per-pixel media color (G6 input color space, then the G5 `.cube`), on the CPU reference path or,
// when the project opts in, a WebGL2 shader that falls back to the CPU whenever it cannot run.
export type MediaColor = { key: string; colorSpace?: Asset["colorSpace"]; cube: Cube | null; backend: "cpu" | "webgl" };
type Frame = HTMLImageElement | HTMLVideoElement;

export function mediaColor(a: Asset, backend: Timeline["colorBackend"]): MediaColor | null {
  const cube = a.lut?.cube ?? null;
  if (!needsMediaColor({ colorSpace: a.colorSpace, cube })) return null;
  const engine = backend === "webgl" ? "webgl" : "cpu";
  return { key: `${a.colorSpace ?? "srgb"}|${a.lut?.sha256 ?? "-"}|${engine}`, colorSpace: a.colorSpace, cube, backend: engine };
}

const transforms = new Map<string, NonNullable<ReturnType<typeof mediaColorTransform>>>();
function cpuTransform(color: MediaColor) {
  let transform = transforms.get(color.key);
  if (!transform) {
    transform = mediaColorTransform({ colorSpace: color.colorSpace, cube: color.cube })!;
    transforms.set(color.key, transform);
  }
  return transform;
}

type Gpu = { gl: WebGL2RenderingContext; uniforms: Record<string, WebGLUniformLocation | null>; src: WebGLTexture; out: WebGLTexture; fbo: WebGLFramebuffer; luts: WeakMap<Cube, WebGLTexture>; size: [number, number] };
let gpu: Gpu | null | undefined;
const warned = new Set<string>();

function fallback(reason: string): null {
  if (!warned.has(reason)) {
    warned.add(reason);
    console.warn(`[onevideo] media color: WebGL2 → CPU (${reason})`);
  }
  return null;
}

function initGpu(): Gpu | null {
  const gl = document.createElement("canvas").getContext("webgl2", { antialias: false, depth: false, stencil: false, premultipliedAlpha: false });
  if (!gl) return fallback("no WebGL2 context");
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader compile failed: ${gl.getShaderInfoLog(s)}`);
    return s;
  };
  const program = gl.createProgram()!;
  try {
    gl.attachShader(program, shader(gl.VERTEX_SHADER, MEDIA_COLOR_VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, MEDIA_COLOR_FRAGMENT));
  } catch (error) { return fallback((error as Error).message); }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fallback(`shader link failed: ${gl.getProgramInfoLog(program)}`);
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  const uniforms = Object.fromEntries(["u_src", "u_lut", "u_useMatrix", "u_useLut", "u_matrix", "u_size", "u_min", "u_max"].map((n) => [n, gl.getUniformLocation(program, n)]));
  gl.uniform1i(uniforms.u_src, 0);
  gl.uniform1i(uniforms.u_lut, 1);
  const texture = (target: number) => {
    const t = gl.createTexture()!;
    gl.bindTexture(target, t);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(target, p, gl.NEAREST);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(target, p, gl.CLAMP_TO_EDGE);
    return t;
  };
  const src = texture(gl.TEXTURE_2D), out = texture(gl.TEXTURE_2D);
  const fbo = gl.createFramebuffer()!;
  return { gl, uniforms, src, out, fbo, luts: new WeakMap(), size: [0, 0] };
}

function gpuPixels(frame: HTMLCanvasElement, w: number, h: number, color: MediaColor): ImageData | null {
  if (gpu === undefined) gpu = initGpu();
  if (!gpu) return null;
  const { gl, uniforms: u } = gpu;
  if (gl.isContextLost()) { gpu = null; return fallback("context lost"); }
  const limit = webglLimitReason({ maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), max3dTextureSize: gl.getParameter(gl.MAX_3D_TEXTURE_SIZE), width: w, height: h, lutSize: color.cube?.size });
  if (limit) return fallback(limit);
  try {
    gl.activeTexture(gl.TEXTURE0);
    if (gpu.size[0] !== w || gpu.size[1] !== h) {
      gl.bindTexture(gl.TEXTURE_2D, gpu.out);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gpu.out, 0);
      gpu.size = [w, h];
    }
    // The output texture stays unbound from the sampler units so the draw is no feedback loop.
    gl.bindTexture(gl.TEXTURE_2D, gpu.src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    const matrix = colorSpaceMatrix(color.colorSpace);
    gl.uniform1i(u.u_useMatrix, matrix ? 1 : 0);
    if (matrix) gl.uniformMatrix3fv(u.u_matrix, true, matrix);
    gl.uniform1i(u.u_useLut, color.cube ? 1 : 0);
    if (color.cube) {
      const { size, min, max, values } = color.cube;
      let lut = gpu.luts.get(color.cube);
      gl.activeTexture(gl.TEXTURE1);
      if (!lut) {
        const t = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_3D, t);
        for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, p, gl.NEAREST);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, size, size, size, 0, gl.RGB, gl.FLOAT, Float32Array.from(values));
        gpu.luts.set(color.cube, lut = t);
      }
      gl.bindTexture(gl.TEXTURE_3D, lut);
      gl.uniform1i(u.u_size, size);
      gl.uniform3fv(u.u_min, min);
      gl.uniform3fv(u.u_max, max);
    }
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const data = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) { gpu.size = [0, 0]; return fallback(`GL error 0x${error.toString(16)}`); }
    return new ImageData(new Uint8ClampedArray(data.buffer), w, h);
  } catch (error) { gpu.size = [0, 0]; return fallback((error as Error).message); }
}

// Draw `frame` into `canvas` at its natural size with `color` applied; depth maps and mattes never
// come through here.
export function drawMediaColor(canvas: HTMLCanvasElement, frame: Frame, color: MediaColor) {
  const [w, h] = frame instanceof HTMLImageElement ? [frame.naturalWidth, frame.naturalHeight] : [frame.videoWidth, frame.videoHeight];
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("Could not create 2D media color context");
  g.clearRect(0, 0, w, h);
  g.drawImage(frame, 0, 0, w, h);
  // Both backends start from the same decoded 2D canvas pixels (an <img> of an SVG cannot be
  // uploaded to a texture directly on every GL implementation).
  let pixels = color.backend === "webgl" ? gpuPixels(canvas, w, h, color) : null;
  if (!pixels) {
    pixels = g.getImageData(0, 0, w, h);
    cpuTransform(color)(pixels.data);
  }
  g.putImageData(pixels, 0, 0);
}
