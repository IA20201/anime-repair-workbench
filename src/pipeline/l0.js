import { Worker } from 'node:worker_threads';
import { abortError } from '../engines/process.js';

export async function smoothInWorker(data, width, height, lambda, { signal, progress } = {}) {
  signal?.throwIfAborted();
  if (lambda === 0) return data;
  const input = Uint8Array.from(data);
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const cancel = () => Atomics.store(flag, 0, 1);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await new Promise((resolve, reject) => {
      let output, fault;
      const worker = new Worker(new URL('./l0-worker.js', import.meta.url), {
        execArgv: [],
        workerData: { data: input, width, height, lambda, flag: flag.buffer }, transferList: [input.buffer],
      });
      worker.on('message', ({ result, error, iteration, total }) => {
        if (result) output = result;
        else if (error) fault = new Error(error);
        else progress?.(iteration, total);
      });
      worker.on('error', error => { fault = error; });
      worker.once('exit', code => {
        if (signal?.aborted) reject(abortError());
        else if (fault || code || !output) reject(fault || new Error(`L0 Worker 退出（${code}）`));
        else resolve(Buffer.from(output.buffer));
      });
    });
  } finally { signal?.removeEventListener('abort', cancel); }
}
