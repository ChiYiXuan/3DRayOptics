/*
 * Lens geometry & imaging tests: focal-length mode, explicit radii mode,
 * aspheric surfaces and aberration correction.
 *
 * Spot statistics come from the traced segments (power-weighted, ghost
 * branches excluded) instead of the detector, because a detector also records
 * weak Fresnel reflections that would swamp the focus measurement.
 */
import assert from 'node:assert/strict';
import { traceScene, lensGeometry } from '../src/engine.js';

let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

function obj(type, id, x, y, z, params = {}, rot = [0, 0, 0]) {
  return {
    id, type, name: id, x, y, z,
    rx: rot[0], ry: rot[1], rz: rot[2],
    visible: true, params,
  };
}

const near = (a, b, tol) => Math.abs(a - b) <= tol;

/** Power-weighted RMS spot radius of forward rays crossing the plane z. */
function spotAt(result, z) {
  const pts = [];
  for (const s of result.segments) {
    if (s.ghost) continue;
    if (Math.abs(s.bz - s.az) < 1e-7) continue;
    if ((s.az - z) * (s.bz - z) > 0) continue;
    const f = (z - s.az) / (s.bz - s.az);
    if (f < -1e-9 || f > 1 + 1e-9) continue;
    pts.push({ x: s.ax + (s.bx - s.ax) * f, y: s.ay + (s.by - s.ay) * f, w: s.intensity });
  }
  const W = pts.reduce((a, p) => a + p.w, 0) || 1;
  const mx = pts.reduce((a, p) => a + p.x * p.w, 0) / W;
  const my = pts.reduce((a, p) => a + p.y * p.w, 0) / W;
  const vx = pts.reduce((a, p) => a + p.w * (p.x - mx) ** 2, 0) / W;
  const vy = pts.reduce((a, p) => a + p.w * (p.y - my) ** 2, 0) / W;
  return { n: pts.length, rms: Math.sqrt(vx + vy), x: mx, y: my };
}

/** Parallel on-axis beam (6 cm clear aperture) arriving from −Z. */
function beamScene(lensType, params, width = 6) {
  return [
    obj('source-beam', 's', 0, 0, -15, {
      shape: 'disk', width, height: width, count: 17, divergence: 0,
      spectrum: 'mono', wavelength: 532, brightness: 1,
    }),
    obj(lensType, 'l', 0, 0, 0, params),
  ];
}

function focus(lensType, params, from, to, step = 0.1) {
  const r = traceScene(beamScene(lensType, params), { floorAbsorb: false });
  let best = { z: NaN, rms: Infinity };
  for (let z = from; z <= to + 1e-9; z += step) {
    const s = spotAt(r, z);
    if (s.n >= 30 && s.rms < best.rms) best = { z, rms: s.rms };
  }
  return best;
}

/** Rear focal distance from the rear vertex (thick-lens formula). */
function backFocus(g) {
  return g.focal * (1 - ((g.n - 1) * g.t) / (g.n * g.front.R));
}

console.log('\nLumen3D lens tests\n');

test('focal-length mode keeps its original symmetric biconvex geometry', () => {
  const params = { mode: 'focal', diameter: 10, focalLength: 14, n: 1.55, dispersion: 0 };
  const g = lensGeometry(obj('lens-spherical', 'l', 0, 0, 0, params));
  assert.ok(near(g.focal, 14, 1e-9), `focal ${g.focal}`);
  assert.ok(g.front.R > 0 && near(g.rear.R, -g.front.R, 1e-9));
  assert.ok(g.t > 0 && near(g.aperture, 5, 1e-9));
  const f = focus('lens-spherical', { ...params, diameter: 6 }, 10, 18);
  assert.ok(near(f.z, backFocus(g), 0.6), `focus ${f.z} vs BFD ${backFocus(g)}`);
  assert.ok(f.rms < 0.08, `rms ${f.rms}`);
});

test('radii mode follows the thick-lens maker formula', () => {
  const params = { mode: 'radii', diameter: 6, thickness: 2, R1: 20, R2: -20, n: 1.5, dispersion: 0 };
  const g = lensGeometry(obj('lens-spherical', 'l', 0, 0, 0, params));
  const expected = 1 / (0.5 * (1 / 20 - 1 / -20 + (0.5 * 2 * (1 / 20) * (1 / -20)) / 1.5));
  assert.ok(near(g.focal, expected, 1e-9), `${g.focal} vs ${expected}`);
  assert.ok(near(g.t, 2, 1e-9));
  const f = focus('lens-spherical', params, expected - 8, expected + 4);
  assert.ok(near(f.z, backFocus(g), 0.8), `focus ${f.z} vs BFD ${backFocus(g)}`);
  assert.ok(f.rms < 0.1, `rms ${f.rms}`);
});

