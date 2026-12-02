import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Queue, transition, publishResult } from '../src/queue.js';
import { snapshot } from '../src/config.js';

test('state transitions reject terminal and invalid state changes', () => {
  const job = { state: 'queued' };
  assert.throws(() => transition(job, 'done'));
  transition(job, 'running'); transition(job, 'cancelling'); transition(job, 'cancelled');
  assert.ok(job.finishedAt);
  assert.throws(() => transition(job, 'running'));
});

test('result publication preserves existing files and portable Unicode names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'waifu-publication-'));
  try {
    const input = join(dir, 'source'); await writeFile(input, 'example');
    const params = snapshot({});
    const first = publishResult(input, dir, '中文 空格.png', params);
    const second = publishResult(input, dir, '中文 空格.png', params);
    assert.match(first, /中文 空格-修复[.]png$/);
    assert.match(second, /[(]2[)][.]png$/);
    assert.equal(await readFile(first, 'utf8'), 'example');
    const protectChar = publishResult(input, dir, '角色.png', snapshot({ mode: 'repair', protect: 'character' }));
    const protectBg = publishResult(input, dir, '角色.png', snapshot({ mode: 'repair_upscale', scale: 2, protect: 'background' }));
    assert.match(protectChar, /角色-修复-护人[.]png$/);
    assert.match(protectBg, /角色-修复-护景-2x[.]png$/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('clearFinished removes terminal jobs while preserving active ones', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'waifu-clear-'));
  const queue = new Queue(async job => {
    const out = join(job.work, 'result.png');
    await writeFile(out, 'png');
    return out;
  }, {}, dir);
  try {
    const workA = join(dir, 'a'); await mkdir(workA);
    const workB = join(dir, 'b'); await mkdir(workB);
    queue.add({ id: 'a', work: workA, params: snapshot({}), sizes: { source: { width: 1, height: 1 }, out: { width: 1, height: 1 }, filename: 'a.png' } });
    await queue.current;
    queue.setPaused(true);
    queue.add({ id: 'b', work: workB, params: snapshot({}), sizes: { source: { width: 1, height: 1 }, out: { width: 1, height: 1 }, filename: 'b.png' } });
    const cleared = queue.clearFinished();
    assert.equal(cleared, 1);
    assert.deepEqual(queue.list().map(j => j.jobId), ['b']);
  } finally { await queue.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('device loss pauses dispatch and running cancellation waits for processing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'waifu-queue-'));
  const called = [];
  const queue = new Queue(async job => {
    called.push(job.id);
    if (job.id === 'a') throw new Error('VK_ERROR_DEVICE_LOST');
    await delay(50);
    job.signal.throwIfAborted();
    return join(job.work, 'result.png');
  }, {}, dir);
  try {
    queue.setPaused(true);
    for (const id of ['a', 'b']) {
      const work = join(dir, id); await mkdir(work);
      queue.add({ id, work, params: snapshot({}), sizes: { source: { width: 1, height: 1 }, out: { width: 1, height: 1 }, filename: 'test.png' } });
    }
    assert.deepEqual(called, []);
    queue.setPaused(false);
    await queue.current;
    assert.deepEqual(called, ['a']);
    assert.equal(queue.get('a').state, 'error');
    assert.equal(queue.get('b').state, 'queued');
    assert.equal(queue.status().paused, true);
    queue.setPaused(false);
    assert.equal((await queue.cancel('b')).state, 'cancelling');
    await queue.current;
    assert.equal((await queue.cancel('b')).state, 'cancelled');
  } finally { await queue.shutdown(); await rm(dir, { recursive: true, force: true }); }
});
