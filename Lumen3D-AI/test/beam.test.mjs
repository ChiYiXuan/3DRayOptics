/*
 * Beam & tracing correctness tests.
 * Every assertion compares the engine against a closed-form expectation:
 * direction cosines, Gaussian/geometric spot statistics, Snell, Fresnel,
 * grating equation and thin-lens imaging.
 */
import assert from 'node:assert/strict';
import { traceScene, sourceWavelengths, DEFAULT_SPECTRUM } from '../src/engine.js';

const DEG = Math.PI / 180;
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
const fmt = v => Number(v.toFixed(6));

function dir(s) {
  const x = s.bx - s.ax, y = s.by - s.ay, z = s.bz - s.az;
  const n = Math.hypot(x, y, z) || 1;
  return [x / n, y / n, z / n];
}

function rms(dh) {
  const mx = dh.sx / dh.power, my = dh.sy / dh.power;
  return Math.sqrt(
    Math.max(0, dh.sxx / dh.power - mx * mx) + Math.max(0, dh.syy / dh.power - my * my),
  );
}

/** Parallel beam of half-width 1.75 cm plus optional extra elements. */
function beamScene(extra = [], params = {}) {
  return traceScene([
    obj('source-beam', 's', 0, 0, 0, {
      shape: 'rect', width: 4, height: 4, count: 8, divergence: 0,
      spectrum: 'mono', wavelength: 532, brightness: 1, ...params,
    }),
    ...extra,
  ], { floorAbsorb: false });
}

const detector = (z, size = 40) => obj('detector', 'd', 0, 0, z, { width: size, height: size }, [0, 180, 0]);

console.log('\nLumen3D beam & tracing tests\n');

/* ------------------------------------------------------------------ sources */

test('parallel beam leaves the source exactly along +Z', () => {
  const rays = beamScene().segments.filter(s => s.depth === 0);
  assert.equal(rays.length, 64);
  for (const s of rays) {
    const d = dir(s);
    assert.ok(Math.hypot(d[0], d[1], 1 - d[2]) < 1e-9, `ray direction ${d}`);
  }
});

test('parallel beam keeps its aperture (8×8 over ±1.75 cm)', () => {
  const dh = beamScene([detector(20)]).detectorHits.get('d');
  assert.equal(dh.count, 64);
  for (const hit of dh.hits) {
    assert.ok(Math.abs(hit.x) <= 1.75 + 1e-9 && Math.abs(hit.y) <= 1.75 + 1e-9, `hit ${hit.x},${hit.y}`);
  }
});

test('uniform beam gives the discrete spot RMS and a centred centroid', () => {
  const dh = beamScene([detector(20)]).detectorHits.get('d');
  const expected = Math.sqrt(2 * (1 / 8) * [0.25, 0.75, 1.25, 1.75].reduce((a, v) => a + 2 * v * v, 0));
  assert.ok(near(rms(dh), expected, 1e-6), `rms ${rms(dh)} vs ${expected}`);
  assert.ok(Math.hypot(dh.sx / dh.power, dh.sy / dh.power) < 1e-9, 'centroid');
});

test('beam follows the element rotation (30° about Y)', () => {
  const r = traceScene([obj('source-beam', 's', 0, 0, 0, {
    shape: 'rect', width: 4, height: 4, count: 4, divergence: 0, spectrum: 'mono', brightness: 1,
  }, [0, 30, 0])], { floorAbsorb: false });
  const d = dir(r.segments[0]);
  assert.ok(Math.hypot(d[0] - 0.5, d[1], d[2] - Math.cos(30 * DEG)) < 1e-9, `dir ${d}`);
});

test('converging beam focuses where geometry says: z = (w/2)/tanθ', () => {
  const zf = 2 / Math.tan(20 * DEG);
  const dh = beamScene([detector(zf, 20)], { divergence: -20 }).detectorHits.get('d');
  assert.ok(Math.abs(zf - 5.494955) < 1e-3);
  assert.equal(dh.count, 64);
  assert.ok(rms(dh) < 1e-3, `focus rms ${rms(dh)}`);
});

test('diverging beam spreads linearly with distance', () => {
  const dh = beamScene([detector(10)], { divergence: 20 }).detectorHits.get('d');
  const expected = 1.75 + 10 * (1.75 / 2) * Math.tan(20 * DEG);
  const maxX = Math.max(...dh.hits.map(h => Math.abs(h.x)));
  assert.ok(near(maxX, expected, 1e-3), `max|x| ${maxX} vs ${expected}`);
});

