import assert from 'node:assert/strict';
import {
  traceScene, wavelengthToRGB, cauchyN, lensGeometry, DEFAULT_SPECTRUM,
  parseWavelengthList, sourceWavelengths,
} from '../src/engine.js';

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

function dir(segment) {
  const x = segment.bx - segment.ax;
  const y = segment.by - segment.ay;
  const z = segment.bz - segment.az;
  const n = Math.hypot(x, y, z) || 1;
  return [x / n, y / n, z / n];
}
function angleFromZ(segment) {
  return Math.acos(Math.max(-1, Math.min(1, dir(segment)[2]))) * 180 / Math.PI;
}

console.log('\nLumen3D engine tests\n');

test('custom wavelength list parses, dedupes, sorts and clamps', () => {
  assert.deepEqual(parseWavelengthList('450, 532 633;600，450'), [450, 532, 600, 633]);
  assert.deepEqual(parseWavelengthList(''), [532]);
  assert.deepEqual(parseWavelengthList('5, 200000'), [10, 100000]);
  assert.deepEqual(parseWavelengthList('abc 532'), [532]);
  assert.deepEqual(
    sourceWavelengths({ type: 'source-beam', params: { spectrum: 'list', wlList: '400, 700' } }),
    [400, 700],
  );
  // The list drives the seed count: 3 wavelengths × 4 spatial samples.
  const r = traceScene([{
    id: 's', type: 'source-beam', name: 's', x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, visible: true,
    params: {
      shape: 'rect', width: 2, height: 2, count: 2, divergence: 0,
      spectrum: 'list', wlList: '450, 532, 633', brightness: 1,
    },
  }], { floorAbsorb: false });
  assert.equal(r.stats.launched, 12);
});

test('wavelength conversion stays in range and is chromatic', () => {
  const red = wavelengthToRGB(650);
  const blue = wavelengthToRGB(450);
  assert.ok(red.every(v => v >= 0 && v <= 1));
  assert.ok(blue.every(v => v >= 0 && v <= 1));
  assert.ok(red[0] > red[2]);
  assert.ok(blue[2] > blue[0]);
  assert.equal(DEFAULT_SPECTRUM.length, 11);
});

test('custom wavelength ranges and broadband sources produce the requested samples', () => {
  const custom = traceScene([
    obj('source-beam', 's', 0, 0, 0, {
      shape: 'rect', width: 2, height: 2, count: 2, divergence: 0,
      spectrum: 'custom', wlStart: 400, wlEnd: 700, wlCount: 11, brightness: 1,
    }),
  ], { floorAbsorb: false });
  assert.equal(custom.stats.launched, 44);
  const broad = traceScene([
    obj('source-broadband', 's', 0, 0, 0, {
      shape: 'rect', width: 2, height: 2, count: 2, divergence: 0,
      wlStart: 500, wlEnd: 600, wlCount: 5, brightness: 1,
    }),
  ], { floorAbsorb: false });
  assert.equal(broad.stats.launched, 20);
  assert.ok(broad.segments.every(s => s.wavelength >= 500 && s.wavelength <= 600));
});

test('broadband beam can be measured on a single-sided detector', () => {
  const result = traceScene([
    obj('source-broadband', 's', 0, 0, -10, {
      shape: 'rect', width: 2, height: 2, count: 4, divergence: 0,
      wlStart: 450, wlEnd: 650, wlCount: 9, brightness: 1,
    }),
    obj('detector', 'd', 0, 0, 0, { width: 8, height: 8 }, [0, 180, 0]),
  ], { floorAbsorb: false });
  const dh = result.detectorHits.get('d');
  assert.ok(dh && dh.count > 0);
  assert.equal(dh.minWavelength, 450);
  assert.equal(dh.maxWavelength, 650);
});

test('Cauchy dispersion increases refractive index toward blue', () => {
  assert.ok(cauchyN(1.52, 0.01, 450) > cauchyN(1.52, 0.01, 650));
});

test('plane mirror reflects a reverse ray', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 0, 10, { wavelength: 532, brightness: 1 }, [180, 0, 0]),
    obj('mirror-plane', 'm', 0, 0, 0, { width: 10, height: 10, reflectivity: 1 }),
  ], { floorAbsorb: false });
  assert.equal(result.segments.length, 2);
  assert.ok(dir(result.segments[1])[2] > 0.99);
  assert.ok(Math.abs(result.segments[1].intensity - 1) < 1e-9);
});

