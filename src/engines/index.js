import sharp from 'sharp';
import { join } from 'node:path';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { paths, RequestError } from '../config.js';
import { releases } from './releases.js';
import { runProcess } from './process.js';
import { hasEngine, installRelease } from './install.js';
import { AnimeSegEngine } from './animeseg.js';

export function parseDevices(log) {
  const devices = new Map();
  for (const line of log.split(/[\r\n]+/)) {
    const match = line.match(/^\[(\d+) (.+?)\]\s+queueC=/);
    if (match) devices.set(Number(match[1]), { index: Number(match[1]), name: match[2] });
  }
  return [...devices.values()];
}
export const deviceLost = log => /device[ _-]+lost|VK_ERROR_DEVICE_LOST|(?:vkQueueSubmit|vkWaitForFences|vkDeviceWaitIdle)[^\r\n]*-4\b/i.test(log);
export async function validatePng(file, width, height) {
  const image = sharp(file, { limitInputPixels: width * height, failOn: 'warning' });
  const metadata = await image.metadata();
  if (metadata.format !== 'png' || metadata.width !== width || metadata.height !== height) throw new Error('引擎输出尺寸或格式错误');
  await image.stats(); // Forces full pixel decode, including the tail of the image.
}
// Detect severe GPU FP16 NaN/Inf color corruption (e.g. models-pro turning black/green on extreme noise).
export async function detectCorruption(inputFile, outputFile) {
  const size = 64;
  const [a, b] = await Promise.all([
    sharp(inputFile, { limitInputPixels: false, failOn: 'warning' }).removeAlpha().resize(size, size, { fit: 'fill' }).raw().toBuffer(),
    sharp(outputFile, { limitInputPixels: false, failOn: 'warning' }).removeAlpha().resize(size, size, { fit: 'fill' }).raw().toBuffer(),
  ]);
  const pixels = size * size;
  let sumAbs = 0, bad = 0;
  const sumA = [0, 0, 0], sumB = [0, 0, 0];
  for (let i = 0; i < a.length; i += 3) {
    sumA[0] += a[i]; sumA[1] += a[i + 1]; sumA[2] += a[i + 2];
    sumB[0] += b[i]; sumB[1] += b[i + 1]; sumB[2] += b[i + 2];
    const d = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
    sumAbs += d;
    if (d > 45) bad++;
  }
  const mae = sumAbs / pixels;
  const badRatio = bad / pixels;
  const maxChannelDelta = Math.max(
    Math.abs(sumA[0] - sumB[0]) / pixels,
    Math.abs(sumA[1] - sumB[1]) / pixels,
    Math.abs(sumA[2] - sumB[2]) / pixels,
  );
  return { corrupted: mae > 22 || maxChannelDelta > 25 || badRatio > 0.15, mae, maxChannelDelta, badRatio };
}

// Smoke tests, Vulkan inferences and DirectML ONNX sessions share the same GPU slot.
let gpuTail = Promise.resolve();
export function enqueueGpu(task) {
  const work = gpuTail.then(task);
  gpuTail = work.catch(() => {});
  return work;
}

