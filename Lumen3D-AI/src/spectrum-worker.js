/*
 * Lumen3D spectral-scan worker.
 * Runs the high-density probe trace off the UI thread and returns only the
 * histogram plus counters, avoiding a large structured-clone of ray segments.
 */
import { traceScene } from './engine.js';

self.onmessage = (event) => {
  const { taskId, objects, detectorId, options, start, end, samples } = event.data;
  const t0 = performance.now();
  try {
    const result = traceScene(objects, options);
    const dh = result.detectorHits.get(detectorId);
    const bins = new Float64Array(samples);
    let storedHits = 0;
    if (dh?.hits) {
      const span = Math.max(1e-9, end - start);
      for (const hit of dh.hits) {
        let idx = Math.floor((hit.wl - start) / span * samples);
        if (idx < 0) idx = 0;
        if (idx >= samples) idx = samples - 1;
        bins[idx] += hit.intensity;
      }
      storedHits = dh.hits.length;
    }
    self.postMessage({
      taskId,
      ok: true,
      bins: Array.from(bins),
      hitCount: dh?.count || 0,
      storedHits,
      stats: result.stats,
      elapsedMs: performance.now() - t0,
    });
  } catch (err) {
    self.postMessage({
      taskId,
      ok: false,
      error: err?.message || String(err),
      elapsedMs: performance.now() - t0,
    });
  }
};
