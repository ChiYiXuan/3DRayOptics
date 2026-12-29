/*
 * Lumen3D parameter-scan worker.
 * Runs one short trace per sweep step off the UI thread and returns compact
 * detector metrics; the scene itself is never mutated by the sweep.
 */
import { traceScene } from './engine.js';

self.onmessage = (event) => {
  const { taskId, variants, detectorId, options } = event.data;
  const t0 = performance.now();
  try {
    const results = [];
    for (let i = 0; i < variants.length; i++) {
      const variant = variants[i];
      const result = traceScene(variant.objects, options);
      const dh = result.detectorHits.get(detectorId);
      results.push({
        value: variant.value,
        hits: dh?.count || 0,
        displayCount: dh?.displayCount || 0,
        power: dh?.power || 0,
        meanX: dh?.meanX || 0,
        meanY: dh?.meanY || 0,
        rmsX: dh?.rmsX || 0,
        rmsY: dh?.rmsY || 0,
        truncated: !!result.stats?.truncated,
        seedLimited: !!result.stats?.seedLimited,
      });
      self.postMessage({ taskId, type: 'progress', done: i + 1, total: variants.length });
    }
    self.postMessage({
      taskId,
      ok: true,
      type: 'done',
      results,
      elapsedMs: performance.now() - t0,
    });
  } catch (err) {
    self.postMessage({
      taskId,
      ok: false,
      type: 'error',
      error: err?.message || String(err),
      elapsedMs: performance.now() - t0,
    });
  }
};
