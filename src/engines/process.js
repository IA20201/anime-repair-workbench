import { spawn } from 'node:child_process';
import { join } from 'node:path';

export const abortError = () => new DOMException('任务已取消', 'AbortError');
export const systemTool = name => process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', `${name}.exe`) : name;

export function runProcess(exe, args, { cwd, env, signal, onStderr, timeout = 600_000, captureLimit = 16_384 } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '', stdout = '', fault, timer, killTimer, pending = '';
    const live = () => child.pid && child.exitCode === null && child.signalCode === null;
    const stop = reason => {
      fault ??= reason;
      if (!live()) return;
      child.kill('SIGKILL');
      if (process.platform === 'win32' && !killTimer) {
        killTimer = setTimeout(() => {
          if (!live()) return;
          const killer = spawn(systemTool('taskkill'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.on('error', () => {});
        }, 1200);
      }
    };
    const cancel = () => stop(abortError());
    child.stdout.setEncoding('utf8').on('data', text => { stdout = (stdout + text).slice(-captureLimit); });
    child.stderr.setEncoding('utf8').on('data', text => {
      stderr = (stderr + text).slice(-captureLimit);
      if (!onStderr) return;
      const lines = (pending + text).split(/[\r\n]+/);
      pending = lines.pop().slice(-4096);
      for (const line of lines) onStderr(line);
    });
    child.on('error', error => { fault ??= error; });
    child.once('close', (code, exitSignal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', cancel);
      if (pending) onStderr?.(pending);
      if (fault) reject(fault);
      else resolve({ code, signal: exitSignal, stdout, stderr });
    });
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    timer = setTimeout(() => stop(new Error('子进程运行超时')), timeout);
  });
}
