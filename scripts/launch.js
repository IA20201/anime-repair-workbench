import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { origin, root, paths, port } from '../src/config.js';
import { instanceKey, matches, newToken, proof } from '../src/security.js';

const key = instanceKey();
const logFile = join(paths.temp, 'runner.log');

async function identity() {
  const challenge = newToken();
  try {
    const response = await fetch(`${origin}/__instance?challenge=${challenge}`, { redirect: 'error', signal: AbortSignal.timeout(1000) });
    return response.ok && matches((await response.json()).proof, proof(key, challenge)) ? 'ours' : 'occupied';
  } catch (error) {
    return error.cause?.code === 'ECONNREFUSED' ? 'free' : 'occupied';
  }
}

async function spawnAndWait(file, args, timeoutMs = 5000) {
  const child = spawn(file, args, { detached: true, windowsHide: true, stdio: 'ignore' });
  let timer;
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`${file} 退出异常（code=${code}, signal=${signal}）`));
      });
      timer = setTimeout(resolve, timeoutMs);
      timer.unref();
    });
  } finally {
    clearTimeout(timer);
    child.unref();
  }
}

export async function openBrowser(url) {
  try {
    await spawnAndWait('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
  } catch {
    await spawnAndWait('explorer.exe', [url]);
  }
}

export async function launch(argv = process.argv.slice(2)) {
  let state = await identity();
  let reused = state === 'ours';
  if (state === 'free') {
    // Node's bind arbitrates simultaneous launches. A losing child never closes the winner.
    const log = openSync(logFile, 'a');
    let child;
    try {
      child = spawn(process.execPath, [join(root, 'server.js')], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log] });
    } finally { closeSync(log); }
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();
    for (let i = 0; i < 100; i++) {
      await delay(100);
      state = await identity();
      if (state !== 'free') break;
    }
    reused = state === 'ours' && child.exitCode !== null;
  }
  if (state !== 'ours') throw new Error(state === 'occupied' ? `端口 ${port} 被其他服务占用` : '本地服务未能启动，请查看 .tmp/runner.log');
  if (!argv.includes('--no-browser')) await openBrowser(`${origin}/`);
  const summary = `${reused ? 'Reused' : 'Started'} ${origin}`;
  try { appendFileSync(logFile, `[${new Date().toISOString()}] ${summary}${argv.includes('--no-browser') ? ' (--no-browser)' : ' (browser opened)'}\n`); } catch {}
  console.log(summary);
}

const selfPath = fileURLToPath(import.meta.url);
const isMain = Boolean(process.argv[1]) && (
  process.platform === 'win32'
    ? resolve(process.argv[1]).toLowerCase() === resolve(selfPath).toLowerCase()
    : resolve(process.argv[1]) === resolve(selfPath)
);

if (isMain) {
  try { await launch(); }
  catch (error) {
    const message = error?.message || String(error);
    try { appendFileSync(logFile, `[${new Date().toISOString()}] launcher error: ${message}\n`); } catch {}
    console.error(message);
    process.exitCode = 1;
  }
}
