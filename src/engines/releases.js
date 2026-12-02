import { join } from 'node:path';
import { matrix } from '../config.js';

export const noiseName = noise => noise === -1 ? 'conservative' : noise === 0 ? 'no-denoise' : `denoise${noise}x`;
const pair = stem => [`${stem}.param`, `${stem}.bin`];
export const releases = {
  realesrgan: {
    version: '20220424', exe: 'realesrgan-ncnn-vulkan.exe',
    url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip',
    sha256: 'abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d',
    archiveRoot: '', integratedTile: 64,
    models: pair(join('models', 'realesrgan-x4plus-anime')),
    args: () => ['-m', 'models', '-n', 'realesrgan-x4plus-anime', '-s', '4'],
  },
  realcugan: {
    version: '20220728', exe: 'realcugan-ncnn-vulkan.exe',
    url: 'https://github.com/nihui/realcugan-ncnn-vulkan/releases/download/20220728/realcugan-ncnn-vulkan-20220728-windows.zip',
    sha256: 'c6e08d46c11704b1e3a1ada9ddd591cb5005f52f132136c8633ba25def400e01',
    archiveRoot: 'realcugan-ncnn-vulkan-20220728-windows', integratedTile: 128,
    models: Object.entries(matrix).flatMap(([model, scales]) => Object.entries(scales).flatMap(([scale, levels]) =>
      levels.flatMap(noise => pair(join(model, `up${scale}x-${noiseName(noise)}`))))),
    args: ({ model = 'models-pro', scale = 2, noise = -1, syncgap = 3 }) => ['-m', model, '-s', String(scale), '-n', String(noise), '-c', String(syncgap)],
  },
  animeseg: {
    kind: 'file',
    version: 'isnetis',
    file: 'isnetis.onnx',
    url: 'https://huggingface.co/skytnt/anime-seg/resolve/main/isnetis.onnx',
    sha256: 'f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99',
    maxBytes: 220_000_000,
  },
};