class Engine {
  constructor(id) {
    this.id = id;
    this.kind = 'vulkan';
    this.release = releases[id];
    this.directory = join(paths.runtime, id);
    this.exe = join(this.directory, this.release.exe);
    this.devices = [];
    this.state = 'checking';
    this.verified = new Set();
  }
  info() {
    const { id, kind, state, devices, error, directory, release } = this;
    return { id, kind, state, devices, error, directory, version: release.version, url: release.url, sha256: release.sha256, integratedTile: release.integratedTile,
      verified: [...this.verified] };
  }
  args(input, output, params, gpu, tile) {
    return ['-i', input, '-o', output, ...this.release.args(params), '-g', String(gpu), '-t', String(tile), '-j', '1:1:1'];
  }
  device(settings) {
    if (this.state !== 'ready') throw new RequestError(409, `${this.id} 尚未就绪`);
    const { gpu, tile, profile } = settings;
    const match = gpu === null ? this.devices.find(d => this.verified.has(d.index)) : this.devices.find(d => d.index === gpu);
    if (!match) throw new RequestError(400, `${this.id} 所选 GPU 不可用`);
    const integrated = profile === 'integrated' || (profile === 'auto' && /880M|860M|780M|760M|Radeon\(TM\) Graphics/i.test(match.name));
    return { ...match, tile: tile ?? (integrated ? this.release.integratedTile : 0) };
  }
  start(install = false) {
    if (this.pending) return this.pending;
    this.error = undefined;
    this.state = 'checking';
    const controller = new AbortController();
    this.controller = controller;
    this.pending = this.initialize(install, controller.signal).catch(error => {
      this.error = error.code === 'ENOENT' ? '缺少 Windows curl/tar 工具或引擎文件' : error.message;
      this.state = 'error';
    }).finally(() => { this.pending = null; this.controller = null; });
    return this.pending;
  }
  async initialize(install, signal) {
    if (!await hasEngine(this.directory, this.release)) {
      if (!install) { this.state = 'missing'; return; }
      await installRelease(this.id, this.release, this.directory, signal, stage => { this.state = stage; });
    }
    this.state = 'probing';
    await mkdir(paths.temp, { recursive: true });
    const work = await mkdtemp(join(paths.temp, 'probe-'));
    try {
      const input = join(work, 'in.png');
      const output = join(work, 'out.png');
      await sharp({ create: { width: 32, height: 32, channels: 3, background: '#58677c' } }).png().toFile(input);
      const result = await runProcess(this.exe, this.args(input, output, {}, 2147483647, 0), { cwd: this.directory, signal, timeout: 30_000 });
      this.probeLog = result.stderr;
      this.devices = parseDevices(result.stderr);
      if (result.code === 0 || !/invalid gpu device/i.test(result.stderr) || !this.devices.length) throw new Error(`未找到可用 Vulkan GPU：${result.stderr.trim().slice(-240)}`);
      this.verified.clear();
      const candidates = [...this.devices].sort((a, b) => Number(/9070/i.test(b.name)) - Number(/9070/i.test(a.name)));
      for (const device of candidates) {
        const tile = /880M|860M|780M|760M|Radeon\(TM\) Graphics/i.test(device.name) ? this.release.integratedTile : 0;
        try {
          const edge = this.id === 'realesrgan' ? 128 : 64;
          await this.run(input, output, {}, { ...device, tile }, edge, edge, { signal, timeout: 90_000 });
          this.verified.add(device.index);
          this.error = undefined;
          this.state = 'ready';
          return;
        } catch (error) {
          if (deviceLost(error.message)) throw error;
          this.error = error.message;
          signal.throwIfAborted();
        } finally { await rm(output, { force: true }); }
      }
      throw new Error(this.error || 'GPU 小图验活失败');
    } finally { await rm(work, { recursive: true, force: true, maxRetries: 3 }); }
  }
  run(...args) {
    return enqueueGpu(() => this.infer(...args));
  }
  async infer(input, output, params, device, width, height, { signal, progress, timeout, meta } = {}) {
    let lost = '', failure = '';
    const result = await runProcess(this.exe, this.args(input, output, params, device.index, device.tile), {
      cwd: this.directory, signal, timeout, onStderr: line => {
        if (deviceLost(line)) lost = line;
        if (/decode image.*failed|encode image.*failed|_wfopen.*failed|failed.*(_wfopen|load_param|load_model)|parse magic failed/i.test(line)) failure = line;
        const match = this.id === 'realesrgan' && line.match(/^\s*(\d+(?:\.\d+)?)%\s*$/);
        if (match) progress?.(Math.min(99, Number(match[1])));
      },
    });
    if (lost || deviceLost(result.stderr)) throw new Error(`Vulkan device lost：${lost || 'GPU 已重置'}。请降低 tile 后恢复队列。`);
    if (result.code !== 0 || failure) throw new Error(`${this.id} 失败：${failure || result.stderr.trim().slice(-500) || result.code}`);
    signal?.throwIfAborted();
    await validatePng(output, width, height);
    if (this.id === 'realcugan') {
      const check = await detectCorruption(input, output);
      if (check.corrupted) {
        if (!params._fallback && (params.model ?? 'models-pro') === 'models-pro') {
          await this.infer(input, output, { ...params, model: 'models-se', _fallback: true }, device, width, height, { signal, progress, timeout });
          meta?.({ fallbackModel: 'models-se', fallbackReason: 'Pro 模型触发 FP16 溢出，已自动改用 SE 重算' });
          return;
        }
        throw new Error(`放大结果校验异常（色偏 ${check.maxChannelDelta.toFixed(1)}，MAE ${check.mae.toFixed(1)}），请切换模型或降低分块后重试`);
      }
    }
  }
  async close() {
    this.controller?.abort();
  }
}

export const engines = {
  realesrgan: new Engine('realesrgan'),
  realcugan: new Engine('realcugan'),
  animeseg: new AnimeSegEngine(enqueueGpu),
};

export async function closeEngines() {
  await Promise.all(Object.values(engines).map(engine => engine.close?.()));
}