test('radii mode sign convention: biconcave lens has negative power', () => {
  const g = lensGeometry(obj('lens-spherical', 'l', 0, 0, 0, {
    mode: 'radii', diameter: 6, thickness: 1.2, R1: -18, R2: 18, n: 1.5, dispersion: 0,
  }));
  assert.ok(g.focal < 0, `focal ${g.focal}`);
});

test('plane-plane lens has no power and does not deflect rays', () => {
  const params = { mode: 'radii', diameter: 6, thickness: 1, R1: 0, R2: 0, n: 1.6, dispersion: 0 };
  const g = lensGeometry(obj('lens-spherical', 'l', 0, 0, 0, params));
  assert.equal(g.focal, 0);
  const r = traceScene(beamScene('lens-spherical', params), { floorAbsorb: false });
  const last = [...r.segments].sort((a, b) => b.depth - a.depth)[0];
  assert.ok(Math.abs(Math.atan2(last.bx - last.ax, last.bz - last.az)) < 1e-6);
});

test('aperture is clamped when a radius is smaller than the requested half-width', () => {
  const g = lensGeometry(obj('lens-spherical', 'l', 0, 0, 0, {
    mode: 'radii', diameter: 10, thickness: 2, R1: 1, R2: -1, n: 1.5, dispersion: 0,
  }));
  assert.ok(g.aperture < 1, `aperture ${g.aperture}`);
});

test('asphere with k = 0 matches a spherical surface of the same radii', () => {
  const base = { diameter: 8, thickness: 2, R1: 20, R2: -20, n: 1.5, dispersion: 0 };
  const sphere = focus('lens-spherical', { ...base, mode: 'radii' }, 14, 30, 0.2);
  const asphere = focus('lens-aspheric', { ...base, conic: 0, a4: 0, a6: 0, a8: 0 }, 14, 30, 0.2);
  assert.ok(near(asphere.z, sphere.z, 0.25), `${asphere.z} vs ${sphere.z}`);
  assert.ok(near(asphere.rms, sphere.rms, 0.02), `${asphere.rms} vs ${sphere.rms}`);
});

test('a parabolic front (k = −1/n²) cuts the spherical aberration of a plano-convex lens', () => {
  const n = 1.5;
  const base = { diameter: 9, thickness: 3, R1: 10, R2: 0, n, dispersion: 0 };
  const sphere = focus('lens-aspheric', { ...base, conic: 0 }, 14, 26);
  const asphere = focus('lens-aspheric', { ...base, conic: -1 / (n * n) }, 14, 26);
  assert.ok(sphere.rms > 0.01, `spherical baseline ${sphere.rms}`);
  assert.ok(asphere.rms < sphere.rms * 0.5, `asphere ${asphere.rms} vs sphere ${sphere.rms}`);
});

test('aspheric polynomial terms steepen the sag', () => {
  const withA4 = lensGeometry(obj('lens-aspheric', 'l', 0, 0, 0, {
    diameter: 6, thickness: 2, R1: 10, conic: 0, a4: 0.002, a6: 0, a8: 0, R2: 0, n: 1.5, dispersion: 0,
  }));
  const plain = lensGeometry(obj('lens-aspheric', 'l', 0, 0, 0, {
    diameter: 6, thickness: 2, R1: 10, conic: 0, a4: 0, a6: 0, a8: 0, R2: 0, n: 1.5, dispersion: 0,
  }));
  assert.ok(withA4.front.sag(2) > plain.front.sag(2));
  assert.ok(withA4.front.sag(2) > withA4.front.sag(1));
});

test('aspheric lens traces finite, energy-conserving rays', () => {
  const r = traceScene(beamScene('lens-aspheric', {
    diameter: 8, thickness: 2.4, R1: 12, conic: -0.6, a4: 0, a6: 0, a8: 0,
    R2: -30, n: 1.52, dispersion: 0.006,
  }), { floorAbsorb: false });
  assert.ok(r.segments.length > 20);
  for (const s of r.segments) {
    assert.ok(Number.isFinite(s.ax) && Number.isFinite(s.bx) && Number.isFinite(s.intensity));
  }
  // The transmitted power should stay close to the incident power.
  const total = r.segments.filter(s => s.depth === 1 && !s.ghost).reduce((a, s) => a + s.intensity, 0);
  assert.ok(total > 0.9 && total < 1.05, `transmitted ${total}`);
});

test('degenerate parameters do not break the geometry', () => {
  const g = lensGeometry(obj('lens-spherical', 'l', 0, 0, 0, {
    mode: 'radii', diameter: 6, thickness: 0, R1: 0, R2: 0, n: 1, dispersion: 0,
  }));
  assert.ok(g.t > 0 && g.aperture > 0);
  assert.equal(g.focal, 0);
});

console.log(`\n${passed} lens tests passed.\n`);
