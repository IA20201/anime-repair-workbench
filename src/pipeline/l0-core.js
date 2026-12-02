import { realFFT2 } from './fft.js';

export function iterationCount(lambda) {
  let count = 0;
  if (lambda > 0) for (let beta = 2 * lambda; beta < 1e5; beta *= 2) count++;
  return count;
}

// Xu et al. (2011), with the upstream RGB joint gradient threshold and circular boundaries.
export function smooth(data, w, h, lambda, check = () => {}, progress = () => {}) {
  if (lambda === 0) return data;
  const fft = realFFT2(w, h);
  const pixels = w * h;
  const planes = Array.from({ length: 3 }, (_, c) => Float64Array.from({ length: pixels }, (_, i) => data[3 * i + c] / 255));
  const base = planes.map(plane => {
    check();
    const spectrum = fft.workspace();
    fft.forward(plane, spectrum);
    return spectrum;
  });
  const masks = new Uint8Array(pixels);
  const divergence = new Float64Array(pixels);
  const scratch = fft.workspace();
  const laplacian = new Float64Array(scratch.re.length);
  const wx = Float64Array.from({ length: fft.half }, (_, x) => 4 * Math.sin(Math.PI * x / w) ** 2);
  for (let y = 0; y < h; y++) {
    const wy = 4 * Math.sin(Math.PI * y / h) ** 2;
    for (let x = 0; x < fft.half; x++) laplacian[y * fft.half + x] = wx[x] + wy;
  }
  const rounds = iterationCount(lambda);
  let round = 0;
  const [red, green, blue] = planes;
  for (let beta = 2 * lambda; beta < 1e5; beta *= 2) {
    check();
    const threshold = lambda / beta;
    for (let y = 0; y < h; y++) {
      const offset = y * w, next = y + 1 < h ? offset + w : 0;
      for (let x = 0; x < w; x++) {
        const i = offset + x, right = x + 1 < w ? i + 1 : offset, below = next + x;
        const hr = red[right] - red[i], vr = red[below] - red[i];
        const hg = green[right] - green[i], vg = green[below] - green[i];
        const hb = blue[right] - blue[i], vb = blue[below] - blue[i];
        masks[i] = hr * hr + vr * vr + (hg * hg + vg * vg) + (hb * hb + vb * vb) < threshold ? 0 : 1;
      }
    }
    for (let c = 0; c < 3; c++) {
      check();
      const p = planes[c];
      for (let y = 0; y < h; y++) {
        const offset = y * w, next = y + 1 < h ? offset + w : 0, prev = y ? offset - w : pixels - w;
        for (let x = 0; x < w; x++) {
          const i = offset + x, left = x ? i - 1 : offset + w - 1, right = x + 1 < w ? i + 1 : offset;
          const above = prev + x, below = next + x;
          divergence[i] = ((p[i] - p[left]) * masks[left] - (p[right] - p[i]) * masks[i]) +
            ((p[i] - p[above]) * masks[above] - (p[below] - p[i]) * masks[i]);
        }
      }
      fft.forward(divergence, scratch);
      check();
      const { re, im } = base[c];
      for (let k = 0; k < laplacian.length; k++) {
        const denom = 1 + beta * laplacian[k];
        scratch.re[k] = (re[k] + beta * scratch.re[k]) / denom;
        scratch.im[k] = (im[k] + beta * scratch.im[k]) / denom;
      }
      fft.inverse(scratch, p);
    }
    progress(++round, rounds);
  }
  check();
  for (let c = 0; c < 3; c++) for (let i = 0; i < pixels; i++) {
    data[3 * i + c] = Math.trunc(Math.min(1, Math.max(0, planes[c][i])) * 255 + 0.5);
  }
  return data;
}
