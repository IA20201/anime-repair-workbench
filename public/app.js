import { api, submit, fileURL } from './api.js';
import { makeViewport } from './viewport.js';
import { makeQueue, states, modeLabel } from './queue.js';

const $ = id => document.getElementById(id);
const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
const presets = { gentle: [80, 0.0006, '轻柔'], normal: [60, 0.001, '推荐'], strong: [45, 0.0018, '强力'] };
const noiseNames = { '-1': '保守', 0: '不降噪', 1: '轻降噪', 2: '中降噪', 3: '强降噪' };
const modelNames = { 'models-pro': 'Pro', 'models-se': 'SE', 'models-nose': 'No SE' };
const engineNames = { realesrgan: 'Real-ESRGAN', realcugan: 'Real-CUGAN', animeseg: '自动人物保护 (AnimeSeg)' };
const engineStates = { checking: '检查中', missing: '待安装', downloading: '下载中', verifying: '校验中', extracting: '解压中', probing: '验活中', ready: '已就绪', error: '需要检查' };
const stageNames = { preparing: '准备图片', repair_esrgan: '动漫纹理重建', repair_l0: 'L0 平滑', repair_segment: '识别人物并保护', upscale_cugan: 'Real-CUGAN 放大', exporting: '校验并保存 PNG' };
const protectLabels = { off: '关闭', character: '保护人物', background: '只修人物' };
const protectHints = {
  character: '自动识别二次元人物并按强度混回原图，只修复背景。',
  background: '自动反选保护背景，只对识别出的二次元人物进行修复。',
};
const live = new Set(['queued', 'running', 'cancelling']);
let mode = 'repair', scale = 2, model = 'models-pro', noise = -1, protect = 'off';
let info, infoStamp = '', jobs = [], selected, queueState = { paused: false }, noticeTimer, uploads = [], uploading = false, stopped = false;
const viewport = makeViewport();
const updateQueue = makeQueue($('queue-items'), id => { selected = id; updateJobs(); });
function readLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
const settings = readLocal('waifu-devices-v1', {});
function saveLocal(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
function notice(message) {
  text('notice', message); $('notice').hidden = false;
  clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5500);
}
function setTheme(theme) {
  if (!['system', 'light', 'dark'].includes(theme)) theme = 'system';
  $('theme').value = theme;
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
setTheme(readLocal('waifu-theme', 'system'));
$('theme').onchange = () => { setTheme($('theme').value); saveLocal('waifu-theme', $('theme').value); };
function pressed(group, value) {
  for (const button of $(group).querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.value === String(value)));
}
function selectOptions(element, values, chosen) {
  element.replaceChildren(...values.map(([value, label]) => new Option(label, value)));
  element.value = chosen;
}
function repairControls() {
  const down = Number($('down').value), l0 = Number($('l0').value);
  const preset = Object.keys(presets).find(id => presets[id][0] === down && presets[id][1] === l0);
  pressed('presets', preset); text('repair-label', presets[preset]?.[2] ?? '自定义'); text('down-label', `${down}%`);
}
function protectControls() {
  pressed('protects', protect);
  text('protect-label', protectLabels[protect]);
  $('protect-options').hidden = protect === 'off';
  text('protect-strength-label', `${$('protect-strength').value}%`);
  text('protect-feather-label', `${$('protect-feather').value} px`);
  if (protect !== 'off') text('protect-hint', protectHints[protect]);
}
function renderControls() {
  pressed('modes', mode); pressed('scales', scale); protectControls();
  $('repair-controls').hidden = mode === 'upscale'; $('scale-controls').hidden = mode === 'repair';
  if (!info) return;
  const allowed = Object.keys(info.matrix).filter(name => info.matrix[name][scale]);
  if (!allowed.includes(model)) model = scale === 4 ? 'models-se' : 'models-pro';
  const levels = info.matrix[model][scale];
  if (!levels.includes(noise)) noise = levels.includes(-1) ? -1 : levels[0];
  selectOptions($('model'), allowed.map(name => [name, modelNames[name]]), model);
  selectOptions($('noise'), levels.map(level => [level, noiseNames[level]]), noise);
  $('syncgap').disabled = model === 'models-nose';
  text('model-label', `${modelNames[model]} · ${noiseNames[noise]}`);
}
function group(id, select) {
  $(id).onclick = event => { const button = event.target.closest('button[data-value]'); if (button) select(button.dataset.value); };
}
group('modes', value => { mode = value; renderControls(); });
group('presets', value => { const [down, l0] = presets[value]; $('down').value = down; $('l0').value = l0; repairControls(); });
group('scales', value => { scale = Number(value); renderControls(); });
group('protects', value => { protect = value; protectControls(); });
$('down').oninput = repairControls; $('l0').oninput = repairControls;
$('protect-strength').oninput = protectControls; $('protect-feather').oninput = protectControls;
$('model').onchange = () => { model = $('model').value; renderControls(); };
$('noise').onchange = () => { noise = Number($('noise').value); renderControls(); };
repairControls(); renderControls();

