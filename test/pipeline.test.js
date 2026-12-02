import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dimensions, engineList, matrix, roundEven, snapshot } from '../src/config.js';
import { parseDevices, deviceLost, detectCorruption } from '../src/engines/index.js';
import { cleanAlphaRgb } from '../src/pipeline/image.js';
import { resizeMaskBilinear } from '../src/engines/animeseg.js';
import { boxResize } from '../src/pipeline/box.js';
import { realFFT2 } from '../src/pipeline/fft.js';
import { iterationCount, smooth } from '../src/pipeline/l0-core.js';
import { smoothInWorker } from '../src/pipeline/l0.js';
import { applyProtection } from '../src/pipeline/protect.js';

test('every legal model combination is accepted and invalid tuples are rejected', () => {
  for (const [model, scales] of Object.entries(matrix)) for (const scale of [2, 3, 4]) {
    for (const noise of [-1, 0, 1, 2, 3]) {
      const params = { mode: 'upscale', model, scale, noise, syncgap: 3 };
      if (scales[scale]?.includes(noise)) {
        const applied = snapshot(params);
        assert.equal(applied.noise, noise);
        assert.equal(applied.syncgap, model === 'models-nose' ? 0 : 3);
      } else assert.throws(() => snapshot(params), { status: 400 });
    }
  }
  assert.equal(snapshot({}).mode, 'repair');
  assert.equal(snapshot({mode: 'repair_upscale', scale: 4}).model, 'models-se');
  assert.throws(() => snapshot({ mode: 'repair', l0: -1 }), { status: 400 });
  assert.throws(() => snapshot({ devices: { realesrgan: { gpu: -1 } } }), { status: 400 });
  assert.throws(() => snapshot({ devices: { realesrgan: { tile: 24 } } }), { status: 400 });
});

test('enforces intermediate, L0 and final budgets independently', () => {
  assert.equal(roundEven(2.5), 2);
  assert.equal(roundEven(3.5), 4);
  assert.deepEqual(dimensions(5, 15, snapshot({ down: 50 })).pre, { width: 2, height: 8 });
  assert.throws(() => dimensions(3000, 4000, snapshot({})), /修复中间图/);
  assert.throws(() => dimensions(3000, 3000, snapshot({ down: 45 })), /L0 工作区/);
  assert.throws(() => dimensions(3000, 3000, snapshot({ mode: 'upscale', scale: 4 })), /最终输出/);
});

test('Pillow BOX fractional dimensions and matching rounding', () => {
  const data = Buffer.from([0, 1, 2, 1, 2, 3, 120, 121, 122, 210, 211, 212, 211, 212, 213]);
  assert.deepEqual(boxResize(data, 5, 1, 3, 1), Buffer.from([1, 2, 3, 120, 121, 122, 211, 212, 213]));
});

test('float64 half-spectrum agrees with direct DFT for mixed and prime dimensions', () => {
  for (const [w, h] of [[1, 1], [2, 1], [6, 5], [13, 7], [8, 9]]) {
    const fft = realFFT2(w, h), spec = fft.workspace();
    const input = Float64Array.from({ length: w * h }, (_, i) => Math.sin(i * i + 1));
    fft.forward(input, spec);
    for (let ky = 0; ky < h; ky++) for (let kx = 0; kx < fft.half; kx++) {
      let r = 0, v = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const t = -2 * Math.PI * (kx * x / w + ky * y / h);
        r += input[y * w + x] * Math.cos(t); v += input[y * w + x] * Math.sin(t);
      }
      assert.ok(Math.abs(spec.re[ky * fft.half + kx] - r) < 1e-10);
      assert.ok(Math.abs(spec.im[ky * fft.half + kx] - v) < 1e-10);
    }
    const restored = new Float64Array(input.length);
    fft.inverse(spec, restored);
    assert.ok(restored.every((value, index) => Math.abs(value - input[index]) < 1e-10));
  }
});

test('L0 retains constant values, skips when off and exits cooperatively', async () => {
  const input = Buffer.alloc(13 * 17 * 3, 87);
  assert.equal(iterationCount(0.001), 26);
  assert.equal(smooth(input, 13, 17, 0), input);
  assert.deepEqual(Buffer.from(smooth(Buffer.from(input), 13, 17, 0.001)), input);
  const controller = new AbortController();
  await assert.rejects(smoothInWorker(Buffer.alloc(193 * 257 * 3), 193, 257, 0.001, {
    signal: controller.signal, progress: round => { if (round === 1) controller.abort(); },
  }), { name: 'AbortError' });
});

test('parses queue diagnostics without conflating text with GPU indices', () => {
  const log = '[0 Radeon 880M]  queueC=1[8]\r\n[0 Radeon 880M] bug=0\n[1 Some other GPU]  queueC=0[1]';  assert.deepEqual(parseDevices(log), [{ index: 0, name: 'Radeon 880M' }, { index: 1, name: 'Some other GPU' }]);
  assert.ok(deviceLost('vkQueueSubmit failed -4'));
  assert.ok(!deviceLost('vkQueueSubmit failed -42'));
});

