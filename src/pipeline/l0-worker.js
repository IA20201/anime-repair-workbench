import { parentPort, workerData } from 'node:worker_threads';
import { smooth } from './l0-core.js';

const { data, width, height, lambda, flag } = workerData;
const cancelled = new Int32Array(flag);
try {
  const result = smooth(data, width, height, lambda, () => {
    if (Atomics.load(cancelled, 0)) throw new Error('cancelled');
  }, (iteration, total) => parentPort.postMessage({ iteration, total }));
  parentPort.postMessage({ result }, [result.buffer]);
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
