import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { origin, paths } from '../src/config.js';
import { runProcess } from '../src/engines/process.js';

const prefix = `phase1-${process.pid}-透明 图像`;
const active = await fetch(origin, { signal: AbortSignal.timeout(1500) }).then(() => true, error => error.cause?.code !== 'ECONNREFUSED');
assert.ok(!active, '验收需要端口 7865 空闲');
const child = spawn(process.execPath, ['server.js'], { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
const closed = once(child, 'close');
let cookie;
async function request(path, { status = 200, method = 'GET', json, body, headers = {}, unauthenticated = false } = {}) {
  const h = { ...(unauthenticated ? {} : { Cookie: cookie }), ...(method === 'GET' ? {} : { Origin: origin }), ...headers };
  if (json !== undefined) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
  const response = await fetch(origin + path, { method, headers: h, body, signal: AbortSignal.timeout(25_000) });
  assert.equal(response.status, status, `${method} ${path}: ${response.status} ${response.status !== status ? await response.text() : ''}`);
  return response;
}
async function until(action, predicate, timeout = 100_000) {
  const end = Date.now() + timeout;
  do {
    const value = await action();
    if (predicate(value)) return value;
    await delay(65);
  } while (Date.now() < end);
  throw new Error('超过验收等待时间');
}
const list = async () => (await (await request('/api/jobs')).json()).jobs;
const job = async id => (await list()).find(x => x.jobId === id);
async function submit(buffer, params, status = 202, suffix = '') {
  return (await request('/api/jobs', { method: 'POST', status, body: buffer, headers: {
    'Content-Type': 'application/octet-stream', 'X-Waifu-Params': JSON.stringify(params),
    'X-Waifu-Filename': encodeURIComponent(`${prefix}${suffix}.png`),
  } })).json();
}
const pause = paused => request('/api/queue', { method: 'PATCH', json: { paused } });
const cancel = id => request(`/api/jobs/${id}/cancel`, { method: 'POST' }).then(r => r.json());
async function validate(id, w, h, alpha) {
  const result = await until(() => job(id), item => item?.state === 'done' || item?.state === 'error');
  assert.equal(result.state, 'done', result.error);
  assert.deepEqual(result.out, { width: w, height: h });
  const response = await request(`/api/jobs/${id}/files/result`);
  assert.match(response.headers.get('content-disposition'), /attachment/);
  const length = Number(response.headers.get('content-length'));
  const stream = await response.arrayBuffer();
  assert.equal(stream.byteLength, length);
  const png = sharp(Buffer.from(stream));
  const { data, info } = await png.raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, w);
  assert.equal(info.height, h);
  assert.equal(info.channels, alpha ? 4 : 3);
  if (alpha) {
    assert.equal(data[3], 0);
    assert.equal(data.at(-1), 255);
  }
  const preview = await request(`/api/jobs/${id}/files/result-preview?size=thumb`);
  const meta = await sharp(Buffer.from(await preview.arrayBuffer())).metadata();
  assert.ok(Math.max(meta.width, meta.height) <= 120);
  console.log(`${result.params.mode} ${w}×${h}: ${result.finishedAt - result.startedAt} ms, ${length} bytes, ${result.resultName}`);
  return { result, data };
}
try {
  const html = await until(() => fetch(origin).catch(() => undefined), r => r?.ok, 7000);
  cookie = html.headers.get('set-cookie').split(';')[0];
  await html.text();
  await request('/api/info', { unauthenticated: true, status: 401 });
  await request('/api/queue', { method: 'PATCH', json: { paused: true }, headers: { Origin: 'https://example.com' }, status: 403 });
  await request('/api/queue', { method: 'PATCH', json: { paused: true }, headers: { Origin: 'null' }, status: 403 });
  const foreignHost = await import('node:http');
  const hostStatus = await new Promise((resolve, reject) => foreignHost.get(origin + '/api/info', { headers: { Host: 'other.example', Cookie: cookie } }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject));
  assert.equal(hostStatus, 403);
  const ready = await until(async () => (await (await request('/api/info')).json()).engines,
    engines => Object.values(engines).every(engine => engine.state === 'ready' || engine.state === 'error' || engine.state === 'missing'), 60_000);
  for (const [id, engine] of Object.entries(ready)) {
    assert.equal(engine.state, 'ready', `${id}: ${engine.error || 'please install both engines'}`);
    console.log(`${id}: ${JSON.stringify(engine.devices)} verified ${engine.verified}`);
    await request('/api/setup/install', { method: 'POST', json: { engine: id }, status: 202 });
  }
  const launcher = await runProcess(process.execPath, ['scripts/launch.js', '--no-browser']);
  assert.equal(launcher.code, 0, launcher.stderr);
  assert.match(launcher.stdout, /Reused/);
  await request('/api/setup/install', { method: 'POST', json: { engine: 'anything' }, status: 400 });
  await request('/api/queue', { method: 'PATCH', json: { paused: 1 }, status: 400 });
  await request('/api/jobs/12345678-1234-1234-1234-123456789abc/files/source-preview', { status: 404 });
  const w = 173, h = 181;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    rgba[i] = x > w / 2 ? 204 : 44;
    rgba[i + 1] = (x + y) % 12 + 96;
    rgba[i + 2] = y > h / 2 ? 178 : 100;
    rgba[i + 3] = Math.round(x / (w - 1) * 255);
  }
  const input = await sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  await submit(input, { mode: 'upscale', model: 'models-pro', scale: 4 }, 400);
  await submit(Buffer.from('not an image'), {}, 415);
  const large = await sharp({ create: { width: 2500, height: 2500, channels: 3, background: '#123456' } }).png().toBuffer();
  await submit(large, { mode: 'upscale', scale: 4 }, 413);
  const frames = Buffer.concat([Buffer.alloc(12, 18), Buffer.alloc(12, 222)]);
  const animated = await sharp(frames, { raw: { width: 2, height: 4, channels: 3, pageHeight: 2 } }).gif({ delay: [100, 100] }).toBuffer();
  assert.equal((await sharp(animated).metadata()).pages, 2);
  await submit(animated, {}, 415);
  await pause(true);
  const pending = await submit(input, { mode: 'repair' });
  const discarded = await submit(input, { mode: 'upscale' });
  assert.equal((await job(pending.jobId)).state, 'queued');
  await request(`/api/jobs/${pending.jobId}/files/result`, { status: 409 });
  assert.equal((await cancel(discarded.jobId)).state, 'cancelled');
  assert.equal((await cancel(discarded.jobId)).state, 'cancelled');
  await pause(false);
  const repaired = await validate(pending.jobId, w, h, true);
  for (let i = 3; i < rgba.length; i += 4) assert.equal(repaired.data[i], rgba[i]);
  assert.equal((await cancel(pending.jobId)).state, 'done');
  const up2 = await submit(input, { mode: 'upscale', scale: 2, model: 'models-pro' });
  const up4 = await submit(input, { mode: 'upscale', scale: 4, model: 'models-se' });
  const combo = await submit(input, { mode: 'repair_upscale', scale: 2 });
  await validate(up2.jobId, w * 2, h * 2, true);
  await validate(up4.jobId, w * 4, h * 4, true);
  await validate(combo.jobId, w * 2, h * 2, true);
  const oriented = await sharp({ create: { width: 71, height: 107, channels: 3, background: '#557688' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const exif = await submit(oriented, { mode: 'upscale', scale: 2 }, 202, '-EXIF');
  await validate(exif.jobId, 214, 142, false);
  const duplicate = await submit(input, { mode: 'upscale', scale: 2 });
  assert.match((await validate(duplicate.jobId, w * 2, h * 2, true)).result.resultName, /\(2\)\.png$/);
  const slow = await sharp({ create: { width: 512, height: 768, channels: 3, background: '#135869' } }).png().toBuffer();
  const running = await submit(slow, {}, 202, '-cancel');
  const tiled = await until(() => job(running.jobId), item => item?.stage === 'repair_esrgan' && item.state === 'running' && item.progress?.percent > 0);
  console.log(`Real-ESRGAN stderr tile progress reached ${tiled.progress.percent}%`);
  const started = performance.now();
  assert.equal((await cancel(running.jobId)).state, 'cancelling');
  await until(() => job(running.jobId), item => item?.state === 'cancelled');
  console.log(`active Vulkan cancellation: ${(performance.now() - started).toFixed(1)} ms (HTTP polling included)`);
  await request(`/api/jobs/${running.jobId}/files/result`, { status: 409 });
  if (process.env.WAIFU_SAMPLE) {
    const source = sharp(process.env.WAIFU_SAMPLE);
    const m = await source.metadata();
    const crop = await source.extract({ left: 0, top: 0, width: Math.floor(m.width / 2), height: m.height }).resize({ height: 768 }).png().toBuffer();
    const { width, height } = await sharp(crop).metadata();
    const sample = await submit(crop, {}, 202, '-upstream-sample');
    await validate(sample.jobId, width, height, false);
  }
  console.log('HTTP validation passed');
} finally {
  if (cookie) await request('/api/quit', { method: 'POST', status: 202 }).catch(error => console.error('Quit HTTP failed:', error.message));
  else child.kill();
  const timeout = setTimeout(() => child.kill(), 12_000);
  const [code] = await closed;
  clearTimeout(timeout);
  for (const file of await readdir(paths.outputs).catch(() => [])) if (file.startsWith(prefix)) await rm(join(paths.outputs, file), { force: true });
  assert.equal(code, 0, 'runner exited cleanly');
}
