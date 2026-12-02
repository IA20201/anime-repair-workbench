import { linkSync } from 'node:fs';
import { mkdir, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { budgets, paths, RequestError } from './config.js';
import { deviceLost } from './engines/index.js';

const active = new Set(['queued', 'running', 'cancelling']);
const transitions = {
  queued: ['running', 'cancelled'], running: ['cancelling', 'done', 'error'], cancelling: ['cancelled'],
  done: [], cancelled: [], error: [],
};
export function transition(job, next) {
  if (!transitions[job.state]?.includes(next)) throw new Error(`任务状态不可从 ${job.state} 切换到 ${next}`);
  job.state = next;
  if (!active.has(next)) job.finishedAt = Date.now();
}
function safeName(filename) {
  let stem = filename.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/^[. ]+|[. ]+$/g, '');
  stem = Array.from(stem).slice(0, 96).join('');
  if (!stem || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem)) stem = `图像-${stem}`;
  return stem;
}
export function publishResult(file, outputDirectory, filename, params) {
  const name = safeName(filename);
  const protectTag = params.protect === 'character' ? '-护人' : params.protect === 'background' ? '-护景' : '';
  const suffix = params.mode === 'repair' ? `修复${protectTag}` : params.mode === 'repair_upscale' ? `修复${protectTag}-${params.scale}x` : `${params.scale}x`;
  for (let index = 1; index <= 10_000; index++) {
    const ext = index === 1 ? '' : ` (${index})`;
    const target = join(outputDirectory, `${name}-${suffix}${ext}.png`);
    try { linkSync(file, target); return target; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw new Error('同名输出过多');
}

export class Queue {
  constructor(processImage, engines, outputDirectory = paths.outputs) {
    this.processImage = processImage;
    this.engines = engines;
    this.outputDirectory = outputDirectory;
    this.jobs = new Map();
    this.paused = false;
    this.closing = false;
  }
  status() { return { paused: this.paused, reason: this.pauseReason ?? null }; }
  setPaused(paused, reason = null) { this.paused = paused; this.pauseReason = reason; this.kick(); }
  get count() { return [...this.jobs.values()].filter(job => active.has(job.state)).length; }
  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new RequestError(404, '任务不存在');
    return job;
  }
  list() { return [...this.jobs.values()].map(job => this.view(job)); }
  view({ id, state, params, sizes, stage, progress, error, startedAt, createdAt, finishedAt, result, characterShare, fallbackModel, fallbackReason }) {
    return { jobId: id, state, params, filename: sizes.filename, source: sizes.source, out: sizes.out,
      stage, progress, error, startedAt, createdAt, finishedAt, resultName: result?.name,
      characterShare: characterShare ?? null, fallbackModel: fallbackModel ?? null, fallbackReason: fallbackReason ?? null,
      previews: { source: true, result: state === 'done', mask: state === 'done' && params.protect !== 'off' },
      bounded: { source: Math.max(sizes.source.width, sizes.source.height) > budgets.previewEdge,
        result: Math.max(sizes.out.width, sizes.out.height) > budgets.previewEdge },
    };
  }
  add(job) {
    if (this.closing) throw new RequestError(503, '服务即将关闭');
    if (this.count >= budgets.queuedJobs) throw new RequestError(429, '队列已满');
    Object.assign(job, { state: 'queued', createdAt: Date.now() });
    this.jobs.set(job.id, job);
    this.kick();
  }
  async cancel(id) {
    const job = this.get(id);
    if (job.state === 'queued') {
      transition(job, 'cancelled');
      await this.clean(job);
      this.trim();
    } else if (job.state === 'running') {
      transition(job, 'cancelling');
      job.controller.abort();
    }
    return this.view(job);
  }
  kick() {
    if (this.closing || this.paused || this.current) return;
    const job = [...this.jobs.values()].find(item => item.state === 'queued');
    if (!job) return;
    transition(job, 'running');
    job.startedAt = Date.now();
    job.controller = new AbortController();
    this.current = this.run(job).finally(() => { this.current = null; this.trim(); this.kick(); });
  }
  async run(job) {
    const signal = job.controller.signal;
    try {
      const file = await this.processImage({ ...job, signal, engines: this.engines,
        stage: stage => { job.stage = stage; job.progress = null; },
        progress: (value, total) => { job.progress = total ? { iteration: value, total } : { percent: value }; },
        meta: info => { Object.assign(job, info); },
      });
      await mkdir(this.outputDirectory, { recursive: true });
      signal.throwIfAborted();
      // The synchronous link and state transition share a commit point with cancellation.
      const path = publishResult(file, this.outputDirectory, job.sizes.filename, job.params);
      job.result = { path, name: path.slice(this.outputDirectory.length + 1) };
      transition(job, 'done');
    } catch (error) {
      if (job.state !== 'cancelling') {
        job.error = error.message;
        transition(job, 'error');
        if (deviceLost(error.message)) this.setPaused(true, 'GPU 已重置。请降低 tile，重新提交受影响的任务后再恢复队列。');
      }
    } finally {
      await this.clean(job);
      if (job.state === 'cancelling') transition(job, 'cancelled');
      job.controller = null;
    }
  }
  async clean(job) {
    try {
      const files = await readdir(job.work);
      const keep = new Set(['source-preview.png', 'source-thumb.png']);
      if (job.state === 'done') { keep.add('result-preview.png'); keep.add('result-thumb.png'); keep.add('mask-preview.png'); }
      await Promise.all(files.filter(name => !keep.has(name)).map(name => rm(join(job.work, name), { force: true, maxRetries: 3 })));
    } catch (error) { console.error('清理任务暂存失败', error.message); }
  }
  trim() {
    const finished = [...this.jobs.values()].filter(job => !active.has(job.state));
    for (const job of finished.slice(0, Math.max(0, finished.length - 60))) {
      this.jobs.delete(job.id);
      rm(job.work, { recursive: true, force: true, maxRetries: 3 }).catch(error => console.error(error.message));
    }
  }
  clearFinished() {
    let cleared = 0;
    for (const [id, job] of this.jobs) {
      if (active.has(job.state)) continue;
      this.jobs.delete(id);
      cleared++;
      rm(job.work, { recursive: true, force: true, maxRetries: 3 }).catch(error => console.error(error.message));
    }
    return cleared;
  }
  async shutdown() {
    this.closing = true;
    await Promise.all([...this.jobs.values()].filter(job => active.has(job.state)).map(job => this.cancel(job.id)));
    await this.current;
  }
}
