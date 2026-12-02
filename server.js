import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, rm, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { paths, host, port, budgets, matrix, engineIds, engineList, snapshot, RequestError } from './src/config.js';
import { engines, closeEngines } from './src/engines/index.js';
import { inspectInput, preparePreviews } from './src/pipeline/image.js';
import { processImage } from './src/pipeline/index.js';
import { Queue } from './src/queue.js';
import { checkHost, checkApi, cookieName, instanceKey, newToken, proof } from './src/security.js';

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const assets = new Set(['styles.css', 'app.js', 'api.js', 'viewport.js', 'queue.js', 'icon.svg']);
function json(res, status, data, headers) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}
async function streamFile(res, file, contentType, headers) {
  let size;
  try { size = (await stat(file)).size; }
  catch (err) { if (err.code === 'ENOENT') throw new RequestError(404, '文件已移动或不存在'); throw err; }
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': size, ...headers });
  await pipeline(createReadStream(file), res);
}
async function body(req, limit, sink) {
  const length = Number(req.headers['content-length']);
  if (length > limit) throw new RequestError(413, '请求文件过大');
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw new RequestError(413, '请求文件过大');
    await sink(chunk);
  }
  if (!bytes) throw new RequestError(400, '请求体为空');
}
async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError(415, '需要 JSON 请求体');
  const chunks = [];
  await body(req, 8192, bytes => chunks.push(bytes));
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new RequestError(400, 'JSON 无效'); }
}
function imageHeaders(req) {
  if (req.headers['content-type'] !== 'application/octet-stream') throw new RequestError(415, '需要单张图片的原始字节');
  let params, filename;
  try {
    params = JSON.parse(req.headers['x-waifu-params'] || '{}');
    filename = decodeURIComponent(req.headers['x-waifu-filename'] || '图片.png');
  } catch { throw new RequestError(400, '文件名或参数编码无效'); }
  if (!filename || filename.length > 512) throw new RequestError(400, '文件名过长或为空');
  return { params: snapshot(params), filename };
}

