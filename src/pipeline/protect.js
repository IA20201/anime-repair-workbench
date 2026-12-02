import sharp from 'sharp';
import { budgets } from '../config.js';

export async function applyProtection(origRgb, repairedRgb, charMask, width, height, { protect, protectStrength = 90, protectFeather = 8 }) {
  const count = width * height;
  const rawMask = Buffer.allocUnsafe(count);
  if (protect === 'background') {
    for (let i = 0; i < count; i++) rawMask[i] = 255 - charMask[i];
  } else {
    rawMask.set(charMask);
  }
  const mask = protectFeather > 0
    ? await sharp(rawMask, { raw: { width, height, channels: 1 } }).blur(Math.max(0.3, protectFeather / 2)).raw().toBuffer()
    : rawMask;
  const strength = protectStrength / 100;
  const blended = Buffer.allocUnsafe(count * 3);
  const effectiveMask = Buffer.allocUnsafe(count);
  for (let i = 0; i < count; i++) {
    const w = (mask[i] / 255) * strength;
    const inv = 1 - w;
    const p = i * 3;
    blended[p] = Math.round(repairedRgb[p] * inv + origRgb[p] * w);
    blended[p + 1] = Math.round(repairedRgb[p + 1] * inv + origRgb[p + 1] * w);
    blended[p + 2] = Math.round(repairedRgb[p + 2] * inv + origRgb[p + 2] * w);
    effectiveMask[i] = Math.round(w * 255);
  }
  return { blended, effectiveMask };
}

export async function writeMaskPreview(effectiveMask, width, height, target) {
  let gray = effectiveMask;
  let pw = width, ph = height;
  if (Math.max(width, height) > budgets.previewEdge) {
    const resized = await sharp(effectiveMask, { raw: { width, height, channels: 1 } })
      .resize(budgets.previewEdge, budgets.previewEdge, { fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    gray = resized.data;
    pw = resized.info.width;
    ph = resized.info.height;
  }
  const rgba = Buffer.allocUnsafe(pw * ph * 4);
  for (let i = 0; i < pw * ph; i++) {
    const p = i * 4;
    rgba[p] = 224;
    rgba[p + 1] = 62;
    rgba[p + 2] = 45;
    rgba[p + 3] = Math.round(gray[i] * 0.5);
  }
  await sharp(rgba, { raw: { width: pw, height: ph, channels: 4 } }).png({ compressionLevel: 1 }).toFile(target);
}
