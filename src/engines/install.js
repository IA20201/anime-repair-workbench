import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from '../config.js';
import { runProcess, systemTool } from './process.js';

export async function hasEngine(dir, release) {
  const required = release.kind === 'file' ? [release.file] : [release.exe, ...release.models];
  const files = await Promise.all(required.map(file => stat(join(dir, file)).catch(() => null)));
  return files.every(file => file?.isFile() && file.size > 0);
}
export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
async function download(url, file, signal, maxBytes = 150_000_000) {
  const environmentProxy = Object.keys(process.env).some(key => /^(https|all)_proxy$/i.test(key) && process.env[key]);
  const proxy = [];
  if (!environmentProxy && process.platform === 'win32') {
    const result = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$u=[uri]$env:WAIFU_PROXY_TARGET; $p=[Net.WebRequest]::GetSystemWebProxy().GetProxy($u); if ($p -ne $u) { $p.AbsoluteUri }'],
      { signal, timeout: 10_000, env: { ...process.env, WAIFU_PROXY_TARGET: url } }).catch(error => {
      if (signal.aborted) throw error;
      return null;
    });
    if (result?.code === 0 && /^https?:\/\//i.test(result.stdout.trim())) proxy.push('--proxy', result.stdout.trim());
  }
  return runProcess(systemTool('curl'), ['-q', '--fail', '--silent', '--show-error', '--location', '--max-redirs', '8',
    '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '20', '--max-time', '600', '--max-filesize', String(maxBytes),
    ...proxy, '--output', file, '--', url], { signal, timeout: 610_000 });
}
export async function installRelease(id, release, destination, signal, stage) {
  await mkdir(paths.runtime, { recursive: true });
  const work = await mkdtemp(join(paths.runtime, '.install-'));
  const file = join(work, release.kind === 'file' ? release.file : 'engine.zip');
  const unpack = join(work, 'unpack');
  try {
    const url = new URL(process.env[`WAIFU_${id.toUpperCase()}_MIRROR`] || release.url);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('镜像需使用 HTTPS URL');
    stage('downloading');
    const result = await download(url.href, file, signal, release.maxBytes);
    if (result.code !== 0) throw new Error(`下载失败（curl ${result.code}）。请检查网络或手动安装`);
    stage('verifying');
    if (await sha256(file) !== release.sha256) throw new Error('下载文件的 SHA-256 不匹配');
    signal.throwIfAborted();
    if (release.kind === 'file') {
      await mkdir(destination, { recursive: true });
      const target = join(destination, release.file);
      await rename(file, target).catch(error => {
        if (['EEXIST', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw new Error('目标模型文件已存在。请移走不完整的手动安装后再试');
        throw error;
      });
      return;
    }
    stage('extracting');
    await mkdir(unpack);
    const tar = await runProcess(systemTool('tar'), ['-xf', file, '-C', unpack], { signal, timeout: 90_000 });
    if (tar.code !== 0) throw new Error('Windows tar.exe 解压失败');
    const extracted = join(unpack, release.archiveRoot);
    if (!await hasEngine(extracted, release)) throw new Error('ZIP 内缺少可执行文件或模型');
    signal.throwIfAborted();
    // An incomplete manually installed directory is preserved for the user.
    await rename(extracted, destination).catch(error => {
      if (['EEXIST', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw new Error('目标目录已存在。请移走不完整的手动安装后再试');
      throw error;
    });
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}