export async function serve() {
  const key = instanceKey();
  const token = newToken();
  const queue = new Queue(processImage, engines);
  const session = await mkdtemp(join(paths.temp, 'session-'));
  let uploads = 0, stopping = false;
  let shutdown;
  async function submit(req) {
    if (uploads > 0 || queue.count >= budgets.queuedJobs) throw new RequestError(429, '上传正在进行或队列已满');
    const { params, filename } = imageHeaders(req);
    const devices = Object.fromEntries(engineList(params.mode, params.protect).map(id => [id, engines[id].device(params.devices[id])]));
    uploads++;
    let work;
    try {
      work = await mkdtemp(join(session, 'job-'));
      const input = join(work, 'input');
      const target = await open(input, 'wx');
      try { await body(req, budgets.uploadBytes, bytes => target.writeFile(bytes)); }
      finally { await target.close(); }
      const sizes = await inspectInput(input, params, filename);
      try { await preparePreviews(input, join(work, 'source-preview.png'), join(work, 'source-thumb.png'), true); }
      catch { throw new RequestError(415, '无法完整解码原图'); }
      const id = randomUUID();
      queue.add({ id, work, input, params, sizes, devices });
      return id;
    } catch (error) {
      if (work) await rm(work, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    } finally { uploads--; }
  }
  const server = createServer({ requestTimeout: 120_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      checkHost(req);
      if (stopping) throw new RequestError(503, '服务即将关闭');
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new RequestError(400, '请求路径无效');
      const url = new URL(req.url, `http://${host}:${port}`);
      const { pathname: path } = url;
      const { method } = req;
      if (method === 'GET' && path === '/__instance') {
        const challenge = url.searchParams.get('challenge');
        if (!/^[a-f\d]{64}$/.test(challenge ?? '')) throw new RequestError(400, '实例验证参数无效');
        return json(res, 200, { proof: proof(key, challenge) });
      }
      if (method === 'GET' && path === '/') {
        if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate') throw new RequestError(403, '请直接打开本地工作台');
        return await streamFile(res, join(paths.public, 'index.html'), mime['.html'], {
          'Set-Cookie': `${cookieName}=${token}; Path=/api; HttpOnly; SameSite=Strict`,
        });
      }
      if (method === 'GET' && assets.has(path.slice(1))) return await streamFile(res, join(paths.public, path.slice(1)), mime[extname(path)]);
      if (!path.startsWith('/api/')) throw new RequestError(404, '路径不存在');
      checkApi(req, token);
      if (method === 'GET' && path === '/api/info') return json(res, 200, {
        version: '1.0.0', engines: Object.fromEntries(engineIds.map(id => [id, engines[id].info()])),
        matrix, budgets, outputs: paths.outputs, queue: queue.status(),
      });
      if (method === 'POST' && path === '/api/setup/install') {
        const { engine } = (await readJson(req)) ?? {};
        if (!engineIds.includes(engine)) throw new RequestError(400, '未知引擎');
        awaitableInstall(engines[engine], () => stopping);
        return json(res, 202, { engine, state: engines[engine].state });
      }
      if (method === 'POST' && path === '/api/jobs') return json(res, 202, { jobId: await submit(req) });
      if (method === 'GET' && path === '/api/jobs') return json(res, 200, { jobs: queue.list(), queue: queue.status() });
      if (method === 'POST' && path === '/api/jobs/clear') {
        const cleared = queue.clearFinished();
        return json(res, 200, { cleared, jobs: queue.list(), queue: queue.status() });
      }
      if (method === 'PATCH' && path === '/api/queue') {
        const { paused } = (await readJson(req)) ?? {};
        if (typeof paused !== 'boolean') throw new RequestError(400, 'paused 必须为布尔值');
        queue.setPaused(paused);
        return json(res, 200, queue.status());
      }
      if (method === 'POST' && path === '/api/quit') {
        json(res, 202, { closing: true });
        void close();
        return;
      }
      const match = path.match(/^\/api\/jobs\/([a-f\d-]{36})\/(cancel|reveal|files\/(source-preview|result-preview|mask-preview|result))$/);
      if (match) {
        const [, id, action, kind] = match;
        const job = queue.get(id);
        if (method === 'POST' && action === 'cancel') return json(res, 200, await queue.cancel(id));
        if (method === 'POST' && action === 'reveal') {
          if (job.state !== 'done') throw new RequestError(409, '结果尚未就绪');
          if (!await stat(job.result.path).then(stat => stat.isFile(), () => false)) throw new RequestError(404, '结果文件已移动或不存在');
          const child = spawn('explorer.exe', [`/select,${job.result.path}`], { shell: false, windowsHide: true, stdio: 'ignore' });
          await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
          child.unref();
          return json(res, 200, { opened: true });
        }
        if (method === 'GET' && kind) {
          if (kind !== 'source-preview' && job.state !== 'done') throw new RequestError(409, '结果尚未就绪');
          if (kind === 'result') return await streamFile(res, job.result.path, 'image/png', {
            'Content-Disposition': `attachment; filename="result.png"; filename*=UTF-8''${encodeURIComponent(job.result.name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16)}`)}`,
          });
          const name = url.searchParams.get('size') === 'thumb' ? kind.replace('-preview', '-thumb') : kind;
          return await streamFile(res, join(job.work, `${name}.png`), 'image/png');
        }
      }
      throw new RequestError(404, '接口不存在');
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (!(error instanceof RequestError)) console.error(error);
      if (!req.complete) res.setHeader('Connection', 'close');
      json(res, error instanceof RequestError ? error.status : 500, { error: error instanceof RequestError ? error.message : '本地服务处理失败' });
    }
  });
  function close() {
    if (shutdown) return shutdown;
    stopping = true;
    const drained = new Promise(resolve => server.close(resolve));
    const connectionsTimer = setTimeout(() => server.closeAllConnections(), 3000);
    connectionsTimer.unref();
    for (const engine of Object.values(engines)) engine.controller?.abort();
    shutdown = Promise.all([drained, queue.shutdown(), ...Object.values(engines).map(engine => engine.pending)]).then(async () => {
      await closeEngines();
      clearTimeout(connectionsTimer);
      while (uploads) await new Promise(resolve => setTimeout(resolve, 25));
      await rm(session, { recursive: true, force: true, maxRetries: 3 });
    }).catch(error => { console.error(error); process.exitCode = 1; });
    return shutdown;
  }
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host, port, exclusive: true }, resolve);
    });
  } catch (error) {
    await rm(session, { recursive: true, force: true });
    throw error;
  }
  for (const engine of Object.values(engines)) engine.start();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return { server, close };
}

function awaitableInstall(engine, stopping) {
  if (engine.state === 'ready') return;
  if (!engine.pending) void engine.start(true);
  else if (engine.state === 'checking') void engine.pending.then(() => { if (!stopping() && engine.state === 'missing') engine.start(true); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await serve(); console.log(`动漫修复工作台 http://${host}:${port}`); }
  catch (error) { console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已占用，请通过启动入口复用工作台。` : error); process.exitCode = 1; }
}
