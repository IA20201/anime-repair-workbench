import sharp from 'sharp';
import { budgets, dimensions, RequestError } from '../config.js';

const inputOptions = { failOn: 'warning', limitInputPixels: budgets.inputPixels };
const formats = new Set(['png', 'jpeg', 'webp', 'heif', 'tiff', 'gif']);
export async function inspectInput(file, params, filename) {
  let meta;
  try { meta = await sharp(file, inputOptions).metadata(); }
  catch (error) { throw new RequestError(/pixel limit/i.test(error.message) ? 413 : 415, '原图无法读取或超过像素上限'); }
  if (!formats.has(meta.format) || (meta.format === 'heif' && meta.compression !== 'av1')) throw new RequestError(415, '支持静态 PNG、JPEG、WebP、AVIF、TIFF 和 GIF');
  if ((meta.pages ?? 1) > 1) throw new RequestError(415, '暂不支持动图或多页图片');
  // libvips can report APNG as a single-page PNG. Inspect its control chunk before IDAT.
  if (meta.format === 'png') await rejectApng(file);
  const { width, height } = meta.autoOrient ?? meta;
  return { ...dimensions(width, height, params), hasAlpha: !!meta.hasAlpha, filename };
}
async function rejectApng(file) {
  const { open } = await import('node:fs/promises');
  const handle = await open(file, 'r');
  const header = Buffer.alloc(8);
  try {
    for (let offset = 8; offset < budgets.uploadBytes;) {
      const { bytesRead } = await handle.read(header, 0, 8, offset);
      if (bytesRead < 8) break;
      const chunk = header.toString('ascii', 4);
      if (chunk === 'acTL') throw new RequestError(415, '暂不支持 APNG 动图');
      if (chunk === 'IDAT' || chunk === 'IEND') break;
      offset += header.readUInt32BE(0) + 12;
    }
  } finally { await handle.close(); }
}
export async function normalize(file, hasAlpha) {
  const image = sharp(file, inputOptions).autoOrient().withIccProfile('srgb', { attach: false }).toColourspace('srgb');
  if (hasAlpha) image.ensureAlpha();
  else image.removeAlpha();
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  if (!hasAlpha) return { rgb: data };
  const count = info.width * info.height;
  const rgb = Buffer.allocUnsafe(count * 3), alpha = Buffer.allocUnsafe(count);
  for (let i = 0; i < count; i++) {
    rgb[3 * i] = data[4 * i]; rgb[3 * i + 1] = data[4 * i + 1]; rgb[3 * i + 2] = data[4 * i + 2];
    alpha[i] = data[4 * i + 3];
  }
  return { rgb: cleanAlphaRgb(rgb, alpha, info.width, info.height), alpha };
}

