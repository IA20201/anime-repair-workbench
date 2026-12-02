import sharp from 'sharp';
import { join } from 'node:path';
import { boxResize } from './box.js';
import { smoothInWorker } from './l0.js';
import { applyProtection, writeMaskPreview } from './protect.js';
import { normalize, writeRgb, writeResult, preparePreviews } from './image.js';
import { budgets } from '../config.js';
import { validatePng } from '../engines/index.js';

export async function processImage({ input, work, params, sizes, devices, engines, signal, stage, progress, meta }) {
  const file = name => join(work, name);
  const { source, out, pre, hasAlpha } = sizes;
  const { width, height } = source;
  stage('preparing');
  const { rgb, alpha } = await normalize(input, hasAlpha);
  signal.throwIfAborted();
  let finalRgb = file('input-rgb.png');
  if (params.mode === 'upscale') await writeRgb(rgb, width, height, finalRgb);
  else {
    const small = file('pre.png'), reconstructed = file('esr.png');
    await writeRgb(boxResize(rgb, width, height, pre.width, pre.height), pre.width, pre.height, small);
    signal.throwIfAborted();
    stage('repair_esrgan');
    await engines.realesrgan.run(small, reconstructed, params, devices.realesrgan, pre.width * 4, pre.height * 4, { signal, progress });
    const base = await sharp(reconstructed, { limitInputPixels: budgets.repairPixels, failOn: 'warning' })
      .resize(width, height, { fit: 'fill', kernel: 'lanczos3', fastShrinkOnLoad: false }).removeAlpha().raw().toBuffer();
    signal.throwIfAborted();
    if (params.l0 > 0) stage('repair_l0');
    let repaired = await smoothInWorker(base, width, height, params.l0, { signal, progress });
    signal.throwIfAborted();
    if (params.protect !== 'off') {
      stage('repair_segment');
      const { mask, share } = await engines.animeseg.detect(rgb, width, height, alpha, { signal, device: devices.animeseg });
      meta?.({ characterShare: share });
      signal.throwIfAborted();
      const { blended, effectiveMask } = await applyProtection(rgb, repaired, mask, width, height, params);
      repaired = blended;
      await writeMaskPreview(effectiveMask, width, height, file('mask-preview.png'));
    }
    finalRgb = file('repaired.png');
    await writeRgb(repaired, width, height, finalRgb);
  }
  signal.throwIfAborted();
  if (params.mode !== 'repair') {
    stage('upscale_cugan');
    const upscaled = file('cugan.png');
    await engines.realcugan.run(finalRgb, upscaled, params, devices.realcugan, out.width, out.height, { signal, meta });
    finalRgb = upscaled;
  }
  stage('exporting');
  const result = file('result.png');
  await writeResult(finalRgb, alpha, source, out, result);
  await validatePng(result, out.width, out.height);
  signal.throwIfAborted();
  await preparePreviews(result, file('result-preview.png'), file('result-thumb.png'));
  signal.throwIfAborted();
  return result;
}
