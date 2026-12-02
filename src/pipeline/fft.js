// Float64 mixed-radix FFT with Bluestein for lengths without a small factor.
// Each plan owns its scratch space and runs synchronously inside a single worker.
function radix2(n) {
  const reverse = new Uint32Array(n);
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 1; i < n; i++) reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * (n >> 1));
  for (let i = 0; i < cos.length; i++) {
    const angle = -2 * Math.PI * i / n;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = reverse[i];
      if (j <= i) continue;
      const r = re[i], v = im[i];
      re[i] = re[j]; im[i] = im[j];
      re[j] = r; im[j] = v;
    }
    for (let half = 1; half < n; half *= 2) {
      const span = half * 2;
      const step = n / span;
      for (let start = 0; start < n; start += span) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = start + j, b = a + half;
          const r = re[b] * cos[k] - im[b] * sin[k];
          const v = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - r; im[b] = im[a] - v;
          re[a] += r; im[a] += v;
        }
      }
    }
  };
}

function mixed(n, factor) {
  const m = n / factor;
  const fft = plan(m);
  const parts = Array.from({ length: factor }, () => ({
    re: new Float64Array(m), im: new Float64Array(m),
    cos: new Float64Array(n), sin: new Float64Array(n),
  }));
  for (let p = 1; p < factor; p++) {
    for (let k = 0; k < n; k++) {
      const angle = -2 * Math.PI * p * k / n;
      parts[p].cos[k] = Math.cos(angle);
      parts[p].sin[k] = Math.sin(angle);
    }
  }
  return (re, im) => {
    for (let p = 0; p < factor; p++) {
      const part = parts[p];
      for (let j = 0; j < m; j++) {
        part.re[j] = re[p + j * factor];
        part.im[j] = im[p + j * factor];
      }
      fft(part.re, part.im);
    }
    for (let base = 0; base < n; base += m) {
      re.set(parts[0].re, base);
      im.set(parts[0].im, base);
      for (let p = 1; p < factor; p++) {
        const part = parts[p];
        for (let j = 0; j < m; j++) {
          const k = base + j;
          re[k] += part.re[j] * part.cos[k] - part.im[j] * part.sin[k];
          im[k] += part.re[j] * part.sin[k] + part.im[j] * part.cos[k];
        }
      }
    }
  };
}

function bluestein(n) {
  const m = 2 ** Math.ceil(Math.log2(2 * n - 1));
  const fft = radix2(m);
  const cos = new Float64Array(n), sin = new Float64Array(n);
  const kr = new Float64Array(m), ki = new Float64Array(m);
  const ar = new Float64Array(m), ai = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    const angle = Math.PI * ((i * i) % (2 * n)) / n;
    cos[i] = kr[i] = Math.cos(angle);
    sin[i] = ki[i] = Math.sin(angle);
    if (i) { kr[m - i] = kr[i]; ki[m - i] = ki[i]; }
  }
  fft(kr, ki);
  return (re, im) => {
    ar.fill(0, n); ai.fill(0, n);
    for (let i = 0; i < n; i++) {
      ar[i] = re[i] * cos[i] + im[i] * sin[i];
      ai[i] = im[i] * cos[i] - re[i] * sin[i];
    }
    fft(ar, ai);
    for (let i = 0; i < m; i++) {
      const r = ar[i] * kr[i] - ai[i] * ki[i];
      ai[i] = -(ar[i] * ki[i] + ai[i] * kr[i]);
      ar[i] = r;
    }
    fft(ar, ai);
    for (let i = 0; i < n; i++) {
      re[i] = (ar[i] * cos[i] - ai[i] * sin[i]) / m;
      im[i] = (-ai[i] * cos[i] - ar[i] * sin[i]) / m;
    }
  };
}

function plan(n) {
  if ((n & (n - 1)) === 0) return radix2(n);
  const factor = [3, 5, 7, 2].find(f => n % f === 0);
  return factor ? mixed(n, factor) : bluestein(n);
}

export function realFFT2(width, height) {
  const half = Math.floor(width / 2) + 1;
  const row = plan(width), col = plan(height);
  const rr = new Float64Array(width), ri = new Float64Array(width);
  const cr = new Float64Array(height), ci = new Float64Array(height);
  const size = half * height;
  const workspace = () => ({ re: new Float64Array(size), im: new Float64Array(size) });
  function columns(re, im, inverse) {
    for (let x = 0; x < half; x++) {
      for (let y = 0, i = x; y < height; y++, i += half) {
        cr[y] = re[i]; ci[y] = inverse ? -im[i] : im[i];
      }
      col(cr, ci);
      for (let y = 0, i = x; y < height; y++, i += half) {
        re[i] = cr[y]; im[i] = inverse ? -ci[y] : ci[y];
      }
    }
  }
  function forward(input, { re, im }) {
    for (let y = 0; y < height; y++) {
      rr.set(input.subarray(y * width, (y + 1) * width)); ri.fill(0);
      row(rr, ri);
      re.set(rr.subarray(0, half), y * half);
      im.set(ri.subarray(0, half), y * half);
    }
    columns(re, im, false);
  }
  function inverse({ re, im }, output) {
    columns(re, im, true);
    const norm = width * height;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < half; x++) {
        rr[x] = re[y * half + x]; ri[x] = -im[y * half + x];
      }
      for (let x = half; x < width; x++) {
        rr[x] = rr[width - x]; ri[x] = -ri[width - x];
      }
      row(rr, ri);
      for (let x = 0; x < width; x++) output[y * width + x] = rr[x] / norm;
    }
  }
  return { half, workspace, forward, inverse };
}