test('character protection snapshots, engineList and pixel blending behave as expected', async () => {
  assert.deepEqual(engineList('repair', 'off'), ['realesrgan']);
  assert.deepEqual(engineList('repair', 'character'), ['realesrgan', 'animeseg']);
  assert.deepEqual(engineList('repair_upscale', 'background'), ['realesrgan', 'realcugan', 'animeseg']);
  assert.deepEqual(engineList('upscale', 'character'), ['realcugan']);
  assert.equal(snapshot({ mode: 'upscale', protect: 'character' }).protect, 'off');
  const p = snapshot({ mode: 'repair', protect: 'character', protectStrength: 80, protectFeather: 0 });
  assert.equal(p.protect, 'character');
  assert.equal(p.protectStrength, 80);
  assert.equal(p.protectFeather, 0);
  assert.throws(() => snapshot({ mode: 'repair', protect: 'invalid' }), { status: 400 });
  assert.throws(() => snapshot({ mode: 'repair', protect: 'character', protectStrength: 5 }), { status: 400 });
  assert.throws(() => snapshot({ mode: 'repair', protect: 'character', protectFeather: 40 }), { status: 400 });

  const orig = Buffer.from([100, 100, 100, 100, 100, 100]);
  const rep = Buffer.from([200, 200, 200, 200, 200, 200]);
  const mask = Uint8Array.from([255, 0]);
  const charRes = await applyProtection(orig, rep, mask, 2, 1, { protect: 'character', protectStrength: 90, protectFeather: 0 });
  assert.deepEqual([...charRes.blended], [110, 110, 110, 200, 200, 200]);
  const bgRes = await applyProtection(orig, rep, mask, 2, 1, { protect: 'background', protectStrength: 50, protectFeather: 0 });
  assert.deepEqual([...bgRes.blended], [200, 200, 200, 150, 150, 150]);

  const src = new Float32Array(4 * 4).fill(0);
  src[5] = 1; src[6] = 1; src[9] = 1; src[10] = 1;
  const resized = resizeMaskBilinear(src, 4, 1, 1, 2, 2, 4, 4);
  assert.equal(resized.length, 16);
  assert.ok(resized.every(v => v === 255));
});

test('cleanAlphaRgb neutralizes unpremultiplied edge noise while preserving visible pixels', () => {
  const w = 5, h = 5;
  const rgb = Buffer.alloc(w * h * 3, 0);
  const alpha = Buffer.alloc(w * h, 0);
  // Center 3x3 is opaque warm brown (120, 80, 60)
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) {
    const i = y * w + x;
    alpha[i] = 255;
    rgb[3 * i] = 120; rgb[3 * i + 1] = 80; rgb[3 * i + 2] = 60;
  }
  // Put extreme unpremultiplied rainbow garbage at alpha=1 and alpha=0
  alpha[0] = 0; rgb[0] = 255; rgb[1] = 0; rgb[2] = 255;
  alpha[1] = 1; rgb[3] = 0; rgb[4] = 255; rgb[5] = 255;
  const cleaned = cleanAlphaRgb(rgb, alpha, w, h, 4, 16);
  // All opaque pixels remain byte-for-byte identical
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) {
    const i = y * w + x;
    assert.deepEqual([...cleaned.subarray(3 * i, 3 * i + 3)], [120, 80, 60]);
  }
  // alpha=0 garbage is replaced with bled edge color (120, 80, 60)
  assert.deepEqual([...cleaned.subarray(0, 3)], [120, 80, 60]);
  // alpha=1 rainbow spike (0, 255, 255) is heavily damped towards (120, 80, 60)
  assert.ok(cleaned[3] > 100 && cleaned[4] < 100 && cleaned[5] < 80);

  // Fully opaque image returns input unchanged without copying
  const fullAlpha = Buffer.alloc(w * h, 255);
  assert.equal(cleanAlphaRgb(rgb, fullAlpha, w, h), rgb);
});

test('detectCorruption separates normal upscales from FP16 NaN black/green corruption', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const sharp = (await import('sharp')).default;
  const dir = await mkdtemp(join(tmpdir(), 'waifu-corrupt-'));
  try {
    const src = join(dir, 'src.png'), good = join(dir, 'good.png'), green = join(dir, 'green.png'), black = join(dir, 'black.png');
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 120, g: 90, b: 70 } } }).png().toFile(src);
    await sharp({ create: { width: 128, height: 128, channels: 3, background: { r: 121, g: 89, b: 71 } } }).png().toFile(good);
    await sharp({ create: { width: 128, height: 128, channels: 3, background: { r: 134, g: 172, b: 96 } } }).png().toFile(green);
    await sharp({ create: { width: 128, height: 128, channels: 3, background: { r: 8, g: 5, b: 10 } } }).png().toFile(black);
    assert.equal((await detectCorruption(src, good)).corrupted, false);
    assert.equal((await detectCorruption(src, green)).corrupted, true);
    assert.equal((await detectCorruption(src, black)).corrupted, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