test('circular aperture diverges radially even when width ≠ height', () => {
  const r = traceScene([obj('source-beam', 's', 0, 0, 0, {
    shape: 'disk', width: 8, height: 4, count: 40, divergence: 20,
    spectrum: 'mono', wavelength: 532, brightness: 1,
  })], { floorAbsorb: false });
  const rays = r.segments.filter(s => s.depth === 0);
  const angleOf = s => Math.acos(Math.min(1, dir(s)[2])) / DEG;
  const rim = rays.reduce((a, b) => (Math.hypot(b.ax, b.ay) > Math.hypot(a.ax, a.ay) ? b : a));
  const onX = rays.find(s => Math.abs(s.ay) < 0.05);
  const onY = rays.find(s => Math.abs(s.ax) < 0.05);
  assert.ok(near(angleOf(rim), 20, 1.2), `rim angle ${angleOf(rim)}`);
  assert.ok(near(angleOf(onX), angleOf(onY), 1.0), `x ${angleOf(onX)} vs y ${angleOf(onY)}`);
});

test('point source is isotropic (half the rays up, zero mean direction)', () => {
  const r = traceScene([obj('source-point', 's', 0, 0, 0, { count: 4000, brightness: 1 })], { floorAbsorb: false });
  const rays = r.segments.filter(s => s.depth === 0).map(dir);
  const up = rays.filter(d => d[2] > 0).length / rays.length;
  const mean = rays.reduce((a, d) => [a[0] + d[0], a[1] + d[1], a[2] + d[2]], [0, 0, 0]).map(v => v / rays.length);
  assert.ok(Math.abs(up - 0.5) < 0.02, `up fraction ${up}`);
  assert.ok(Math.hypot(...mean) < 0.01, `mean ${mean}`);
  for (const d of rays) assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-9);
});

test('cone source respects its half-angle', () => {
  const r = traceScene([obj('source-cone', 's', 0, 0, 0, { count: 400, angle: 30, brightness: 1 })], { floorAbsorb: false });
  const angles = r.segments.filter(s => s.depth === 0)
    .map(s => Math.acos(Math.min(1, dir(s)[2])) / DEG);
  assert.ok(Math.max(...angles) <= 30 + 1e-6, `max ${Math.max(...angles)}`);
  assert.ok(Math.max(...angles) > 29.5, 'outermost ring should approach the half-angle');
  assert.ok(Math.min(...angles) < 3, 'a ray should sit near the axis');
});

test('spectrum sampling: white 11-point grid, custom evenly spaced', () => {
  const white = sourceWavelengths({ type: 'source-beam', params: { spectrum: 'white' } });
  assert.deepEqual(white, DEFAULT_SPECTRUM);
  const custom = sourceWavelengths({
    type: 'source-beam',
    params: { spectrum: 'custom', wlStart: 400, wlEnd: 700, wlCount: 21 },
  });
  assert.equal(custom.length, 21);
  assert.ok(near(custom[1] - custom[0], 15, 1e-9));
  assert.equal(custom[0], 400);
  assert.equal(custom[20], 700);
});

test('source power is conserved: N rays carry exactly `brightness`', () => {
  const mono = beamScene([detector(20)], { brightness: 0.4 }).detectorHits.get('d');
  assert.ok(near(mono.power, 0.4, 1e-12), `power ${mono.power}`);
  const white = traceScene([
    obj('source-beam', 's', 0, 0, 0, {
      shape: 'rect', width: 4, height: 4, count: 8, divergence: 0,
      spectrum: 'white', brightness: 1,
    }),
    detector(20),
  ], { floorAbsorb: false }).detectorHits.get('d');
  assert.ok(near(white.power, 1, 1e-12), `white power ${white.power}`);
  const perRay = white.power / white.count;
  assert.ok(near(perRay, 1 / (64 * DEFAULT_SPECTRUM.length), 1e-15), 'each wavelength split evenly');
});

test('rays travel in straight lines in free space', () => {
  const segs = beamScene([detector(12)]).segments;
  for (const s of segs) {
    const d = dir(s);
    assert.ok(Math.hypot(d[0], d[1], 1 - d[2]) < 1e-9);
  }
});

/* ------------------------------------------------------------------ tracing */

test('dense spectra are capped for the interactive view and still reach the detector', () => {
  const scene = cap => traceScene([
    obj('source-beam', 's', 0, 0, -18, {
      shape: 'rect', width: 4, height: 4, count: 7, divergence: 0,
      spectrum: 'custom', wlStart: 400, wlEnd: 700, wlCount: 1025, brightness: 0.8,
    }),
    obj('lens-spherical', 'l', 0, 0, 0, {
      mode: 'focal', diameter: 8, focalLength: 20, n: 1.55, dispersion: 0.008,
    }),
    detector(22, 14),
  ], { maxRays: 90000, maxSegments: 200000, wavelengthCap: cap });

  const capped = scene(64);
  assert.ok(capped.stats.wavelengthCapped, 'cap should be reported');
  assert.equal(capped.stats.truncated, false, 'capped trace must finish');
  assert.ok(capped.detectorHits.get('d')?.count > 0, 'light must reach the detector');

  // Without a cap the same scene exhausts the ray budget mid-beam.
  const uncapped = scene(Infinity);
  assert.equal(uncapped.stats.wavelengthCapped, false);
  assert.ok(uncapped.stats.truncated, 'uncapped trace is expected to truncate');
});