test('beam splitter conserves energy between transmission and reflection', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 0, -10, { wavelength: 532, brightness: 1 }),
    obj('splitter', 'b', 0, 0, 0, { width: 10, height: 10, transmission: 0.35 }, [45, 0, 0]),
  ], { floorAbsorb: false });
  const outgoing = result.segments.filter(s => s.objectId === null);
  assert.equal(outgoing.length, 2);
  assert.ok(Math.abs(outgoing.reduce((sum, s) => sum + s.intensity, 0) - 1) < 1e-9);
  assert.ok(outgoing.some(s => Math.abs(dir(s)[1] - 1) < 0.01));
  assert.ok(outgoing.some(s => Math.abs(dir(s)[2] - 1) < 0.01));
});

test('plane glass produces a parallel exit ray', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 0, -10, { wavelength: 550, brightness: 1 }, [0, 22, 0]),
    obj('glass-plane', 'g', 0, 0, 0, {
      width: 14, height: 14, thickness: 2, n: 1.5, dispersion: 0,
    }),
  ], { floorAbsorb: false });
  const outgoing = result.segments.filter(s => s.objectId === null && s.depth >= 2);
  assert.ok(outgoing.length >= 1);
  const best = outgoing.reduce((a, b) => (a.intensity > b.intensity ? a : b));
  const inDir = [Math.sin(22 * Math.PI / 180), 0, Math.cos(22 * Math.PI / 180)];
  const outDir = dir(best);
  assert.ok(Math.abs(outDir[0] - inDir[0]) < 0.015);
  assert.ok(Math.abs(outDir[2] - inDir[2]) < 0.015);
});

test('spherical lens focuses a collimated beam near its focal length', () => {
  const result = traceScene([
    obj('source-beam', 's', 0, 0, -10, {
      shape: 'rect', width: 4, height: 4, count: 5, divergence: 0,
      spectrum: 'mono', wavelength: 532, brightness: 1,
    }),
    obj('lens-spherical', 'l', 0, 0, 0, {
      diameter: 8, focalLength: 10, n: 1.55, dispersion: 0,
    }),
    obj('detector', 'd', 0, 0, 10, { width: 4, height: 4 }, [0, 180, 0]),
  ], { floorAbsorb: false });
  const dh = result.detectorHits.get('d');
  assert.ok(dh && dh.count >= 25);
  assert.ok(Math.hypot(dh.rmsX, dh.rmsY) < 0.1);
});

test('ball lens forms a finite spot', () => {
  const result = traceScene([
    obj('source-beam', 's', 0, 0, -10, {
      shape: 'rect', width: 3, height: 3, count: 5, divergence: 0,
      spectrum: 'mono', wavelength: 550, brightness: 1,
    }),
    obj('glass-ball', 'b', 0, 0, 0, { diameter: 7, n: 1.6, dispersion: 0 }),
    obj('detector', 'd', 0, 0, 4.5, { width: 5, height: 5 }, [0, 180, 0]),
  ], { floorAbsorb: false });
  const dh = result.detectorHits.get('d');
  assert.ok(dh && dh.count > 10);
  assert.ok(Math.hypot(dh.rmsX, dh.rmsY) < 0.2);
});

test('spherical mirror reflects a parallel beam toward the focus', () => {
  const result = traceScene([
    obj('source-beam', 's', 0, 0, 18, {
      shape: 'rect', width: 4, height: 4, count: 5, divergence: 0,
      spectrum: 'mono', wavelength: 550, brightness: 1,
    }, [180, 0, 0]),
    obj('mirror-spherical', 'm', 0, 0, 0, { diameter: 14, focalLength: 8, reflectivity: 1 }),
  ], { floorAbsorb: false });
  const reflected = result.segments.filter(s => s.objectId === null && s.depth === 1);
  assert.ok(reflected.length >= 20);
  const atFocus = reflected.map(s => {
    const d = dir(s);
    const t = (8 - s.az) / d[2];
    return [s.ax + d[0] * t, s.ay + d[1] * t];
  });
  const rms = Math.sqrt(atFocus.reduce((sum, [x, y]) => sum + x * x + y * y, 0) / atFocus.length);
  assert.ok(rms < 0.3, `focus RMS ${rms}`);
});

