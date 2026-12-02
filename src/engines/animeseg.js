import sharp from 'sharp';
import * as ort from 'onnxruntime-node';
import { join } from 'node:path';
import { paths, RequestError } from '../config.js';
import { releases } from './releases.js';
import { hasEngine, installRelease } from './install.js';

const INPUT_SIZE = 1024;
const IDLE_RELEASE_MS = 5 * 60_000;

export function resizeMaskBilinear(src, srcSize, top, left, cropW, cropH, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH);
  const scaleY = cropH / dstH;
  const scaleX = cropW / dstW;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(cropH - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(cropH - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = (top + y0) * srcSize + left;
    const row1 = (top + y1) * srcSize + left;
    const dstRow = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(cropW - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(cropW - 1, x0 + 1);
      const fx = sx - x0;
      const v00 = src[row0 + x0];
      const v01 = src[row0 + x1];
      const v10 = src[row1 + x0];
      const v11 = src[row1 + x1];
      const v = (v00 * (1 - fx) + v01 * fx) * (1 - fy) + (v10 * (1 - fx) + v11 * fx) * fy;
      out[dstRow + x] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
    }
  }
  return out;
}

export class AnimeSegEngine {
  constructor(enqueueGpu) {
    this.id = 'animeseg';
    this.kind = 'onnx';
    this.enqueueGpu = enqueueGpu;
    this.release = releases.animeseg;
    this.directory = join(paths.runtime, this.id);
    this.modelPath = join(this.directory, this.release.file);
    this.devices = [];
    this.verified = new Set();
    this.state = 'checking';
    this.session = null;
    this.sessionProvider = null;
    this.idleTimer = null;
  }

  info() {
    const { id, kind, state, devices, error, directory, release } = this;
    return {
      id, kind, state, devices, error, directory,
      version: release.version, url: release.url, sha256: release.sha256,
      file: release.file, verified: [...this.verified],
    };
  }

  device(settings = {}) {
    if (this.state !== 'ready') throw new RequestError(409, '自动识别人物模型尚未就绪');
    const { gpu = null } = settings ?? {};
    const match = gpu === null
      ? this.devices.find(d => this.verified.has(d.index))
      : this.devices.find(d => d.index === gpu);
    if (!match) throw new RequestError(400, '人物识别执行后端不可用');
    return match;
  }

  start(install = false) {
    if (this.pending) return this.pending;
    this.error = undefined;
    this.state = 'checking';
    const controller = new AbortController();
    this.controller = controller;
    this.pending = this.initialize(install, controller.signal).catch(error => {
      this.error = error.code === 'ENOENT' ? '缺少下载工具或模型文件' : error.message;
      this.state = 'error';
    }).finally(() => {
      this.pending = null;
      this.controller = null;
    });
    return this.pending;
  }

  async initialize(install, signal) {
    if (!await hasEngine(this.directory, this.release)) {
      if (!install) { this.state = 'missing'; return; }
      await installRelease(this.id, this.release, this.directory, signal, stage => { this.state = stage; });
    }
    this.state = 'probing';
    signal.throwIfAborted();
    await this.enqueueGpu(async () => {
      signal.throwIfAborted();
      const candidates = process.platform === 'win32'
        ? [{ index: 0, name: 'DirectML (GPU)', provider: 'dml' }, { index: 1, name: 'CPU', provider: 'cpu' }]
        : [{ index: 0, name: 'CPU', provider: 'cpu' }];
      const available = [];
      this.verified.clear();
      let lastError;
      const probeTensor = new ort.Tensor('float32', new Float32Array(3 * INPUT_SIZE * INPUT_SIZE), [1, 3, INPUT_SIZE, INPUT_SIZE]);
      for (const candidate of candidates) {
        signal.throwIfAborted();
        if (available.length > 0 && candidate.provider === 'cpu') {
          // DirectML already succeeded; still expose CPU as an optional fallback choice without double probing.
          available.push(candidate);
          continue;
        }
        try {
          const session = await this.createSession(candidate.provider);
          const inName = session.inputNames[0];
          const outName = session.outputNames[0];
          const out = await session.run({ [inName]: probeTensor });
          const dims = out[outName]?.dims;
          if (!dims || dims[2] !== INPUT_SIZE || dims[3] !== INPUT_SIZE) {
            await session.release();
            throw new Error('isnetis.onnx 输出张量尺寸不符合预期');
          }
          await this.setSession(session, candidate.provider);
          available.push(candidate);
          this.verified.add(candidate.index);
        } catch (error) {
          lastError = error;
        }
      }
      if (!available.length) throw lastError || new Error('无法加载 isnetis.onnx 人物识别模型');
      this.devices = available;
      this.error = undefined;
      this.state = 'ready';
    });
  }