function currentParams() {
  if (mode !== 'upscale' && ($('l0').value === '' || $('l0').valueAsNumber < 0 || $('l0').valueAsNumber > 0.02 || !Number.isFinite($('l0').valueAsNumber))) throw new Error('请填写有效的 L0 强度');
  const activeProtect = mode === 'upscale' ? 'off' : protect;
  return { mode, scale, model, noise, down: Number($('down').value), l0: Number($('l0').value),
    protect: activeProtect, protectStrength: Number($('protect-strength').value), protectFeather: Number($('protect-feather').value),
    syncgap: model === 'models-nose' ? 0 : Number($('syncgap').value), devices: structuredClone(settings) };
}
function enqueue(files) {
  if (!files.length) return;
  let params;
  try { params = currentParams(); } catch (error) { notice(error.message); return; }
  const requirements = mode === 'upscale' ? ['realcugan'] : mode === 'repair' ? ['realesrgan'] : ['realesrgan', 'realcugan'];
  if (params.protect !== 'off') requirements.push('animeseg');
  const unavailable = requirements.filter(id => info?.engines[id].state !== 'ready');
  if (unavailable.length) {
    notice(`请先完成 ${unavailable.map(id => engineNames[id]).join('、')} 的安装或验活`);
    $('settings-dialog').showModal(); return;
  }
  for (const file of files) uploads.push({ file, params });
  void uploadFiles();
}
async function uploadFiles() {
  if (uploading) return;
  uploading = true;
  while (uploads.length && !stopped) {
    const { file, params } = uploads.shift();
    updateJobs();
    try {
      const { jobId } = await submit(file, params);
      selected ??= jobId;
      await refreshJobs();
    } catch (error) { notice(`${file.name || '剪贴板图片'} · ${error.message}`); }
  }
  uploading = false; updateJobs();
}
const openFiles = () => $('files').click();
$('pick').onclick = $('empty-pick').onclick = openFiles;
$('files').onchange = () => { enqueue([...$('files').files]); $('files').value = ''; };
let dragDepth = 0;
const stage = $('stage');
window.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });
window.addEventListener('drop', event => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault(); dragDepth = 0; stage.classList.remove('dragover'); enqueue([...event.dataTransfer.files]);
});
window.addEventListener('dragenter', event => { if (event.dataTransfer.types.includes('Files')) { dragDepth++; stage.classList.add('dragover'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; stage.classList.remove('dragover'); } });
window.addEventListener('paste', event => {
  const files = [...event.clipboardData.items].filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter(Boolean);
  if (files.length) { event.preventDefault(); enqueue(files); }
});

function updateJobs() {
  if (jobs.length && !jobs.some(job => job.jobId === selected)) selected = jobs.at(-1).jobId;
  const current = jobs.find(job => job.jobId === selected);
  viewport.update(current); updateQueue(jobs, selected);
  text('queue-count', jobs.length);
  const counts = [`${jobs.filter(job => job.state === 'queued').length} 排队`, `${jobs.filter(job => job.state === 'done').length} 已保存`];
  if (uploading) counts.unshift(`正在提交${uploads.length ? `，还有 ${uploads.length} 张` : ''}`);
  if (queueState.paused) counts.unshift(queueState.reason || '已暂停');
  text('queue-summary', jobs.length || uploading || queueState.paused ? counts.join(' · ') : '');
  text('pause', queueState.paused ? '恢复队列' : '暂停队列');
  $('pause').disabled = !info || stopped;
  $('clear-finished').disabled = !info || stopped || !jobs.some(job => !live.has(job.state));
  $('selection').hidden = !current;
  if (!current) return;
  text('job-state', states[current.state]); text('job-name', current.filename);
  const dims = item => `${item.width} × ${item.height}`;
  text('job-size', `${modeLabel(current.params)} · ${dims(current.source)} → ${dims(current.out)}`);
  const seconds = current.startedAt ? Math.max(0, ((current.finishedAt ?? Date.now()) - current.startedAt) / 1000).toFixed(1) : null;
  const { progress } = current;
  const running = current.state === 'running';
  const stageLabel = running ? stageNames[current.stage] ?? '准备图片' : '';
  const progressLabel = running && progress ? progress.total ? ` · ${progress.iteration}/${progress.total} 轮` : ` · ${progress.percent}%` : '';
  const emptyChar = current.state === 'done' && current.params.protect !== 'off' && current.characterShare !== null && current.characterShare < 0.002 ? ' · 未检出明显人物' : '';
  const fallbackNote = current.state === 'done' && current.fallbackReason ? ` · ${current.fallbackReason}` : '';
  text('job-stage', current.error || (current.state === 'done' ? `已保存 · ${seconds} 秒${emptyChar}${fallbackNote}` : running ? `${stageLabel}${progressLabel} · ${seconds} 秒` : ''));
  $('job-progress').hidden = !running;
  if (progress?.total) { $('job-progress').max = progress.total; $('job-progress').value = progress.iteration; }
  else if (progress && 'percent' in progress) { $('job-progress').max = 100; $('job-progress').value = progress.percent; }
  else $('job-progress').removeAttribute('value');
  $('cancel').hidden = !live.has(current.state); $('cancel').disabled = current.state === 'cancelling';
  $('download').hidden = $('reveal').hidden = current.state !== 'done';
  if (current.state === 'done') $('download').href = fileURL(current.jobId, 'result');
  else $('download').removeAttribute('href');
}
let refreshSerial = 0;
async function refreshJobs() {
  const serial = ++refreshSerial;
  const data = await api('jobs');
  if (serial !== refreshSerial) return;
  jobs = data.jobs; queueState = data.queue; updateJobs();
}
$('pause').onclick = async () => { try { queueState = await api('queue', { method: 'PATCH', json: { paused: !queueState.paused } }); updateJobs(); } catch (error) { notice(error.message); } };
$('clear-finished').onclick = async () => {
  try {
    const data = await api('jobs/clear', { method: 'POST' });
    jobs = data.jobs; queueState = data.queue;
    if (!jobs.some(job => job.jobId === selected)) selected = jobs.at(-1)?.jobId;
    updateJobs();
  } catch (error) { notice(error.message); }
};
$('cancel').onclick = async () => { try { await api(`jobs/${selected}/cancel`, { method: 'POST' }); await refreshJobs(); } catch (error) { notice(error.message); } };
$('reveal').onclick = async () => { try { await api(`jobs/${selected}/reveal`, { method: 'POST' }); } catch (error) { notice(error.message); } };

function node(name, value, className) {
  const element = document.createElement(name);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}
function field(label, input) { const element = node('label', '', 'field inline'); element.append(node('span', label), input); return element; }
function engineSettings() {
  const container = $('engine-settings'); container.replaceChildren();
  for (const id of Object.keys(engineNames)) {
    const engine = info?.engines[id];
    const card = node('section', '', 'engine');
    const headline = node('div', '', 'section-title');
    headline.append(node('h3', engineNames[id]), node('span', engineStates[engine?.state] || '等待连接', 'label-chip'));
    card.append(headline); container.append(card);
    if (!engine) continue;
    if (engine.error) card.append(node('p', engine.error, 'hint'));
    const isOnnx = engine.kind === 'onnx';
    const config = settings[id] ??= isOnnx ? { gpu: null } : { gpu: null, tile: null, profile: 'auto' };
    const save = () => saveLocal('waifu-devices-v1', settings);
    const gpu = node('select');
    selectOptions(gpu, [['', isOnnx ? '自动（优先 DirectML GPU）' : '自动选择'], ...engine.devices.map(device => [device.index, isOnnx ? device.name : `#${device.index} ${device.name}`])], config.gpu ?? '');
    gpu.onchange = () => { config.gpu = gpu.value === '' ? null : Number(gpu.value); save(); };
    if (isOnnx) {
      card.append(field('推理后端', gpu));
    } else {
      const profile = node('select');
      selectOptions(profile, [['auto', '自动'], ['discrete', '9070 GRE · 独显'], ['integrated', 'AI 365 · 核显']], config.profile ?? 'auto');
      profile.onchange = () => { config.profile = profile.value; save(); };
      const tile = node('input'); tile.type = 'number'; tile.min = 0; tile.max = 1024; tile.step = 1;
      tile.placeholder = `自动 / 核显 ${engine.integratedTile}`; tile.value = config.tile ?? '';
      tile.onchange = () => {
        const value = tile.value === '' ? null : tile.valueAsNumber;
        if (value !== null && (!Number.isInteger(value) || value < 0 || value > 1024 || (value > 0 && value < 32))) {
          tile.value = config.tile ?? ''; notice('Tile 可留空、设为 0，或填写 32–1024 的整数'); return;
        }
        config.tile = value; save();
      };
      card.append(field('Vulkan GPU', gpu), field('性能档位', profile), field('Tile 大小', tile));
    }
    if (engine.state !== 'ready') {
      const buttons = node('div', '', 'buttons');
      const install = node('button', engine.state === 'error' ? '重试安装 / 验活' : '下载并安装', 'primary');
      install.disabled = !['missing', 'error'].includes(engine.state);
      install.onclick = async () => {
        install.disabled = true;
        try { await api('setup/install', { method: 'POST', json: { engine: id } }); await refreshInfo(); }
        catch (error) { install.disabled = false; notice(error.message); }
      };
      const manual = node('a', isOnnx ? '官方 ONNX 模型' : '官方 ZIP'); manual.href = engine.url; manual.target = '_blank'; manual.rel = 'noopener';
      const tip = isOnnx
        ? `可选模块（约 168 MB）：手动下载 ${engine.file} 放入 ${engine.directory}，然后点安装或重启工作台。`
        : `手动安装：把 exe 与模型目录解压到 ${engine.directory}，然后点安装或重启工作台。`;
      buttons.append(install, manual); card.append(buttons, node('p', tip, 'hint'));
    }
  }
}
async function refreshInfo() {
  info = await api('info');
  text('version', `v${info.version}`);
  const names = [...new Set(Object.values(info.engines).flatMap(engine => engine.kind !== 'onnx' && engine.state === 'ready' ? engine.devices.map(device => device.name) : []))];
  text('connection', names.join(' / ') || '本机 · 检查 Vulkan 引擎');
  $('connection').classList.toggle('ready', names.length > 0);
  const stamp = JSON.stringify(info.engines);
  if (stamp !== infoStamp) { infoStamp = stamp; renderControls(); if ($('settings-dialog').open) engineSettings(); }
}
$('settings').onclick = () => { engineSettings(); $('settings-dialog').showModal(); };
$('settings-dialog').addEventListener('focusin', () => { if (!$('engine-settings').children.length) engineSettings(); });
$('help').onclick = () => $('help-dialog').showModal();
$('quit').onclick = async () => {
  try { await api('quit', { method: 'POST' }); stopped = true; $('settings-dialog').close(); text('connection', '本地服务已关闭'); notice('本地服务已关闭，可以关闭页面'); updateJobs(); }
  catch (error) { notice(error.message); }
};
const onField = event => event.target instanceof HTMLElement && event.target.matches('input, textarea, select, [contenteditable], [role=slider]');
window.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]') || event.altKey || onField(event)) return;
  const key = event.key.toLowerCase();
  const action = event.ctrlKey || event.metaKey ? {
    o: openFiles, s: () => { if (!$('download').hidden) $('download').click(); }, '0': viewport.fit, '1': viewport.actual, '+': () => viewport.zoom(1.25), '=': () => viewport.zoom(1.25), '-': () => viewport.zoom(0.8),
  }[key] : {
    '1': () => viewport.view('split'), '2': () => viewport.view('source'), '3': () => viewport.view('result'), x: () => viewport.toggle(),
    z: () => viewport.peek(true), m: () => viewport.maskPeek(true), f: viewport.fit, '0': viewport.actual, '?': () => $('help-dialog').showModal(),
    arrowleft: () => selectAdjacent(-1), arrowright: () => selectAdjacent(1),
  }[key];
  if (action) { event.preventDefault(); if (!event.repeat || !['x', 'z', 'm'].includes(key)) action(); }
});
function selectAdjacent(offset) {
  const next = jobs[jobs.findIndex(job => job.jobId === selected) + offset];
  if (next) { selected = next.jobId; updateJobs(); }
}
window.addEventListener('keyup', event => {
  const key = event.key.toLowerCase();
  if (key === 'z') viewport.peek(false);
  if (key === 'm') viewport.maskPeek(false);
});
window.addEventListener('blur', () => { viewport.peek(false); viewport.maskPeek(false); });
let infoTime = 0;
async function poll() {
  if (stopped) return;
  try {
    if (Date.now() - infoTime > 1600) { await refreshInfo(); infoTime = Date.now(); }
    await refreshJobs();
  } catch (error) { text('connection', error.message); $('connection').classList.remove('ready'); }
  if (!stopped) setTimeout(poll, jobs.some(job => live.has(job.state)) ? 450 : 900);
}
updateJobs(); void poll();
