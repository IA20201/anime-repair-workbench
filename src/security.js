import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { origin, paths, RequestError } from './config.js';

export const cookieName = 'waifu_session';
export const newToken = () => randomBytes(32).toString('hex');
const localHost = new URL(origin).host;
export function matches(a, b) {
  return typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
export function checkHost(req) {
  if (req.headers.host !== localHost) throw new RequestError(403, '仅允许本机工作台 Host');
}
export function checkApi(req, token) {
  const cookie = req.headers.cookie?.split(/;\s*/).find(value => value.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  if (!matches(cookie, token)) throw new RequestError(401, '会话已失效，请刷新工作台');
  if (req.method !== 'GET' && req.headers.origin !== origin) throw new RequestError(403, '写操作需要同源 Origin');
}
export function instanceKey() {
  mkdirSync(paths.temp, { recursive: true });
  const target = join(paths.temp, 'instance.key');
  try { return readFileSync(target); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = join(paths.temp, `identity-${newToken()}`);
  try {
    writeFileSync(temporary, randomBytes(32), { flag: 'wx', mode: 0o600 });
    try { linkSync(temporary, target); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally { rmSync(temporary, { force: true }); }
  return readFileSync(target);
}
export const proof = (key, challenge) => createHmac('sha256', key).update(challenge).digest('hex');
