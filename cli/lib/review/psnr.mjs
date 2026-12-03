export function psnr(a, b) {
  if (!a.length || a.length !== b.length) throw new Error("PSNR needs equal, nonempty RGB buffers");
  let squaredError = 0;
  for (let i = 0; i < a.length; i++) squaredError += (a[i] - b[i]) ** 2;
  return squaredError === 0 ? Infinity : 10 * Math.log10((255 ** 2 * a.length) / squaredError);
}
