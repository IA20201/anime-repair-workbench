// Match Pillow's separable, 22-bit fixed-point BOX filter for 8-bit RGB.
const precision = 2 ** 22;
function windows(input, output) {
  const step = input / output;
  return Array.from({ length: output }, (_, i) => {
    const center = (i + 0.5) * step;
    let first = Math.max(0, Math.trunc(center - step / 2 + 0.5));
    let end = Math.min(input, Math.trunc(center + step / 2 + 0.5));
    const inv = 1 / step;
    while (first < end && (first - center + 0.5) * inv <= -0.5) first++;
    while (end > first && (end - 1 - center + 0.5) * inv > 0.5) end--;
    return { first, end, weight: end > first ? Math.floor(0.5 + precision / (end - first)) : 0 };
  });
}
function axis(data, width, height, length, vertical) {
  if (length === (vertical ? height : width)) return data;
  const all = windows(vertical ? height : width, length);
  const columns = vertical ? width : length;
  const rows = vertical ? length : height;
  const output = Buffer.allocUnsafe(columns * rows * 3);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const { first, end, weight } = all[vertical ? y : x];
      let r = 0, g = 0, b = 0;
      for (let p = first; p < end; p++) {
        const i = (vertical ? p * width + x : y * width + p) * 3;
        r += data[i]; g += data[i + 1]; b += data[i + 2];
      }
      const i = (y * columns + x) * 3;
      output[i] = Math.min(255, Math.floor(0.5 + r * weight / precision));
      output[i + 1] = Math.min(255, Math.floor(0.5 + g * weight / precision));
      output[i + 2] = Math.min(255, Math.floor(0.5 + b * weight / precision));
    }
  }
  return output;
}
export function boxResize(data, width, height, outWidth, outHeight) {
  return axis(axis(data, width, height, outWidth, false), outWidth, height, outHeight, true);
}