test('parabolic mirror reflects a parallel beam toward the focus', () => {
  const result = traceScene([
    obj('source-beam', 's', 0, 0, 18, {
      shape: 'rect', width: 4, height: 4, count: 5, divergence: 0,
      spectrum: 'mono', wavelength: 550, brightness: 1,
    }, [180, 0, 0]),
    obj('mirror-parabolic', 'm', 0, 0, 0, { diameter: 14, focalLength: 8, reflectivity: 1 }),
  ], { floorAbsorb: false });
  const reflected = result.segments.filter(s => s.objectId === null && s.depth === 1);
  assert.ok(reflected.length >= 20);
  const atFocus = reflected.map(s => {
    const d = dir(s);
    const t = (8 - s.az) / d[2];
    return [s.ax + d[0] * t, s.ay + d[1] * t];
  });
  const rms = Math.sqrt(atFocus.reduce((sum, [x, y]) => sum + x * x + y * y, 0) / atFocus.length);
  assert.ok(rms < 0.2, `focus RMS ${rms}`);
});

test('aperture blocks outside the hole and passes the center', () => {
  const blocked = traceScene([
    obj('source-ray', 's', 4, 0, -10, { wavelength: 532, brightness: 1 }),
    obj('aperture', 'a', 0, 0, 0, { width: 12, height: 10, holeDiameter: 2 }),
  ], { floorAbsorb: false });
  assert.equal(blocked.segments.length, 1);
  assert.equal(blocked.segments[0].objectId, 'a');
  const passed = traceScene([
    obj('source-ray', 's', 0, 0, -10, { wavelength: 532, brightness: 1 }),
    obj('aperture', 'a', 0, 0, 0, { width: 12, height: 10, holeDiameter: 2 }),
  ], { floorAbsorb: false });
  assert.equal(passed.segments.length, 1);
  assert.equal(passed.segments[0].objectId, null);
});

test('rectangular aperture passes the hole and absorbs the frame', () => {
  const frame = { width: 10, height: 8, holeWidth: 4, holeHeight: 2 };
  const through = traceScene([
    obj('source-ray', 's', 1.5, 0.8, -6, { wavelength: 532, brightness: 1 }),
    obj('aperture-rect', 'a', 0, 0, 0, frame),
  ], { floorAbsorb: false });
  assert.equal(through.segments.length, 1);
  assert.equal(through.segments[0].objectId, null, 'inside the hole the ray continues');
  assert.ok(through.segments[0].bz > 1000, 'ray keeps travelling');

  const blocked = traceScene([
    obj('source-ray', 's', 3.5, 0, -6, { wavelength: 532, brightness: 1 }),
    obj('aperture-rect', 'a', 0, 0, 0, frame),
  ], { floorAbsorb: false });
  assert.equal(blocked.segments.length, 1);
  assert.equal(blocked.segments[0].objectId, 'a', 'the frame absorbs the ray');
  assert.ok(Math.abs(blocked.segments[0].bz) < 1e-6, 'ray stops at the plate');
});

test('grating obeys the first-order grating equation', () => {
  const lineDensity = 500; // lines / mm
  const wavelength = 600; // nm
  const result = traceScene([
    obj('source-ray', 's', 0, 0, -10, { wavelength, brightness: 1 }),
    obj('grating', 'g', 0, 0, 0, {
      width: 12, height: 10, lineDensity, orderCount: 1,
      mode: 'transmission', efficiency: 1,
    }),
  ], { floorAbsorb: false });
  const out = result.segments.filter(s => s.objectId === null && s.depth === 1);
  const angles = out.map(angleFromZ).sort((a, b) => a - b);
  const expected = Math.asin(wavelength * lineDensity / 1e6) * 180 / Math.PI;
  assert.ok(angles.some(a => Math.abs(a - expected) < 0.35), `${angles} vs ${expected}`);
  assert.ok(angles.some(a => a < 0.05));
});

test('prism disperses different wavelengths by different angles', () => {
  function trace(wavelength) {
    const result = traceScene([
      obj('source-ray', 's', 0, 0, -14, { wavelength, brightness: 1 }),
      obj('prism', 'p', 0, 0, 0, {
        size: 9, height: 8, apexAngle: 40, n: 1.58, dispersion: 0.035,
      }, [0, 180, 0]),
    ], { floorAbsorb: false });
    const out = result.segments.filter(s => s.objectId === null).sort((a, b) => b.intensity - a.intensity);
    return out[0];
  }
  const red = trace(650);
  const blue = trace(430);
  assert.ok(red && blue);
  const redAngle = Math.atan2(dir(red)[0], dir(red)[2]) * 180 / Math.PI;
  const blueAngle = Math.atan2(dir(blue)[0], dir(blue)[2]) * 180 / Math.PI;
  assert.ok(Math.abs(redAngle - blueAngle) > 1.0, `${blueAngle} / ${redAngle}`);
});

