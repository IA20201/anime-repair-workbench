import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const paths = {
  temp: join(root, '.tmp'), runtime: join(root, 'runtime'), outputs: join(root, 'outputs'), public: join(root, 'public'),
};
export const host = '127.0.0.1';
export const port = 7865;
export const origin = `http://${host}:${port}`;
export const budgets = {
  uploadBytes: 64 * 1024 ** 2, inputPixels: 24_000_000, repairPixels: 64_000_000,
  l0Pixels: 6_000_000, outputPixels: 96_000_000, maxEdge: 16_384,
  previewEdge: 1800, thumbEdge: 120, queuedJobs: 100,
};
export const matrix = {
  'models-pro': { 2: [-1, 0, 3], 3: [-1, 0, 3] },
  'models-se': { 2: [-1, 0, 1, 2, 3], 3: [-1, 0, 3], 4: [-1, 0, 3] },
  'models-nose': { 2: [0] },
};
export const engineIds = ['realesrgan', 'realcugan', 'animeseg'];
export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function roundEven(value) {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + (lower % 2) : Math.round(value);
}
export function engineList(mode, protect = 'off') {
  if (mode === 'upscale') return ['realcugan'];
  const list = mode === 'repair' ? ['realesrgan'] : ['realesrgan', 'realcugan'];
  if (protect && protect !== 'off') list.push('animeseg');
  return list;
}
export function snapshot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RequestError(400, '任务参数无效');
  const { mode = 'repair' } = input;
  if (!['repair', 'upscale', 'repair_upscale'].includes(mode)) throw new RequestError(400, '未知处理模式');
  const repairing = mode !== 'upscale';
  const scaling = mode !== 'repair';
  const down = repairing ? (input.down ?? 60) : null;
  const l0 = repairing ? (input.l0 ?? 0.001) : null;
  const scale = scaling ? (input.scale ?? 2) : 1;
  const model = scaling ? (input.model ?? (scale === 4 ? 'models-se' : 'models-pro')) : null;
  const noise = scaling ? (input.noise ?? (model === 'models-nose' ? 0 : -1)) : null;
  let syncgap = scaling ? (input.syncgap ?? (model === 'models-nose' ? 0 : 3)) : null;
  const protect = repairing ? (input.protect ?? 'off') : 'off';
  if (!['off', 'character', 'background'].includes(protect)) throw new RequestError(400, '人物保护模式无效');
  const protectStrength = repairing && protect !== 'off' ? (input.protectStrength ?? 90) : null;
  const protectFeather = repairing && protect !== 'off' ? (input.protectFeather ?? 8) : null;
  if (repairing && (!Number.isInteger(down) || down < 25 || down > 100 || !Number.isFinite(l0) || l0 < 0 || l0 > 0.02 || (l0 > 0 && l0 < 0.000001))) {
    throw new RequestError(400, '预缩范围 25–100%，L0 范围 0 或 0.000001–0.02');
  }
  if (repairing && protect !== 'off' && (!Number.isInteger(protectStrength) || protectStrength < 10 || protectStrength > 100 || !Number.isInteger(protectFeather) || protectFeather < 0 || protectFeather > 32)) {
    throw new RequestError(400, '保护强度范围 10–100%，边缘羽化范围 0–32 px');
  }
  if (scaling && (!Number.isInteger(scale) || !Object.hasOwn(matrix, model) || !matrix[model][scale]?.includes(noise) || ![0, 1, 2, 3].includes(syncgap))) {
    throw new RequestError(400, '倍率、模型、降噪或 SyncGap 组合无效');
  }
  const devices = {};
  for (const engine of engineList(mode, protect)) {
    const settings = input.devices?.[engine] ?? {};
    if (engine === 'animeseg') {
      const { gpu = null } = settings;
      if (gpu !== null && (!Number.isInteger(gpu) || gpu < 0 || gpu > 15)) throw new RequestError(400, '人物识别后端设置无效');
      devices[engine] = { gpu };
      continue;
    }
    const { gpu = null, tile = null, profile = 'auto' } = settings;
    if ((gpu !== null && (!Number.isInteger(gpu) || gpu < 0 || gpu > 255)) ||
        (tile !== null && (!Number.isInteger(tile) || (tile !== 0 && (tile < 32 || tile > 1024)))) ||
        !['auto', 'discrete', 'integrated'].includes(profile)) throw new RequestError(400, 'GPU 设置无效');
    devices[engine] = { gpu, tile, profile };
  }
  if (model === 'models-nose') syncgap = 0;
  return { mode, down, l0, scale, model, noise, syncgap, protect, protectStrength, protectFeather, devices };
}
export function dimensions(width, height, params) {
  const check = (w, h, cap, label) => {
    if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 ||
        w > budgets.maxEdge || h > budgets.maxEdge || w * h > cap) {
      throw new RequestError(413, `${label} ${w}×${h} 超出处理预算`);
    }
  };
  check(width, height, budgets.inputPixels, '原图');
  const out = { width: width * params.scale, height: height * params.scale };
  check(out.width, out.height, budgets.outputPixels, '最终输出');
  let pre;
  if (params.mode !== 'upscale') {
    pre = { width: Math.max(1, roundEven(width * (params.down / 100))), height: Math.max(1, roundEven(height * (params.down / 100))) };
    check(pre.width * 4, pre.height * 4, budgets.repairPixels, '修复中间图');
    if (params.l0) check(width, height, budgets.l0Pixels, 'L0 工作区');
  }
  return { source: { width, height }, out, pre };
}