test('Snell: 40° into n=1.5 refracts to asin(sin40/1.5)', () => {
  const r = traceScene([
    obj('source-ray', 's', 0, 0, -6, { wavelength: 532, brightness: 1 }, [0, 40, 0]),
    obj('glass-plane', 'g', 0, 0, 0, { width: 40, height: 40, thickness: 2, n: 1.5, dispersion: 0 }),
  ], { floorAbsorb: false });
  const inside = r.segments.find(s => s.objectId === 'g' && s.depth >= 1);
  const angle = Math.acos(Math.abs(dir(inside)[2])) / DEG;
  const expected = Math.asin(Math.sin(40 * DEG) / 1.5) / DEG;
  assert.ok(near(angle, expected, 0.02), `${angle} vs ${expected}`);
});

test('Snell: a plane parallel slab emits a parallel beam', () => {
  const r = traceScene([
    obj('source-ray', 's', 0, 0, -6, { wavelength: 532, brightness: 1 }, [0, 40, 0]),
    obj('glass-plane', 'g', 0, 0, 0, { width: 40, height: 40, thickness: 2, n: 1.5, dispersion: 0 }),
  ], { floorAbsorb: false });
  const last = dir(r.segments[r.segments.length - 1]);
  assert.ok(near(Math.acos(Math.min(1, last[2])) / DEG, 40, 0.05));
});

test('Fresnel: normal incidence on n=1.5 gives R=4%, T=96%', () => {
  const r = traceScene([
    obj('source-ray', 's', 0, 0, -6, { wavelength: 532, brightness: 1 }),
    obj('glass-plane', 'g', 0, 0, 0, { width: 40, height: 40, thickness: 2, n: 1.5, dispersion: 0 }),
  ], { floorAbsorb: false });
  const refl = r.segments.find(s => dir(s)[2] < -0.9);
  const trans = r.segments.find(s => s.depth >= 1 && dir(s)[2] > 0.9);
  assert.ok(near(refl.intensity, 0.04, 2e-3), `R ${refl.intensity}`);
  assert.ok(near(trans.intensity, 0.96, 2e-3), `T ${trans.intensity}`);
});

test('beam splitter conserves power (T + R = 1)', () => {
  const r = traceScene([
    obj('source-ray', 's', 0, 0, -6, { wavelength: 532, brightness: 1 }, [0, 30, 0]),
    obj('splitter', 'b', 0, 0, 0, { width: 20, height: 20, transmission: 0.7, dichroic: false }),
  ], { floorAbsorb: false });
  const out = r.segments.filter(s => s.depth >= 1);
  const total = out.reduce((a, s) => a + s.intensity, 0);
  assert.ok(near(total, 1, 1e-9), `total ${total}`);
});

test('ideal lens images a parallel beam onto its focal point', () => {
  const r = traceScene([
    obj('source-beam', 's', 0, 0, -10, {
      shape: 'rect', width: 4, height: 4, count: 8, divergence: 0, spectrum: 'mono', brightness: 1,
    }),
    obj('lens-ideal', 'l', 0, 0, 0, { width: 8, height: 8, focalLength: 10 }),
    detector(10, 4),
  ], { floorAbsorb: false });
  const dh = r.detectorHits.get('d');
  assert.equal(dh.count, 64);
  assert.ok(rms(dh) < 1e-3, `rms ${rms(dh)}`);
});

test('grating: 600 lines/mm at 532 nm deflects ±1 order by 18.61°', () => {
  const r = traceScene([
    obj('source-ray', 's', 0, 0, -6, { wavelength: 532, brightness: 1 }),
    obj('grating', 'g', 0, 0, 0, {
      width: 20, height: 20, lineDensity: 600, orderCount: 1, mode: 'transmission', efficiency: 1,
    }),
  ], { floorAbsorb: false });
  const expected = Math.asin(532 * 600e-6) / DEG;
  const angles = r.segments.filter(s => s.depth >= 1)
    .map(s => Math.acos(Math.min(1, dir(s)[2])) / DEG)
    .filter(a => a > 1)
    .sort((a, b) => a - b);
  assert.ok(angles.length >= 2, `orders ${angles}`);
  assert.ok(near(angles[0], expected, 0.02), `${angles[0]} vs ${expected}`);
  assert.ok(near(angles[angles.length - 1], expected, 0.02));
  assert.equal(fmt(expected), 18.614551);
});

console.log(`\n${passed} beam/tracing tests passed.\n`);