// Neutralize RGB garbage in transparent/near-transparent pixels (e.g. unpremultiplied game sprites)
// via local 8-neighbor color bleeding, preventing color halos and models-pro Vulkan FP16 NaN overflows.
export function cleanAlphaRgb(rgb, alpha, width, height, radius = 16, solidThreshold = 16) {
  const n = width * height;
  let hasLowAlpha = false;
  for (let i = 0; i < n; i++) {
    if (alpha[i] < solidThreshold) { hasLowAlpha = true; break; }
  }
  if (!hasLowAlpha) return rgb;

  const out = Buffer.from(rgb);
  const visited = new Uint8Array(n);
  let frontier = [];
  let sumR = 0, sumG = 0, sumB = 0, boundaryCount = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (alpha[idx] >= solidThreshold) {
        visited[idx] = 1;
        if (
          (x > 0 && alpha[idx - 1] < solidThreshold) ||
          (x + 1 < width && alpha[idx + 1] < solidThreshold) ||
          (y > 0 && alpha[idx - width] < solidThreshold) ||
          (y + 1 < height && alpha[idx + width] < solidThreshold)
        ) {
          frontier.push(idx);
          const p = idx * 3;
          sumR += out[p]; sumG += out[p + 1]; sumB += out[p + 2];
          boundaryCount++;
        }
      }
    }
  }
  if (boundaryCount === 0) return rgb;

  const dx = [-1, 1, 0, 0, -1, 1, -1, 1];
  const dy = [0, 0, -1, 1, -1, -1, 1, 1];

  for (let step = 0; step < radius && frontier.length > 0; step++) {
    const nextSet = [];
    for (let k = 0; k < frontier.length; k++) {
      const idx = frontier[k];
      const x = idx % width, y = (idx - x) / width;
      for (let d = 0; d < 8; d++) {
        const nx = x + dx[d], ny = y + dy[d];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (visited[nIdx] === 0) {
          visited[nIdx] = 2;
          nextSet.push(nIdx);
        }
      }
    }
    for (let k = 0; k < nextSet.length; k++) {
      const idx = nextSet[k];
      const x = idx % width, y = (idx - x) / width;
      let r = 0, g = 0, b = 0, c = 0;
      for (let d = 0; d < 8; d++) {
        const nx = x + dx[d], ny = y + dy[d];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (visited[nIdx] === 1) {
          const p = nIdx * 3;
          r += out[p]; g += out[p + 1]; b += out[p + 2]; c++;
        }
      }
      const p = idx * 3;
      out[p] = Math.round(r / c);
      out[p + 1] = Math.round(g / c);
      out[p + 2] = Math.round(b / c);
    }
    for (let k = 0; k < nextSet.length; k++) visited[nextSet[k]] = 1;
    frontier = nextSet;
  }

  const avgR = Math.round(sumR / boundaryCount);
  const avgG = Math.round(sumG / boundaryCount);
  const avgB = Math.round(sumB / boundaryCount);
  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a >= solidThreshold) continue;
    const p = i * 3;
    const br = visited[i] ? out[p] : avgR;
    const bg = visited[i] ? out[p + 1] : avgG;
    const bb = visited[i] ? out[p + 2] : avgB;
    if (a === 0) {
      out[p] = br; out[p + 1] = bg; out[p + 2] = bb;
    } else {
      const w = a / solidThreshold;
      out[p] = Math.round(rgb[p] * w + br * (1 - w));
      out[p + 1] = Math.round(rgb[p + 1] * w + bg * (1 - w));
      out[p + 2] = Math.round(rgb[p + 2] * w + bb * (1 - w));
    }
  }
  return out;
}
export const rawImage = (data, width, height, channels = 3) => sharp(data, { raw: { width, height, channels } });
export const writeRgb = (data, width, height, file) => rawImage(data, width, height).png({ compressionLevel: 2 }).toFile(file);
export async function writeResult(rgbFile, alpha, source, out, target) {
  const result = sharp(rgbFile, { limitInputPixels: budgets.outputPixels, failOn: 'warning' }).toColourspace('srgb');
  if (alpha) {
    if (source.width !== out.width || source.height !== out.height) {
      alpha = await rawImage(alpha, source.width, source.height, 1).resize(out.width, out.height, { kernel: 'cubic' }).toColourspace('b-w').raw().toBuffer();
    }
    result.joinChannel(alpha, { raw: { ...out, channels: 1 } });
  }
  await result.png().toFile(target);
}
export async function preparePreviews(input, full, thumb, fromUpload = false) {
  const original = sharp(input, { failOn: 'warning', limitInputPixels: fromUpload ? budgets.inputPixels : budgets.outputPixels });
  if (fromUpload) original.autoOrient().withIccProfile('srgb', { attach: false });
  const bounded = edge => ({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true, fastShrinkOnLoad: false });
  await original.resize(bounded(budgets.previewEdge)).png({ compressionLevel: 3 }).toFile(full);
  await sharp(full).resize(bounded(budgets.thumbEdge)).png({ compressionLevel: 3 }).toFile(thumb);
}