  async createSession(provider) {
    const executionProviders = provider === 'dml'
      ? [{ name: 'dml', deviceId: 0 }]
      : ['cpu'];
    return ort.InferenceSession.create(this.modelPath, {
      executionProviders,
      graphOptimizationLevel: 'all',
    });
  }

  async setSession(session, provider) {
    await this.releaseSession();
    this.session = session;
    this.sessionProvider = provider;
    this.scheduleIdleRelease();
  }

  scheduleIdleRelease() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      void this.enqueueGpu(() => this.releaseSession());
    }, IDLE_RELEASE_MS);
    this.idleTimer.unref();
  }

  async releaseSession() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.session) {
      const s = this.session;
      this.session = null;
      this.sessionProvider = null;
      await s.release().catch(() => {});
    }
  }

  async close() {
    this.controller?.abort();
    await this.enqueueGpu(() => this.releaseSession());
  }

  async detect(rgb, width, height, alpha, { signal, device } = {}) {
    signal?.throwIfAborted();
    const h = height > width ? INPUT_SIZE : Math.max(1, Math.round(INPUT_SIZE * height / width));
    const w = height > width ? Math.max(1, Math.round(INPUT_SIZE * width / height)) : INPUT_SIZE;
    const top = Math.floor((INPUT_SIZE - h) / 2);
    const left = Math.floor((INPUT_SIZE - w) / 2);
    const resized = await sharp(rgb, { raw: { width, height, channels: 3 } })
      .resize(w, h, { fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer();
    signal?.throwIfAborted();

    const inputData = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);
    const plane = INPUT_SIZE * INPUT_SIZE;
    for (let y = 0; y < h; y++) {
      const srcRow = y * w * 3;
      const dstRow = (top + y) * INPUT_SIZE + left;
      for (let x = 0; x < w; x++) {
        const s = srcRow + x * 3;
        const d = dstRow + x;
        inputData[d] = resized[s] / 255;
        inputData[plane + d] = resized[s + 1] / 255;
        inputData[2 * plane + d] = resized[s + 2] / 255;
      }
    }

    const provider = device?.provider || this.devices[0]?.provider || 'cpu';
    const rawOut = await this.enqueueGpu(async () => {
      signal?.throwIfAborted();
      if (!this.session || this.sessionProvider !== provider) {
        const session = await this.createSession(provider);
        await this.setSession(session, provider);
      } else {
        this.scheduleIdleRelease();
      }
      const inName = this.session.inputNames[0];
      const outName = this.session.outputNames[0];
      const tensor = new ort.Tensor('float32', inputData, [1, 3, INPUT_SIZE, INPUT_SIZE]);
      const result = await this.session.run({ [inName]: tensor });
      return Float32Array.from(result[outName].data);
    });
    signal?.throwIfAborted();

    const mask = resizeMaskBilinear(rawOut, INPUT_SIZE, top, left, w, h, width, height);
    let sum = 0;
    if (alpha) {
      for (let i = 0; i < mask.length; i++) {
        const v = Math.round((mask[i] * alpha[i]) / 255);
        mask[i] = v;
        sum += v;
      }
    } else {
      for (let i = 0; i < mask.length; i++) sum += mask[i];
    }
    return { mask, share: sum / (mask.length * 255) };
  }
}
