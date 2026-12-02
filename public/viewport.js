import { fileURL } from './api.js';

const elements = ids => ids.map(id => document.getElementById(id));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export function makeViewport() {
  const [stage, empty, plane, source, result, mask, maskToggle, line, handle, labels, sourceLabel, resultLabel, preview, zoomLabel, views] = elements([
    'stage', 'empty', 'plane', 'source-image', 'result-image', 'mask-image', 'mask-toggle', 'split-line', 'split', 'comparison-labels', 'source-label', 'result-label', 'preview-label', 'zoom-label', 'views',
  ]);
  let job, x = 0, y = 0, scale = 1, split = 0.5, mode = 'split', peek = false, maskPinned = false, maskPeeked = false, fitted = true, drag;
  const width = () => job?.out.width || 1;
  const height = () => job?.out.height || 1;
  const setSrc = (image, url) => {
    if (url) { if (image.getAttribute('src') !== url) image.src = url; }
    else image.removeAttribute('src');
  };
  function draw() {
    const done = job?.state === 'done';
    const view = !done || peek ? 'source' : mode;
    const comparing = view === 'split';
    empty.hidden = !!job;
    plane.hidden = !job;
    labels.hidden = !job;
    stage.classList.toggle('has-image', !!job);
    sourceLabel.hidden = view === 'result';
    resultLabel.hidden = view === 'source';
    source.hidden = view === 'result';
    result.hidden = view === 'source';
    const hasMask = Boolean(done && job?.previews?.mask);
    maskToggle.hidden = !hasMask;
    maskToggle.setAttribute('aria-pressed', String(maskPinned));
    mask.hidden = !(hasMask && (maskPinned || maskPeeked));
    line.hidden = !comparing;
    preview.hidden = !(job && ((view !== 'result' && job.bounded.source) || (view !== 'source' && job.bounded.result)));
    source.style.clipPath = comparing ? `inset(0 ${(1 - split) * 100}% 0 0)` : 'none';
    result.style.clipPath = comparing ? `inset(0 0 0 ${split * 100}%)` : 'none';
    line.style.left = `${split * 100}%`;
    handle.setAttribute('aria-valuenow', Math.round(split * 100));
    plane.style.width = `${width() * scale}px`;
    plane.style.height = `${height() * scale}px`;
    plane.style.transform = `translate(${x}px, ${y}px)`;
    const current = done ? result : source;
    const ratio = current.naturalWidth ? width() * scale / current.naturalWidth : 0;
    zoomLabel.textContent = job && ratio ? `${Math.round(ratio * 100)}%` : '—';
    for (const button of views.querySelectorAll('button')) {
      button.disabled = !job || (!done && button.dataset.value !== 'source');
      button.setAttribute('aria-pressed', String(button.dataset.value === view));
    }
  }
  function fit() {
    if (!job) return draw();
    const w = stage.clientWidth, h = stage.clientHeight;
    scale = Math.max(0.001, Math.min((w - 42) / width(), (h - 42) / height(), 2));
    x = (w - width() * scale) / 2;
    y = (h - height() * scale) / 2;
    fitted = true; draw();
  }
  function boundedPan() {
    x = clamp(x, Math.min(32 - scale * width(), 0), stage.clientWidth - 32);
    y = clamp(y, Math.min(32 - scale * height(), 0), stage.clientHeight - 32);
  }
  function zoom(factor, pointX = stage.clientWidth / 2, pointY = stage.clientHeight / 2) {
    if (!job) return;
    const next = clamp(scale * factor, Math.min(0.015, 60 / Math.max(width(), height())), 8);
    x = pointX - (pointX - x) * next / scale;
    y = pointY - (pointY - y) * next / scale;
    scale = next; fitted = false;
    boundedPan(); draw();
  }
  function actual() {
    const current = job?.state === 'done' ? result : source;
    if (current.naturalWidth) zoom(current.naturalWidth / (width() * scale));
  }
  function update(next) {
    const changed = job?.jobId !== next?.jobId;
    job = next;
    setSrc(source, job ? fileURL(job.jobId, 'source-preview') : null);
    setSrc(result, job?.state === 'done' ? fileURL(job.jobId, 'result-preview') : null);
    setSrc(mask, job?.state === 'done' && job?.previews?.mask ? fileURL(job.jobId, 'mask-preview') : null);
    if (changed) { peek = false; maskPinned = false; maskPeeked = false; split = 0.5; fit(); }
    else draw();
  }
  function view(next) {
    if (job?.state === 'done' || next === 'source') { mode = next; draw(); }
  }
  source.addEventListener('load', draw);
  result.addEventListener('load', draw);
  views.addEventListener('click', event => { const button = event.target.closest('button'); if (button) view(button.dataset.value); });
  stage.addEventListener('wheel', event => {
    if (!job) return;
    event.preventDefault();
    const bounds = stage.getBoundingClientRect();
    zoom(Math.exp(-clamp(event.deltaY * (event.deltaMode ? 16 : 1), -200, 200) * 0.0025), event.clientX - bounds.left, event.clientY - bounds.top);
  }, { passive: false });
  stage.addEventListener('pointerdown', event => {
    if (!job || event.button !== 0 && event.button !== 1) return;
    const slider = event.target === handle;
    if (!slider && event.target.closest('button')) return;
    if (!slider) event.preventDefault();
    drag = { id: event.pointerId, slider, x: event.clientX - x, y: event.clientY - y };
    (slider ? handle : stage).setPointerCapture(event.pointerId);
    if (!slider) stage.classList.add('panning');
  });
  stage.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    if (drag.slider) split = clamp((event.clientX - stage.getBoundingClientRect().left - x) / (width() * scale), 0, 1);
    else { x = event.clientX - drag.x; y = event.clientY - drag.y; fitted = false; boundedPan(); }
    draw();
  });
  function endDrag(event) {
    if (event.pointerId !== drag?.id) return;
    drag = null; stage.classList.remove('panning');
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, endDrag);
  handle.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    split = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : clamp(split + (event.key === 'ArrowLeft' ? -0.04 : 0.04), 0, 1);
    draw();
  });
  new ResizeObserver(() => { if (fitted) fit(); }).observe(stage);
  const [fitButton, minus, plus] = elements(['fit', 'zoom-out', 'zoom-in']);
  fitButton.onclick = fit; minus.onclick = () => zoom(0.8); plus.onclick = () => zoom(1.25); zoomLabel.onclick = actual;
  maskToggle.onclick = () => { maskPinned = !maskPinned; draw(); };
  return { update, view, fit, actual, zoom, toggle: () => view(mode === 'result' ? 'source' : 'result'), peek(value) { peek = value; draw(); }, maskPeek(value) { maskPeeked = value; draw(); } };
}