test('custom formula surface reflects and clamps bad formulas', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 0, 8, { wavelength: 532, brightness: 1 }, [180, 0, 0]),
    obj('custom-mirror', 'c', 0, 0, 0, {
      width: 8, height: 8, formula: '0.02*(x*x+y*y)', reflectivity: 1, detail: 20,
    }),
  ], { floorAbsorb: false });
  assert.ok(result.segments.length >= 2);
  const bad = traceScene([
    obj('source-ray', 's', 0, 0, 8, { wavelength: 532, brightness: 1 }, [180, 0, 0]),
    obj('custom-mirror', 'c', 0, 0, 0, {
      width: 8, height: 8, formula: 'alert(1)', reflectivity: 1, detail: 20,
    }),
  ], { floorAbsorb: false });
  assert.equal(bad.segments.length, 1);
});

test('freeform glass with a flat formula behaves like a parallel plate', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 0, -10, { wavelength: 550, brightness: 1 }, [0, 20, 0]),
    obj('custom-glass', 'g', 0, 0, 0, {
      width: 14, height: 12, thickness: 2, formula: '0',
      n: 1.5, dispersion: 0, detail: 12,
    }),
  ], { floorAbsorb: false });
  const out = result.segments.filter(s => s.objectId === null && s.depth >= 2)
    .sort((a, b) => b.intensity - a.intensity)[0];
  assert.ok(out, 'expected an exit ray');
  const inDir = [Math.sin(20 * Math.PI / 180), 0, Math.cos(20 * Math.PI / 180)];
  const outDir = dir(out);
  assert.ok(Math.abs(outDir[0] - inDir[0]) < 0.02);
  assert.ok(Math.abs(outDir[2] - inDir[2]) < 0.02);
});

test('GRIN rod bends rays without runaway tracing', () => {
  const result = traceScene([
    obj('source-ray', 's', 2, 0, -10, { wavelength: 550, brightness: 1 }),
    obj('glass-grin', 'g', 0, 0, 0, {
      diameter: 6, length: 10, n: 1.62, deltaN: 0.08, dispersion: 0,
    }),
  ], { floorAbsorb: false, maxSegments: 4000 });
  assert.ok(result.segments.length > 3);
  assert.ok(result.segments.length < 200);
});

test('ideal lens and ideal mirror run and conserve unit directions', () => {
  const result = traceScene([
    obj('source-beam', 's', 0, 0, -8, {
      shape: 'rect', width: 5, height: 5, count: 4, divergence: 0,
      spectrum: 'mono', wavelength: 532, brightness: 1,
    }),
    obj('lens-ideal', 'l', 0, 0, 0, { width: 8, height: 8, focalLength: 8 }),
    obj('mirror-ideal', 'm', 0, 0, 14, { width: 8, height: 8, focalLength: 8, reflectivity: 1 }),
  ], { floorAbsorb: false });
  assert.ok(result.segments.length > 10);
  for (const s of result.segments) {
    const d = dir(s);
    assert.ok(Number.isFinite(d[0] + d[1] + d[2]));
  }
});

test('all light sources emit normalized power', () => {
  const sources = [
    ['source-ray', { wavelength: 532, brightness: 0.8, length: 2 }],
    ['source-beam', { shape: 'disk', width: 5, height: 5, count: 4, divergence: 0, spectrum: 'mono', wavelength: 532, brightness: 0.8 }],
    ['source-point', { count: 30, spectrum: 'mono', wavelength: 532, brightness: 0.8 }],
    ['source-cone', { angle: 25, count: 24, spectrum: 'mono', wavelength: 532, brightness: 0.8 }],
  ];
  for (const [type, params] of sources) {
    const result = traceScene([obj(type, 's', 0, 4, 0, params)], { floorAbsorb: false });
    assert.ok(result.stats.launched >= 1);
    assert.ok(result.segments.length >= 1);
    assert.ok(result.segments.every(s => s.intensity > 0 && s.intensity <= 1));
  }
});

