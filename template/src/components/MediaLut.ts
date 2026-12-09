import { cubeTransform, type Cube } from "../../../shared/cube.mjs";

const transforms = new WeakMap<Cube, ReturnType<typeof cubeTransform>>();

export function drawLut(canvas: HTMLCanvasElement, frame: HTMLImageElement | HTMLVideoElement, cube: Cube) {
  const [w, h] = frame instanceof HTMLImageElement
    ? [frame.naturalWidth, frame.naturalHeight] : [frame.videoWidth, frame.videoHeight];
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("Could not create 2D media LUT context");
  g.clearRect(0, 0, w, h);
  g.drawImage(frame, 0, 0, w, h);
  const pixels = g.getImageData(0, 0, w, h);
  let transform = transforms.get(cube);
  if (!transform) {
    transform = cubeTransform(cube);
    transforms.set(cube, transform);
  }
  transform(pixels.data);
  g.putImageData(pixels, 0, 0);
}
