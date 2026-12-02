import { fileURL } from './api.js';
export const states = { queued: '排队中', running: '处理中', cancelling: '正在取消', done: '已保存', cancelled: '已取消', error: '失败' };
const labels = { repair: '仅修复', upscale: '仅放大', repair_upscale: '修复 + 放大' };
const protectTags = { character: ' · 护人', background: ' · 只修人物' };
export const modeLabel = params => `${labels[params.mode]}${protectTags[params.protect] || ''} · ${params.scale}×`;

export function makeQueue(container, onSelect) {
  const nodes = new Map();
  return (jobs, selected) => {
    const ids = new Set(jobs.map(job => job.jobId));
    for (const [id, view] of nodes) if (!ids.has(id)) { view.button.remove(); nodes.delete(id); }
    for (const job of jobs) {
      const { jobId, state, filename, params } = job;
      if (!nodes.has(jobId)) {
        const button = document.createElement('button'); button.className = 'queue-item'; button.title = filename;
        const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy';
        const info = document.createElement('span');
        const name = document.createElement('span'); name.className = 'queue-name'; name.textContent = filename;
        const mode = document.createElement('span'); mode.className = 'queue-mode'; mode.textContent = modeLabel(params);
        const status = document.createElement('span');
        info.append(name, mode, status); button.append(img, info); container.append(button);
        button.onclick = () => onSelect(jobId);
        nodes.set(jobId, { button, img, status });
      }
      const { button, img, status } = nodes.get(jobId);
      button.setAttribute('aria-pressed', String(jobId === selected));
      const url = fileURL(jobId, state === 'done' ? 'result-preview' : 'source-preview', true);
      if (img.getAttribute('src') !== url) img.src = url;
      if (status.textContent !== states[state]) status.textContent = states[state];
    }
  };
}