test('detector is single-sided: only the local +Z face detects', () => {
  const front = traceScene([
    obj('source-ray', 's', 0, 0, -10, { wavelength: 532, brightness: 1 }),
    obj('detector', 'd', 0, 0, 0, { width: 8, height: 8 }, [0, 180, 0]),
  ], { floorAbsorb: false });
  assert.equal(front.detectorHits.get('d')?.count, 1);
  const back = traceScene([
    obj('source-ray', 's', 0, 0, 10, { wavelength: 532, brightness: 1 }, [180, 0, 0]),
    obj('detector', 'd', 0, 0, 0, { width: 8, height: 8 }, [0, 180, 0]),
  ], { floorAbsorb: false });
  assert.equal(back.detectorHits.get('d'), undefined);
});

test('high diffraction orders remain represented in the traced output', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 0, -10, { wavelength: 550, brightness: 1 }),
    obj('grating', 'g', 0, 0, 0, {
      width: 10, height: 10, lineDensity: 300, orderCount: 5,
      mode: 'transmission', efficiency: 0.9,
    }),
  ], { floorAbsorb: false });
  const orders = result.segments.filter(s => s.objectId === null && s.depth === 1);
  assert.ok(orders.length >= 9, `expected several orders, got ${orders.length}`);
  const weak = orders.filter(s => s.intensity < s.baseIntensity * 0.065);
  assert.ok(weak.length >= 2, 'expected higher orders below the old display cutoff');
  assert.ok(orders.every(s => s.important === true), 'all grating orders must be flagged for display');
});

test('UV / IR wavelengths still produce visible ray colors', () => {
  const uv = wavelengthToRGB(250);
  const ir = wavelengthToRGB(1600);
  assert.ok(uv.some(v => v > 0.02));
  assert.ok(ir.some(v => v > 0.02));
});

test('zero-power ideal lens passes rays without bending', () => {
  const result = traceScene([
    obj('source-ray', 's', 2, 0, -10, { wavelength: 550, brightness: 1 }),
    obj('lens-ideal', 'l', 0, 0, 0, { width: 20, height: 20, focalLength: 0 }),
  ], { floorAbsorb: false });
  const out = result.segments[0];
  assert.ok(Math.abs(dir(out)[0]) < 1e-9);
  assert.ok(Math.abs(dir(out)[2] - 1) < 1e-9);
});

test('expanded extreme parameters trace finite geometry', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 5, -20, { wavelength: 550, brightness: 1 }),
    obj('lens-spherical', 'l', 0, 5, 0, {
      diameter: 400, focalLength: 100000, n: 10, dispersion: 2,
    }),
    obj('grating', 'g', 0, 5, 30, {
      width: 500, height: 400, lineDensity: 20000, orderCount: 32,
      mode: 'transmission', efficiency: 1,
    }),
    obj('detector', 'd', 0, 5, 60, { width: 500, height: 400 }, [0, 180, 0]),
  ], { floorAbsorb: false, maxSegments: 5000 });
  assert.ok(result.segments.length > 0);
  for (const s of result.segments) {
    assert.ok([s.ax, s.ay, s.az, s.bx, s.by, s.bz].every(Number.isFinite));
  }
});

test('seed budget thins spatial samples without dropping the spectrum', () => {
  const result = traceScene([
    obj('source-beam', 's', 0, 0, -10, {
      shape: 'rect', width: 10, height: 10, count: 128, divergence: 0,
      spectrum: 'custom', wlStart: 400, wlEnd: 700, wlCount: 100, brightness: 1,
    }),
  ], {
    floorAbsorb: false,
    maxRays: 500,
    maxSegments: 1000,
    seedBudget: 6000,
  });
  assert.equal(result.stats.seedLimited, true);
  assert.ok(result.stats.launched <= 6000);
  const wavelengths = new Set(result.segments.map(s => s.wavelength));
  assert.ok(wavelengths.size >= 90, `expected most wavelengths, got ${wavelengths.size}`);
});

test('floor absorption stops downward rays at the optical table', () => {
  const result = traceScene([
    obj('source-ray', 's', 0, 4, 0, { wavelength: 532, brightness: 1 }, [90, 0, 0]),
  ], { floorAbsorb: true });
  assert.equal(result.segments.length, 1);
  assert.ok(Math.abs(result.segments[0].by) < 1e-6);
});

console.log(`\n${passed} tests passed.\n`);
