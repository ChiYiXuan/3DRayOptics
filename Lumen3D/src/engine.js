/*
 * Lumen3D ray-tracing engine
 * ----------------------------------------------------------------------------
 * A compact, dependency-light 3D sequential ray tracer. Optical elements are
 * represented analytically in their own local frame (surface normal +Z), then
 * transformed into world space. The engine supports reflection, Fresnel
 * refraction, dispersion, ideal thin elements, diffraction gratings, GRIN rods
 * and numerical formula surfaces.
 */
import { Matrix4, Quaternion, Vector3, Euler, MathUtils } from 'three';

const EPS = 1e-6;
const MAX_DISTANCE = 5000;
export const WAVELENGTH_MIN = 10;
export const WAVELENGTH_MAX = 100000;
export const MAX_SPECTRUM_SAMPLES = 4096;
export const MAX_SEEDS_PER_SOURCE = 120000;
export const DEFAULT_SPECTRUM = [380, 420, 460, 500, 540, 580, 620, 660, 700, 740, 780];
export const WHITE_SPECTRUM_5 = [445, 495, 555, 610, 665];

export function clampWavelength(v, fallback = 550) {
  const n = Number(v);
  const w = Number.isFinite(n) ? n : fallback;
  return Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, w));
}

export function rangeWavelengths(start, end, count) {
  let a = clampWavelength(start, 380);
  let b = clampWavelength(end, 780);
  if (b < a) [a, b] = [b, a];
  const c = Math.max(1, Math.min(MAX_SPECTRUM_SAMPLES, Math.round(Number(count) || 1)));
  if (c === 1) return [(a + b) / 2];
  return Array.from({ length: c }, (_, i) => a + (b - a) * i / (c - 1));
}

/** Parse a free-form wavelength list such as "450, 532 633;600". */
export function parseWavelengthList(source, fallback = 532) {
  const parts = String(source ?? '').split(/[\s,;，、]+/).filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isFinite(n)) continue;
    const wl = Math.round(clampWavelength(n, fallback) * 1000) / 1000;
    const key = wl.toFixed(3);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(wl);
    if (out.length >= MAX_SPECTRUM_SAMPLES) break;
  }
  out.sort((a, b) => a - b);
  return out.length ? out : [clampWavelength(fallback, fallback)];
}

export function sourceWavelengths(obj) {
  const p = obj.params || {};
  if (obj.type === 'source-broadband') {
    return rangeWavelengths(p.wlStart ?? 380, p.wlEnd ?? 780, p.wlCount ?? 61);
  }
  if (p.spectrum === 'white') return DEFAULT_SPECTRUM.slice();
  if (p.spectrum === 'list') return parseWavelengthList(p.wlList, 532);
  if (p.spectrum === 'custom') {
    return rangeWavelengths(p.wlStart ?? 380, p.wlEnd ?? 780, p.wlCount ?? 11);
  }
  return [clampWavelength(p.wavelength, obj.type === 'source-point' ? 540 : 532)];
}

export function makeTransform(obj) {
  const p = new Vector3(obj.x || 0, obj.y || 0, obj.z || 0);
  const e = new Euler(
    MathUtils.degToRad(obj.rx || 0),
    MathUtils.degToRad(obj.ry || 0),
    MathUtils.degToRad(obj.rz || 0),
    'XYZ'
  );
  const q = new Quaternion().setFromEuler(e);
  const m = new Matrix4().compose(p, q, new Vector3(1, 1, 1));
  const inv = new Matrix4().copy(m).invert();
  return { p, q, m, inv };
}

export function wavelengthToRGB(nm, max = 1) {
  // UV and IR are outside the visible response of the display. Clamp their
  // hue to the nearest visible end and dim them, instead of returning black
  // (which would make the ray appear to vanish when the user tunes a source).
  const n = Number(nm);
  const outside = n < 380 || n > 780;
  // Deep UV / far IR get progressively dimmer, but remain visible as rays.
  const dim = !Number.isFinite(n) ? 1
    : n < 380 ? Math.max(0.16, 0.45 * Math.pow(n / 380, 1.4))
      : n > 780 ? Math.max(0.16, 0.45 * Math.pow(780 / n, 1.2))
        : 1;
  const wl = Math.max(380, Math.min(780, Number(nm) || 550));
  let r = 0, g = 0, b = 0;
  if (wl >= 380 && wl < 440) {
    r = -(wl - 440) / 60; b = 1;
  } else if (wl < 490) {
    g = (wl - 440) / 50; b = 1;
  } else if (wl < 510) {
    g = 1; b = -(wl - 510) / 20;
  } else if (wl < 580) {
    r = (wl - 510) / 70; g = 1;
  } else if (wl < 645) {
    r = 1; g = -(wl - 645) / 65;
  } else {
    r = 1;
  }
  let f = 1;
  if (wl < 420) f = 0.3 + 0.7 * (wl - 380) / 40;
  else if (wl > 700) f = 0.3 + 0.7 * (780 - wl) / 80;
  if (outside) f *= dim;
  const gamma = 0.8;
  return [r, g, b].map(c => Math.min(1, max * Math.pow(Math.max(0, c) * f, gamma)));
}

export function wavelengthCss(nm) {
  const [r, g, b] = wavelengthToRGB(nm, 1);
  return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
}

export function cauchyN(base, dispersion, nm) {
  const um = nm / 1000;
  return Math.max(1, base + (dispersion || 0) * (1 / (um * um) - 1 / (0.55 * 0.55)));
}

const PLANE_RADIUS = 1e7;

/** Signed sag of a sphere: z(r) = R - sign(R)·√(R² − r²), measured from the vertex. */
function sphereSag(R, r) {
  if (!Number.isFinite(R) || Math.abs(R) < 1e-6 || Math.abs(R) > PLANE_RADIUS) return 0;
  const rr = Math.min(r, Math.abs(R) * 0.999999);
  return R - Math.sign(R) * Math.sqrt(Math.max(0, R * R - rr * rr));
}

/** Even asphere: conic term + A₄r⁴ + A₆r⁶ + A₈r⁸ (r in cm). */
function asphereSag(surf, r) {
  const c = Number.isFinite(surf.R) && Math.abs(surf.R) > 1e-6 && Math.abs(surf.R) < PLANE_RADIUS
    ? 1 / surf.R : 0;
  const k = surf.conic || 0;
  const r2 = r * r;
  const q = 1 - (1 + k) * c * c * r2;
  if (q <= 0) return NaN;
  const denom = 1 + Math.sqrt(q);
  return (c * r2) / denom
    + (surf.a4 || 0) * r2 * r2
    + (surf.a6 || 0) * r2 * r2 * r2
    + (surf.a8 || 0) * r2 * r2 * r2 * r2;
}

/** d(sag)/dr for the even asphere. */
function asphereSlope(surf, r) {
  const c = Number.isFinite(surf.R) && Math.abs(surf.R) > 1e-6 && Math.abs(surf.R) < PLANE_RADIUS
    ? 1 / surf.R : 0;
  const k = surf.conic || 0;
  const r2 = r * r;
  const q = 1 - (1 + k) * c * c * r2;
  if (q <= 0) return NaN;
  return (c * r) / Math.sqrt(q)
    + 4 * (surf.a4 || 0) * r2 * r
    + 6 * (surf.a6 || 0) * r2 * r2 * r
    + 8 * (surf.a8 || 0) * r2 * r2 * r2 * r;
}

/**
 * Lens geometry in the element's local frame.
 *  - mode "focal": symmetric equiconvex lens derived from a focal length (legacy).
 *  - mode "radii": explicit front/rear radii, centre thickness and index.
 *  - aspheric lens: front even-asphere, rear sphere/plane.
 * Vertices sit at z = ∓t/2 and each surface is z = vertex + sag(r), where a
 * positive R curves toward +Z (so R₁ > 0 is a convex front, R₂ < 0 a convex rear).
 */
export function lensGeometry(obj) {
  const p = obj.params || {};
  const asphere = obj.type === 'lens-aspheric';
  const radiiMode = asphere || p.mode === 'radii';
  const n = Math.max(1.001, Number(p.n) || 1.5);
  const conic = asphere ? (Number(p.conic) || 0) : 0;
  let aperture = Math.max(0.005, Number(p.diameter ?? 10) / 2);
  let t = Math.max(0.01, Number(p.thickness) || 2);
  let R1 = 0, R2 = 0, focal = 0;

  if (!radiiMode) {
    focal = Math.max(0.01, Math.abs(Number(p.focalLength) || 14));
    R1 = Math.max(2 * (n - 1) * focal, aperture * 1.015);
    t = Math.max(0.05, 2 * (R1 - Math.sqrt(Math.max(0, R1 * R1 - aperture * aperture))));
    R2 = -R1;
  } else {
    R1 = Number(p.R1) || 0;
    R2 = Number(p.R2) || 0;
    // A spherical surface cannot extend past its pole.
    for (const R of [R1, ...(asphere ? [] : [R2])]) {
      if (Number.isFinite(R) && Math.abs(R) > 1e-6 && Math.abs(R) < PLANE_RADIUS) {
        aperture = Math.min(aperture, Math.abs(R) * 0.999);
      }
    }
    // The conic term has a real square root only inside its caustic.
    if (asphere && Number.isFinite(R1) && Math.abs(R1) > 1e-6 && Math.abs(R1) < PLANE_RADIUS && 1 + conic > 1e-9) {
      const c = 1 / R1;
      aperture = Math.min(aperture, Math.sqrt(0.95 / ((1 + conic) * c * c)));
    }
  }

  const front = {
    zv: -t / 2,
    R: R1,
    conic,
    a4: asphere ? (Number(p.a4) || 0) : 0,
    a6: asphere ? (Number(p.a6) || 0) : 0,
    a8: asphere ? (Number(p.a8) || 0) : 0,
    aspheric: asphere,
  };
  const rear = { zv: t / 2, R: R2, conic: 0, a4: 0, a6: 0, a8: 0, aspheric: false };

  const sagOf = surf => (surf.aspheric
    ? r => asphereSag(surf, r)
    : r => sphereSag(surf.R, r));
  front.sag = sagOf(front);
  rear.sag = sagOf(rear);

  // Never let the two surfaces cross inside the clear aperture. The focal-length
  // mode is built so that both surfaces meet exactly at the rim, so it is left
  // alone; explicit radii can easily produce a negative edge thickness.
  if (radiiMode) {
    const edgeGap = a => t + rear.sag(a) - front.sag(a);
    if (!(edgeGap(aperture) > 0.02) || Number.isNaN(edgeGap(aperture))) {
      let lo = 0, hi = aperture;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (edgeGap(mid) > 0.02) lo = mid; else hi = mid;
      }
      aperture = Math.max(0.005, lo);
    }
  }

  if (radiiMode) {
    const c1 = Math.abs(R1) > 1e-6 ? 1 / R1 : 0;
    const c2 = Math.abs(R2) > 1e-6 ? 1 / R2 : 0;
    const invF = (n - 1) * (c1 - c2 + ((n - 1) * t * c1 * c2) / n);
    focal = Math.abs(invF) > 1e-9 ? 1 / invF : 0;
  }

  return { aperture, t, n, focal, asphere, front, rear, R1, R2 };
}

export function prismGeometry(obj) {
  const p = obj.params || {};
  const size = Math.max(0.01, p.size || 10);
  const height = Math.max(0.01, p.height || 8);
  const apex = MathUtils.degToRad(Math.min(179, Math.max(1, p.apexAngle || 46)));
  const baseZ = -size * 0.5;
  const apexZ = size * 0.5;
  const baseHalf = (apexZ - baseZ) * Math.tan(apex / 2);
  const tri = [
    [-baseHalf, baseZ],
    [baseHalf, baseZ],
    [0, apexZ],
  ];
  const y0 = -height / 2, y1 = height / 2;
  return { tri, y0, y1, size, height };
}

export function grinN(obj, nm, r) {
  const p = obj.params || {};
  const n0 = cauchyN(p.n || 1.6, p.dispersion || 0, nm);
  const a = Math.max(0.005, (p.diameter || 6) / 2);
  return Math.max(1.001, n0 - (p.deltaN || 0.02) * (r / a) * (r / a));
}

/* -------------------------------------------------------------------------- */
/* Small geometry helpers                                                     */
/* -------------------------------------------------------------------------- */

function intersectPlane(o, d, z0 = 0) {
  if (Math.abs(d.z) < 1e-10) return null;
  const t = (z0 - o.z) / d.z;
  if (!(t > EPS) || t > MAX_DISTANCE) return null;
  return { t, x: o.x + d.x * t, y: o.y + d.y * t, z: z0 };
}

function intersectSphere(o, d, center, radius) {
  const ox = o.x - center.x, oy = o.y - center.y, oz = o.z - center.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  let t = -b - s;
  if (t <= EPS) t = -b + s;
  if (t <= EPS || t > MAX_DISTANCE) return null;
  return {
    t,
    x: o.x + d.x * t,
    y: o.y + d.y * t,
    z: o.z + d.z * t,
  };
}

function intersectParabola(o, d, f) {
  // z = (x^2 + y^2) / (4f)
  const inv = 1 / (4 * f);
  const a = inv * (d.x * d.x + d.y * d.y);
  const b = 2 * inv * (o.x * d.x + o.y * d.y) - d.z;
  const c = inv * (o.x * o.x + o.y * o.y) - o.z;
  let t0, t1;
  if (Math.abs(a) < 1e-10) {
    if (Math.abs(b) < 1e-10) return null;
    t0 = -c / b; t1 = t0;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const s = Math.sqrt(disc);
    t0 = (-b - s) / (2 * a);
    t1 = (-b + s) / (2 * a);
  }
  let best = null;
  for (const t of [t0, t1]) {
    if (t > EPS && t < MAX_DISTANCE && (!best || t < best)) best = t;
  }
  if (best == null) return null;
  return {
    t: best,
    x: o.x + d.x * best,
    y: o.y + d.y * best,
    z: o.z + d.z * best,
  };
}

function intersectTriangle(o, d, a, b, c) {
  const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z;
  const e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
  const px = d.y * e2z - d.z * e2y;
  const py = d.z * e2x - d.x * e2z;
  const pz = d.x * e2y - d.y * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return null;
  const inv = 1 / det;
  const tx = o.x - a.x, ty = o.y - a.y, tz = o.z - a.z;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-7 || u > 1 + 1e-7) return null;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
  if (v < -1e-7 || u + v > 1 + 1e-7) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  if (!(t > EPS) || t > MAX_DISTANCE) return null;
  return {
    t,
    x: o.x + d.x * t,
    y: o.y + d.y * t,
    z: o.z + d.z * t,
    u, v,
  };
}

function inRect(x, y, w, h) {
  return Math.abs(x) <= w / 2 + 1e-7 && Math.abs(y) <= h / 2 + 1e-7;
}

/**
 * Cube beam splitter: the coated diagonal is the plane x + z = 0 through the
 * cube center. The returned normal points along the coating so the existing
 * splitter branch reflects at that internal surface.
 */
function cubeSplitterHit(o, d, size) {
  const s = Math.max(0.01, Number(size) || 5);
  const inv = Math.SQRT1_2;
  const denom = inv * (d.x + d.z);
  if (Math.abs(denom) < 1e-10) return null;
  const t = -(inv * (o.x + o.z)) / denom;
  if (!(t > EPS) || t > MAX_DISTANCE) return null;
  const x = o.x + d.x * t;
  const y = o.y + d.y * t;
  const z = o.z + d.z * t;
  if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > s / 2 + 1e-6) return null;
  const u = inv * (x - z);
  if (Math.abs(u) > s / Math.SQRT2 + 1e-6 || Math.abs(y) > s / 2 + 1e-6) return null;
  return { t, x, y, z, nx: inv, ny: 0, nz: inv };
}
function inDisk(x, y, r) {
  return x * x + y * y <= r * r + 1e-7;
}
function fresnel(n1, n2, cosi, cost) {
  const rs = (n1 * cosi - n2 * cost) / (n1 * cosi + n2 * cost || 1e-12);
  const rp = (n1 * cost - n2 * cosi) / (n1 * cost + n2 * cosi || 1e-12);
  return Math.min(1, (rs * rs + rp * rp) / 2);
}

export function compileSurfaceFormula(source) {
  const expr = String(source || '0').trim();
  if (expr.length > 180) throw new Error('鍏紡杩囬暱');
  if (!/^[-+*/().,\sxy0-9eE^a-zA-Z_]+$/.test(expr)) throw new Error('鍏紡鍖呭惈闈炴硶瀛楃');
  const allowed = new Set([
    'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'abs', 'sqrt', 'exp', 'log',
    'pow', 'min', 'max', 'sign', 'floor', 'ceil', 'round', 'hypot', 'sinh', 'cosh', 'tanh',
  ]);
  const names = expr.match(/[a-zA-Z_][a-zA-Z_0-9]*/g) || [];
  for (const name of names) {
    if (name !== 'x' && name !== 'y' && name !== 'Math' && !allowed.has(name)) {
      throw new Error(`涓嶅厑璁哥殑鍑芥暟鎴栧彉閲忥細${name}`);
    }
  }
  const replaced = expr.replace(/\^/g, '**');
  // eslint-disable-next-line no-new-func
  const fn = new Function('x', 'y', `"use strict"; const {${[...allowed].join(',')}} = Math; return (${replaced});`);
  return (x, y) => {
    const v = fn(x, y);
    return Number.isFinite(v) ? v : NaN;
  };
}

/* -------------------------------------------------------------------------- */
/* Intersection builders for each component                                   */
/* -------------------------------------------------------------------------- */

function planeApertureHit(o, d, z0, test) {
  const h = intersectPlane(o, d, z0);
  if (!h || !test(h.x, h.y)) return null;
  h.nx = 0; h.ny = 0; h.nz = 1;
  return h;
}

function sphericalMirrorHit(obj, o, d) {
  const p = obj.params || {};
  const f = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 12;
  const a = Math.max(0.05, (p.diameter || 10) / 2);
  if (Math.abs(f) < 1e-4) {
    const flat = planeApertureHit(o, d, 0, (x, y) => inDisk(x, y, a));
    if (flat) { flat.nx = 0; flat.ny = 0; flat.nz = 1; }
    return flat;
  }
  const R = Math.abs(2 * f);
  const c = Math.sign(f) * R;
  // A sphere has two intersections. The mirror is only the cap containing
  // z = 0, so both roots must be checked.
  const ox = o.x, oy = o.y, oz = o.z - c;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const cc = ox * ox + oy * oy + oz * oz - R * R;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const roots = [-b - s, -b + s].filter(t => t > EPS && t < MAX_DISTANCE).sort((x, y) => x - y);
  for (const t of roots) {
    const h = { t, x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t };
    const r = Math.hypot(h.x, h.y);
    if (r > a + 1e-6 || r >= R) continue;
    // Keep only the near cap, not the far hemisphere.
    if (f > 0 ? (h.z < -1e-5 || h.z > R + 1e-5) : (h.z > 1e-5 || h.z < -R - 1e-5)) continue;
    const root = Math.sqrt(Math.max(1e-12, R * R - h.x * h.x - h.y * h.y));
    const sg = Math.sign(f);
    // z = sg * (R - sqrt(R^2-r^2)); dz/dx = sg*x/root
    h.nx = -sg * h.x / root;
    h.ny = -sg * h.y / root;
    h.nz = 1;
    return h;
  }
  return null;
}

function parabolicMirrorHit(obj, o, d) {
  const p = obj.params || {};
  const f = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 12;
  const a = Math.max(0.05, (p.diameter || 10) / 2);
  if (Math.abs(f) < 1e-4) {
    const flat = planeApertureHit(o, d, 0, (x, y) => inDisk(x, y, a));
    if (flat) { flat.nx = 0; flat.ny = 0; flat.nz = 1; }
    return flat;
  }
  const h = intersectParabola(o, d, f);
  if (!h) return null;
  if (Math.hypot(h.x, h.y) > a + 1e-6) return null;
  h.nx = -h.x / (2 * f);
  h.ny = -h.y / (2 * f);
  h.nz = 1;
  return h;
}

function lensSurfaceHit(geom, o, d, side) {
  const surf = side === 'front' ? geom.front : geom.rear;
  const outwardZ = side === 'front' ? -1 : 1;
  const R = surf.R;
  if (!Number.isFinite(R) || Math.abs(R) < 1e-6 || Math.abs(R) > PLANE_RADIUS) {
    const h = planeApertureHit(o, d, surf.zv, (x, y) => inDisk(x, y, geom.aperture));
    if (h) { h.nx = 0; h.ny = 0; h.nz = outwardZ; }
    return h;
  }
  const c = { x: 0, y: 0, z: surf.zv + R };
  const h = intersectSphere(o, d, c, Math.abs(R));
  if (!h) return null;
  if (Math.hypot(h.x, h.y) > geom.aperture + 1e-5) return null;
  // Keep only the cap that contains the vertex (the near hemisphere).
  if ((h.z - c.z) * Math.sign(R) > 1e-6) return null;
  let nx = (h.x - c.x) / Math.abs(R);
  let ny = (h.y - c.y) / Math.abs(R);
  let nz = (h.z - c.z) / Math.abs(R);
  if (nz * outwardZ < 0) { nx = -nx; ny = -ny; nz = -nz; }
  h.nx = nx; h.ny = ny; h.nz = nz;
  return h;
}

/** Numerically intersect the front even-asphere (z = zᵥ + sag(r)) with a ray. */
function asphereSurfaceHit(geom, o, d) {
  const surf = geom.front;
  const zv = surf.zv;
  if (Math.abs(d.z) < 1e-9) return null;
  let t = (zv - o.z) / d.z;
  if (!(t > EPS) || t > MAX_DISTANCE) return null;
  let converged = false;
  let lastF = Infinity;
  for (let i = 0; i < 24; i++) {
    const x = o.x + d.x * t;
    const y = o.y + d.y * t;
    const z = o.z + d.z * t;
    const r = Math.hypot(x, y);
    const sag = asphereSag(surf, r);
    const slope = asphereSlope(surf, r);
    if (!Number.isFinite(sag) || !Number.isFinite(slope)) return null;
    const f = z - zv - sag;
    lastF = Math.abs(f);
    if (lastF < 1e-9) { converged = true; break; }
    const fp = d.z - (slope * (x * d.x + y * d.y)) / (r || 1);
    if (!Number.isFinite(fp) || Math.abs(fp) < 1e-10) return null;
    let dt = f / fp;
    const limit = Math.max(1, Math.abs(t));
    if (Math.abs(dt) > limit) dt = Math.sign(dt) * limit;
    t -= dt;
    if (!(t > EPS) || t > MAX_DISTANCE) return null;
    if (Math.abs(dt) < 1e-11) { converged = true; break; }
  }
  if (!converged && lastF > 1e-6) return null;

  const x = o.x + d.x * t;
  const y = o.y + d.y * t;
  const z = o.z + d.z * t;
  const r = Math.hypot(x, y);
  if (r > geom.aperture + 1e-5) return null;
  const sag = asphereSag(surf, r);
  const slope = asphereSlope(surf, r);
  if (!Number.isFinite(sag) || !Number.isFinite(slope)) return null;
  // Implicit f = z − zᵥ − sag(r); the front surface's outward normal is −∇f.
  let nx = (slope * x) / (r || 1);
  let ny = (slope * y) / (r || 1);
  let nz = -1;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { t, x, y, z, nx: nx / len, ny: ny / len, nz: nz / len };
}

function prismFaces(geom) {
  const [A, B, C] = geom.tri.map(([x, z]) => ({ x, z }));
  const y0 = geom.y0, y1 = geom.y1;
  const v = (x, y, z) => new Vector3(x, y, z);
  const V = [
    v(A.x, y0, A.z), v(B.x, y0, B.z), v(C.x, y0, C.z),
    v(A.x, y1, A.z), v(B.x, y1, B.z), v(C.x, y1, C.z),
  ];
  const faces = [
    [V[0], V[2], V[1]], [V[3], V[4], V[5]],
    [V[0], V[1], V[4]], [V[0], V[4], V[3]],
    [V[1], V[2], V[5]], [V[1], V[5], V[4]],
    [V[2], V[0], V[3]], [V[2], V[3], V[5]],
  ];
  const center = new Vector3(0, 0, (A.z + B.z + C.z) / 3);
  return faces.map(f => {
    const n = new Vector3().subVectors(f[1], f[0]).cross(new Vector3().subVectors(f[2], f[0])).normalize();
    const mid = new Vector3().add(f[0]).add(f[1]).add(f[2]).multiplyScalar(1 / 3);
    if (n.dot(mid.clone().sub(center)) < 0) n.negate();
    return { a: f[0], b: f[1], c: f[2], n };
  });
}

function prismHit(geom, faces, o, d) {
  let best = null;
  for (const f of faces) {
    const h = intersectTriangle(o, d, f.a, f.b, f.c);
    if (h && (!best || h.t < best.t)) {
      h.nx = f.n.x; h.ny = f.n.y; h.nz = f.n.z;
      h.face = f;
      best = h;
    }
  }
  return best;
}

function customSurfaceHit(obj, o, d, compiled, offset = 0) {
  const p = obj.params || {};
  let prevT = 0;
  const f = (x, y) => compiled(x, y) + offset;
  const g0 = o.z - f(o.x, o.y);
  let prevG = g0;
  const step = 0.6;
  for (let t = step; t <= MAX_DISTANCE; t += step) {
    const x = o.x + d.x * t;
    const y = o.y + d.y * t;
    const z = o.z + d.z * t;
    if (!Number.isFinite(x) || !Number.isFinite(y)) break;
    const g = z - f(x, y);
    if (!Number.isFinite(g)) { prevT = t; prevG = g; continue; }
    if (g === 0 || (g > 0) !== (prevG > 0)) {
      let lo = prevT, hi = t, glo = prevG;
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        const mx = o.x + d.x * mid, my = o.y + d.y * mid, mz = o.z + d.z * mid;
        const gm = mz - f(mx, my);
        if ((gm > 0) === (glo > 0)) { lo = mid; glo = gm; } else { hi = mid; }
      }
      const tt = (lo + hi) / 2;
      const hx = o.x + d.x * tt, hy = o.y + d.y * tt, hz = o.z + d.z * tt;
      if (!inRect(hx, hy, p.width || 9, p.height || 8)) return null;
      const dh = 0.04;
      const fx = (compiled(hx + dh, hy) - compiled(hx - dh, hy)) / (2 * dh);
      const fy = (compiled(hx, hy + dh) - compiled(hx, hy - dh)) / (2 * dh);
      return { t: tt, x: hx, y: hy, z: hz, nx: -fx, ny: -fy, nz: 1 };
    }
    prevT = t; prevG = g;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Build an interaction record for one scene object                           */
/* -------------------------------------------------------------------------- */

function buildObject(obj) {
  const t = makeTransform(obj);
  const p = obj.params || {};
  const rec = {
    id: obj.id, type: obj.type, data: obj, params: p, transform: t,
    hits: [], compiled: null, geom: null, faces: null,
  };
  try {
    if (obj.type === 'custom-mirror' || obj.type === 'custom-glass') rec.compiled = compileSurfaceFormula(p.formula);
  } catch (e) {
    rec.formulaError = e.message;
  }
  if (obj.type === 'lens-spherical' || obj.type === 'lens-aspheric') rec.geom = lensGeometry(obj);
  if (obj.type === 'prism') {
    rec.geom = prismGeometry(obj);
    rec.faces = prismFaces(rec.geom);
  }
  rec.intersect = (o, d) => {
    let h = null;
    switch (obj.type) {
      case 'mirror-plane': {
        const disk = p.shape === 'disk';
        const radius = Math.max(0.005, Number(p.diameter) || Math.min(p.width || 8, p.height || 8)) / 2;
        h = planeApertureHit(o, d, 0, (x, y) => (
          disk ? inDisk(x, y, radius) : inRect(x, y, p.width || 8, p.height || 8)
        ));
        if (h) { h.kind = 'mirror'; h.reflectivity = p.reflectivity ?? 0.96; }
        break;
      }
      case 'mirror-spherical':
        h = sphericalMirrorHit(obj, o, d);
        if (h) { h.kind = 'mirror'; h.reflectivity = p.reflectivity ?? 0.96; }
        break;
      case 'mirror-parabolic':
        h = parabolicMirrorHit(obj, o, d);
        if (h) { h.kind = 'mirror'; h.reflectivity = p.reflectivity ?? 0.97; }
        break;
      case 'mirror-ideal':
        h = planeApertureHit(o, d, 0, (x, y) => inRect(x, y, p.width || 8, p.height || 8));
        if (h) {
          h.kind = 'ideal-mirror';
          h.focal = p.focalLength || 0;
          h.reflectivity = p.reflectivity ?? 0.96;
        }
        break;
      case 'splitter': {
        h = p.shape === 'cube'
          ? cubeSplitterHit(o, d, p.size || 5)
          : planeApertureHit(o, d, 0, (x, y) => inRect(x, y, p.width || 8, p.height || 8));
        if (h) {
          h.kind = 'splitter';
          h.transmission = Math.min(1, Math.max(0, p.transmission ?? 0.5));
          h.dichroic = !!p.dichroic;
          h.band = [p.wavelength || 532, p.bandwidth || 36];
        }
        break;
      }
      case 'glass-plane': {
        const th = Math.max(0.001, p.thickness || 1.4);
        const h1 = planeApertureHit(o, d, -th / 2, (x, y) => inRect(x, y, p.width || 9, p.height || 7));
        const h2 = planeApertureHit(o, d, th / 2, (x, y) => inRect(x, y, p.width || 9, p.height || 7));
        const cand = [h1, h2].filter(Boolean).sort((a, b) => a.t - b.t);
        h = cand[0];
        if (h) {
          h.kind = 'dielectric';
          h.outward = h === h1 ? -1 : 1;
          h.nz = h.outward;
          h.baseN = p.n || 1.52;
          h.dispersion = p.dispersion || 0;
        }
        break;
      }
      case 'glass-ball': {
        const r = Math.max(0.005, (p.diameter || 7) / 2);
        const hit = intersectSphere(o, d, { x: 0, y: 0, z: 0 }, r);
        if (hit) {
          h = hit;
          h.nx = h.x / r; h.ny = h.y / r; h.nz = h.z / r;
          h.kind = 'dielectric';
          h.outwardIsNormal = true;
          h.baseN = p.n || 1.6;
          h.dispersion = p.dispersion || 0;
        }
        break;
      }
      case 'lens-spherical':
      case 'lens-aspheric': {
        const geom = rec.geom;
        const hf = geom.asphere
          ? asphereSurfaceHit(geom, o, d)
          : lensSurfaceHit(geom, o, d, 'front');
        const hb = lensSurfaceHit(geom, o, d, 'rear');
        h = [hf, hb].filter(Boolean).sort((a, b) => a.t - b.t)[0] || null;
        if (h) {
          h.kind = 'dielectric';
          h.outwardIsNormal = true;
          h.baseN = p.n || 1.55;
          h.dispersion = p.dispersion || 0;
        }
        break;
      }
      case 'lens-ideal': {
        const disk = p.shape === 'disk';
        const radius = Math.max(0.005, Number(p.diameter) || Math.min(p.width || 9, p.height || 8)) / 2;
        h = planeApertureHit(o, d, 0, (x, y) => (
          disk ? inDisk(x, y, radius) : inRect(x, y, p.width || 9, p.height || 8)
        ));
        if (h) {
          h.kind = 'ideal-lens';
          h.focal = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 14;
        }
        break;
      }
      case 'lens-cylindrical':
        h = planeApertureHit(o, d, 0, (x, y) => inRect(x, y, p.width || 9, p.height || 8));
        if (h) {
          h.kind = 'ideal-cyl-lens';
          h.focal = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 12;
          h.axis = p.axis || 'horizontal';
        }
        break;
      case 'prism':
        h = prismHit(rec.geom, rec.faces, o, d);
        if (h) {
          h.kind = 'dielectric';
          h.outwardIsNormal = true;
          h.baseN = p.n || 1.58;
          h.dispersion = p.dispersion || 0;
        }
        break;
      case 'glass-grin': {
        const a = Math.max(0.005, (p.diameter || 6) / 2);
        const L = Math.max(0.001, p.length || 9);
        const h1 = planeApertureHit(o, d, -L / 2, (x, y) => inDisk(x, y, a));
        const h2 = planeApertureHit(o, d, L / 2, (x, y) => inDisk(x, y, a));
        const cand = [h1, h2].filter(Boolean).sort((x, y) => x.t - y.t);
        h = cand[0];
        if (h) {
          h.kind = 'grin';
          h.outward = h === h1 ? -1 : 1;
          h.nz = h.outward;
          h.grinA = a;
          h.grinL = L;
        }
        break;
      }
      case 'blocker-plane':
        h = planeApertureHit(o, d, 0, (x, y) => inRect(x, y, p.width || 8, p.height || 7));
        if (h) h.kind = 'absorb';
        break;
      case 'blocker-disk':
        h = planeApertureHit(o, d, 0, (x, y) => inDisk(x, y, (p.diameter || 7) / 2));
        if (h) h.kind = 'absorb';
        break;
      case 'aperture': {
        const hit = planeApertureHit(o, d, 0, (x, y) => inRect(x, y, p.width || 10, p.height || 8));
        if (hit) {
          // Keep the hole physically inside the frame, matching the mesh.
          const hole = Math.min(p.holeDiameter || 3.2, Math.min(p.width || 10, p.height || 8) * 0.8);
          if (inDisk(hit.x, hit.y, hole / 2)) h = null;
          else { h = hit; h.kind = 'absorb'; }
        }
        break;
      }
      case 'aperture-rect': {
        const fw = p.width || 12;
        const fh = p.height || 8;
        const hit = planeApertureHit(o, d, 0, (x, y) => inRect(x, y, fw, fh));
        if (hit) {
          const hw = Math.min(p.holeWidth ?? 5, fw * 0.98) / 2;
          const hh = Math.min(p.holeHeight ?? 3, fh * 0.98) / 2;
          if (Math.abs(hit.x) <= hw && Math.abs(hit.y) <= hh) h = null;
          else { h = hit; h.kind = 'absorb'; }
        }
        break;
      }
      case 'grating':
        h = planeApertureHit(o, d, 0, (x, y) => inRect(x, y, p.width || 9, p.height || 7));
        if (h) {
          h.kind = 'grating';
          h.lineDensity = p.lineDensity || 600;
          h.orderCount = Math.min(32, Math.max(1, p.orderCount || 2));
          h.gratingMode = p.mode || 'transmission';
          h.efficiency = p.efficiency ?? 0.72;
        }
        break;
      case 'detector':
        h = planeApertureHit(o, d, 0, (x, y) => inRect(x, y, p.width || 12, p.height || 9));
        if (h) h.kind = 'detector';
        break;
      case 'custom-mirror':
        if (rec.compiled) {
          try {
            h = customSurfaceHit(obj, o, d, rec.compiled);
            if (h) { h.kind = 'mirror'; h.reflectivity = p.reflectivity ?? 0.95; }
          } catch (_) { h = null; }
        }
        break;
      case 'custom-glass':
        if (rec.compiled) {
          try {
            const thick = Math.max(0.001, p.thickness || 1.2);
            const front = customSurfaceHit(obj, o, d, rec.compiled, -thick / 2);
            if (front) {
              // Gradient points toward +Z; the front face's outward normal is -Z.
              front.nx = -front.nx; front.ny = -front.ny; front.nz = -1;
            }
            const back = customSurfaceHit(obj, o, d, rec.compiled, thick / 2);
            h = [front, back].filter(Boolean).sort((a, b) => a.t - b.t)[0] || null;
            if (h) {
              h.kind = 'dielectric';
              h.outwardIsNormal = true;
              h.baseN = p.n || 1.55;
              h.dispersion = p.dispersion || 0;
            }
          } catch (_) { h = null; }
        }
        break;
      default:
        h = null;
    }
    return h;
  };
  return rec;
}

/* -------------------------------------------------------------------------- */
/* Ray-tracing core                                                           */
/* -------------------------------------------------------------------------- */

function sourceSeeds(obj, seedLimit = MAX_SEEDS_PER_SOURCE, wavelengthCap = Infinity) {
  const p = obj.params || {};
  const tr = makeTransform(obj);
  const seeds = [];
  let limited = false;
  const push = (x, y, z, dx, dy, dz, wavelength) => {
    const o = new Vector3(x, y, z).applyMatrix4(tr.m);
    const d = new Vector3(dx, dy, dz).applyQuaternion(tr.q).normalize();
    seeds.push({
      origin: o, dir: d, wavelength, intensity: 1, baseIntensity: 1,
      sourceId: obj.id, depth: 0,
    });
  };
  const allWls = sourceWavelengths(obj);
  const wls = capWavelengths(allWls, wavelengthCap);
  const capped = wls.length < allWls.length;
  // When a source has too many spatial × spectral samples, keep the full
  // spectrum and thin the spatial samples rather than dropping wavelengths.
  const allowedSpatial = Math.max(1, Math.floor(seedLimit / Math.max(1, wls.length)));

  if (obj.type === 'source-ray') {
    push(0, 0, 0, 0, 0, 1, wls[0]);
  } else if (obj.type === 'source-beam' || obj.type === 'source-broadband') {
    const shape = p.shape || 'disk';
    const w = Math.max(0.01, p.width || 7.5);
    const h = Math.max(0.01, p.height || 7.5);
    const diskRadius = Math.min(w, h) / 2;
    const count = Math.min(128, Math.max(2, Math.round(p.count || 7)));
    const div = MathUtils.degToRad(Math.max(-89, Math.min(89, p.divergence || 0)));
    const tanDiv = Math.tan(div);
    const points = [];
    for (let iy = 0; iy < count; iy++) {
      for (let ix = 0; ix < count; ix++) {
        let x, y;
        if (shape === 'disk') {
          const u = count === 1 ? 0 : (ix + 0.5) / count * 2 - 1;
          const v = count === 1 ? 0 : (iy + 0.5) / count * 2 - 1;
          if (u * u + v * v > 1) continue;
          x = u * diskRadius;
          y = v * diskRadius;
        } else {
          x = ((ix + 0.5) / count - 0.5) * w;
          y = ((iy + 0.5) / count - 0.5) * h;
        }
        // Divergence follows the aperture coordinate, so a circular aperture
        // must use its own radius on both axes (w ≠ h would otherwise fan out
        // elliptically and never reach the requested half-angle).
        const rx = shape === 'disk' ? diskRadius : w / 2;
        const ry = shape === 'disk' ? diskRadius : h / 2;
        const dnx = div === 0 ? 0 : (x / (rx || 1)) * tanDiv;
        const dny = div === 0 ? 0 : (y / (ry || 1)) * tanDiv;
        points.push([x, y, dnx, dny]);
      }
    }
    const stride = Math.max(1, Math.ceil(points.length / allowedSpatial));
    if (stride > 1) limited = true;
    for (let i = 0; i < points.length; i += stride) {
      const [x, y, dnx, dny] = points[i];
      for (const wl of wls) push(x, y, 0, dnx, dny, 1, wl);
    }
  } else if (obj.type === 'source-point') {
    const count = Math.min(50000, Math.max(12, Math.round(p.count || 180)));
    const golden = Math.PI * (3 - Math.sqrt(5));
    const stride = Math.max(1, Math.ceil(count / allowedSpatial));
    if (stride > 1) limited = true;
    for (let i = 0; i < count; i += stride) {
      const yy = 1 - 2 * (i + 0.5) / count;
      const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
      const phi = golden * i;
      const x = Math.cos(phi) * rr;
      const z = Math.sin(phi) * rr;
      for (const wl of wls) push(0, 0, 0, x, yy, z, wl);
    }
  } else if (obj.type === 'source-cone') {
    const count = Math.min(50000, Math.max(4, Math.round(p.count || 150)));
    const half = MathUtils.degToRad(Math.min(89, Math.max(1, p.angle || 32)));
    const cosMax = Math.cos(half);
    const golden = Math.PI * (3 - Math.sqrt(5));
    const stride = Math.max(1, Math.ceil(count / allowedSpatial));
    if (stride > 1) limited = true;
    for (let i = 0; i < count; i += stride) {
      const cz = 1 - (1 - cosMax) * (i + 0.5) / count;
      const rr = Math.sqrt(Math.max(0, 1 - cz * cz));
      const phi = golden * i;
      for (const wl of wls) {
        push(0, 0, 0, Math.cos(phi) * rr, Math.sin(phi) * rr, cz, wl);
      }
    }
  }
  // Conserve total source power: many rays do not make a brighter source.
  const brightness = Math.max(0, Number(p.brightness ?? 0.7));
  const weight = seeds.length ? brightness / seeds.length : 0;
  for (const s of seeds) {
    s.intensity = weight;
    s.baseIntensity = weight;
  }
  return { seeds, limited, capped };
}

/**
 * Uniformly sample a wavelength list down to `cap` entries (endpoints kept).
 * Used by the interactive view so a very dense spectrum cannot eat the whole
 * ray budget; measurement passes keep the full list.
 */
function capWavelengths(list, cap) {
  const n = Math.floor(Number(cap));
  if (!Number.isFinite(n) || n < 2 || list.length <= n) return list;
  return Array.from({ length: n }, (_, i) =>
    list[Math.round((i * (list.length - 1)) / (n - 1))]);
}

function inBand(wl, center, bandwidth) {
  return Math.abs(wl - center) <= bandwidth / 2;
}

export const _debugBuildObject = buildObject;

export function traceScene(objects, options = {}) {
  const opts = {
    maxSegments: options.maxSegments ?? 24000,
    maxRays: options.maxRays ?? 18000,
    maxBounces: options.maxBounces ?? 45,
    threshold: options.threshold ?? 1e-10,
    maxDistance: options.maxDistance ?? MAX_DISTANCE,
    collectSegments: options.collectSegments !== false,
    maxDetectorHits: options.maxDetectorHits ?? 12000,
    seedBudget: options.seedBudget ?? MAX_SEEDS_PER_SOURCE,
    // Interactive views cap the number of wavelengths per source so a dense
    // spectrum cannot exhaust the ray budget before the beam reaches the
    // detector. Measurement callers leave this at Infinity.
    wavelengthCap: options.wavelengthCap ?? Infinity,
    detectorDisplayFloor: options.detectorDisplayFloor ?? 0.035,
    minRelativePower: options.minRelativePower ?? 2e-4,
    ...options,
  };

  const active = objects.filter(o => o.visible !== false && !o.ghosted);
  const optical = active.filter(o => !['ruler', 'protractor', 'label', 'arrow'].includes(o.type));
  const records = optical.map(buildObject);
  const recordById = new Map(records.map(r => [r.id, r]));
  const segments = [];
  const detectorHits = new Map();
  const queue = [];
  let segmentCount = 0;
  let launched = 0;
  let absorbed = 0;
  let invalid = 0;
  let seedLimited = false;
  let wavelengthCapped = false;
  let remainingSeedBudget = opts.seedBudget;

  for (const obj of active) {
    if (!obj.type.startsWith('source-')) continue;
    if (remainingSeedBudget <= 0) { seedLimited = true; break; }
    const result = sourceSeeds(
      obj,
      Math.min(MAX_SEEDS_PER_SOURCE, remainingSeedBudget),
      opts.wavelengthCap,
    );
    const seeds = result.seeds;
    if (result.limited) seedLimited = true;
    if (result.capped) wavelengthCapped = true;
    remainingSeedBudget -= seeds.length;
    launched += seeds.length;
    for (const s of seeds) {
      s.fromSource = obj.id;
      queue.push(s);
    }
  }

  // If the initial seed count exceeds the visual ray budget, decimate the
  // seed list uniformly. Processing only the first N seeds would make only a
  // slice of the aperture visible in very dense beams; an even stride keeps
  // the whole beam and the whole spectrum represented.
  let seedDecimated = false;
  if (queue.length > opts.maxRays) {
    const target = Math.max(1, Math.floor(opts.maxRays * 0.78));
    // Deterministic Fisher-Yates shuffle: an even stride through a
    // source-major/wavelength-minor seed list aliases badly and can drop most
    // wavelengths. A shuffled subset preserves both aperture and spectrum.
    let rng = 0x9e3779b9;
    const rand = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 4294967296;
    };
    for (let i = queue.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = queue[i]; queue[i] = queue[j]; queue[j] = tmp;
    }
    queue.length = target;
    launched = target;
    seedDecimated = true;
  }

  const addSegment = (a, b, intensity, wavelength, depth, objectId = null, type = 'ray', baseIntensity = intensity, ghost = false, important = false) => {
    if (segmentCount >= opts.maxSegments) return false;
    segmentCount++;
    if (!opts.collectSegments) return true;
    segments.push({
      ax: a.x, ay: a.y, az: a.z,
      bx: b.x, by: b.y, bz: b.z,
      intensity, baseIntensity, wavelength, depth, objectId, type, ghost, important,
    });
    return true;
  };

  let processed = 0;
  // Breadth-first walk with a moving head instead of Array#shift(): shift() is
  // O(n) per ray and made dense scans quadratic (25 s for ~200k rays).
  let head = 0;
  while (head < queue.length && processed < opts.maxRays && segmentCount < opts.maxSegments) {
    const ray = queue[head++];
    // Drop the already-consumed prefix every so often to keep memory bounded.
    if (head > 8192 && head * 2 > queue.length) {
      queue.splice(0, head);
      head = 0;
    }
    processed++;
    if (!ray || ray.intensity < opts.threshold || ray.depth > opts.maxBounces) continue;

    let best = null;
    let bestRec = null;
    for (const rec of records) {
      if (rec.type.startsWith('source-')) continue;
      const lo = ray.origin.clone().applyMatrix4(rec.transform.inv);
      const ld = ray.dir.clone().applyQuaternion(rec.transform.q.clone().invert()).normalize();
      const hit = rec.intersect(lo, ld);
      if (hit && hit.t > EPS && (!best || hit.t < best.t)) {
        best = hit; bestRec = rec;
        best.localOrigin = lo;
        best.localDir = ld;
      }
    }

    // The optical table acts as a beam dump rather than an invisible plane.
    let floorT = Infinity;
    if (opts.floorAbsorb !== false && ray.origin.y > 0.02 && ray.dir.y < -1e-7) {
      const tf = -ray.origin.y / ray.dir.y;
      if (tf > EPS && tf < opts.maxDistance) floorT = tf;
    }
    const bestT = best ? best.t : Infinity;

    if (floorT < bestT) {
      const end = ray.origin.clone().addScaledVector(ray.dir, floorT);
      addSegment(ray.origin, end, ray.intensity, ray.wavelength, ray.depth, null, 'ray', ray.baseIntensity ?? ray.intensity, !!ray.ghost, !!ray.important);
      absorbed++;
      continue;
    }

    const end = best
      ? new Vector3(best.x, best.y, best.z).applyMatrix4(bestRec.transform.m)
      : ray.origin.clone().addScaledVector(ray.dir, opts.maxDistance);

    if (!addSegment(ray.origin, end, ray.intensity, ray.wavelength, ray.depth, bestRec?.id, 'ray', ray.baseIntensity ?? ray.intensity, !!ray.ghost, !!ray.important)) {
      invalid++;
      break;
    }

    if (!best) continue;

    const L = best;
    const rec = bestRec;
    const obj = rec.data;
    const m = rec.transform;
    const dirLocal = best.localDir;
    const localNormal = new Vector3(best.nx, best.ny, best.nz).normalize();
    const outwardDot = localNormal.dot(dirLocal);
    const facingN = localNormal.clone();
    if (outwardDot > 0) facingN.negate();

    const emit = (originLocal, dirLocal2, intensity, wavelength, depth = ray.depth + 1, fromSource = ray.fromSource, ghost = false, important = false) => {
      const base = ray.baseIntensity ?? ray.intensity;
      const minPower = Math.max(1e-10, base * opts.minRelativePower);
      if (intensity < minPower || queue.length - head > opts.maxRays * 2) return;
      const origin = originLocal.clone().applyMatrix4(m.m);
      const dir = dirLocal2.clone().applyQuaternion(m.q).normalize();
      queue.push({
        origin: origin.addScaledVector(dir, EPS * 3),
        dir, intensity, wavelength, depth, sourceId: fromSource,
        baseIntensity: base,
        ghost: ghost || !!ray.ghost,
        important: important || !!ray.important,
        previous: rec.id,
      });
    };

    switch (L.kind) {
      case 'mirror': {
        const n = facingN;
        const out = dirLocal.clone().sub(n.clone().multiplyScalar(2 * dirLocal.dot(n))).normalize();
        emit(new Vector3(L.x, L.y, L.z), out, ray.intensity * (L.reflectivity ?? 0.96), ray.wavelength);
        break;
      }
      case 'ideal-mirror': {
        const n = facingN;
        const out = dirLocal.clone().sub(n.clone().multiplyScalar(2 * dirLocal.dot(n))).normalize();
        if (Math.abs(L.focal) > 1e-4) {
          const r = new Vector3(L.x, L.y, 0);
          const kick = r.multiplyScalar(-1 / L.focal * Math.abs(out.z));
          out.x += kick.x; out.y += kick.y; out.z += kick.z;
          out.normalize();
        }
        emit(new Vector3(L.x, L.y, L.z), out, ray.intensity * (L.reflectivity ?? 0.96), ray.wavelength);
        break;
      }
      case 'splitter': {
        const interacts = !L.dichroic || inBand(ray.wavelength, L.band[0], L.band[1]);
        if (!interacts) {
          emit(new Vector3(L.x, L.y, L.z), dirLocal, ray.intensity, ray.wavelength);
        } else {
          const n = facingN;
          const refl = dirLocal.clone().sub(n.clone().multiplyScalar(2 * dirLocal.dot(n))).normalize();
          emit(new Vector3(L.x, L.y, L.z), refl, ray.intensity * (1 - L.transmission), ray.wavelength, ray.depth + 1, ray.fromSource, false, true);
          emit(new Vector3(L.x, L.y, L.z), dirLocal, ray.intensity * L.transmission, ray.wavelength, ray.depth + 1, ray.fromSource, false, true);
        }
        break;
      }
      case 'dielectric': {
        const n1 = outwardDot < 0 ? 1 : cauchyN(L.baseN, L.dispersion, ray.wavelength);
        const n2 = outwardDot < 0 ? cauchyN(L.baseN, L.dispersion, ray.wavelength) : 1;
        const n = facingN;
        const cosi = Math.max(0, -dirLocal.dot(n));
        const eta = n1 / n2;
        const k = 1 - eta * eta * (1 - cosi * cosi);
        if (k <= 0) {
          const out = dirLocal.clone().sub(n.clone().multiplyScalar(2 * dirLocal.dot(n))).normalize();
          emit(new Vector3(L.x, L.y, L.z), out, ray.intensity, ray.wavelength);
          break;
        }
        const cost = Math.sqrt(k);
        const R = fresnel(n1, n2, cosi, cost);
        const out = dirLocal.clone().multiplyScalar(eta)
          .add(n.clone().multiplyScalar(eta * cosi - cost)).normalize();
        // Offset the refracted ray along the normal to avoid re-hitting the
        // same interface. The tiny reflected contribution is skipped below the
        // visual threshold, which keeps dense beams legible.
        if (R * ray.intensity > opts.threshold && R > 0.006) {
          const refl = dirLocal.clone().sub(n.clone().multiplyScalar(2 * dirLocal.dot(n))).normalize();
          emit(new Vector3(L.x, L.y, L.z), refl, ray.intensity * R, ray.wavelength, ray.depth + 1, ray.fromSource, R < 0.085);
        }
        emit(new Vector3(L.x, L.y, L.z), out, ray.intensity * (1 - R), ray.wavelength);
        break;
      }
      case 'ideal-lens': {
        const f = L.focal;
        const out = dirLocal.clone();
        if (Math.abs(f) > 1e-6) {
          const dz = Math.abs(out.z);
          out.x -= (L.x / f) * dz;
          out.y -= (L.y / f) * dz;
          out.normalize();
        }
        emit(new Vector3(L.x, L.y, L.z), out, ray.intensity, ray.wavelength);
        break;
      }
      case 'ideal-cyl-lens': {
        const f = L.focal;
        const out = dirLocal.clone();
        if (Math.abs(f) > 1e-6) {
          const dz = Math.abs(out.z);
          if (L.axis === 'horizontal') out.x -= (L.x / f) * dz;
          else out.y -= (L.y / f) * dz;
          out.normalize();
        }
        emit(new Vector3(L.x, L.y, L.z), out, ray.intensity, ray.wavelength);
        break;
      }
      case 'grating': {
        // Work in nm throughout: |k| = 1/lambda and the grating adds
        // m / d, with d converted from lines/mm to nm.
        const lambdaNm = Math.max(1, ray.wavelength);
        const inv = 1 / lambdaNm;
        const grooveInv = (L.lineDensity || 600) * 1e-6; // nm^-1 per order
        const maxM = L.orderCount || 2;
        const weights = [];
        let sum = 0;
        for (let mm = -maxM; mm <= maxM; mm++) {
          const w = mm === 0 ? 1 : 1 / (1 + Math.abs(mm) * 1.15);
          weights.push(w); sum += w;
        }
        let idx = 0;
        for (let mm = -maxM; mm <= maxM; mm++, idx++) {
          const ux = inv * dirLocal.x + mm * grooveInv;
          const uy = inv * dirLocal.y;
          const kz2 = inv * inv - ux * ux - uy * uy;
          if (kz2 <= 0) continue;
          const kz = Math.sqrt(kz2) * (L.gratingMode === 'reflection' ? -Math.sign(dirLocal.z) : Math.sign(dirLocal.z || 1));
          const out = new Vector3(ux, uy, kz).normalize();
          const inten = ray.intensity * L.efficiency * weights[idx] / sum;
          if (inten < opts.threshold) continue;
          emit(new Vector3(L.x, L.y, L.z), out, inten, ray.wavelength, ray.depth + 1, ray.fromSource, false, true);
        }
        break;
      }
      case 'detector': {
        // A detector is single-sided: its active face is local +Z. Only rays
        // arriving from the +Z half-space (i.e. travelling toward -Z) count.
        // The back of the housing is opaque, so it absorbs without recording.
        if (dirLocal.z < -1e-6) {
          let dh = detectorHits.get(rec.id);
          if (!dh) {
            dh = {
              count: 0, displayCount: 0, power: 0, peak: 0,
              sx: 0, sy: 0, sxx: 0, syy: 0,
              wlMin: Infinity, wlMax: -Infinity,
            };
            detectorHits.set(rec.id, dh);
          }
          dh.count++;
          const hitBase = ray.baseIntensity ?? ray.intensity;
          const displayFloor = hitBase * Math.max(0, Number(opts.detectorDisplayFloor) || 0);
          if (ray.intensity >= Math.max(1e-9, displayFloor)) dh.displayCount++;
          dh.power += ray.intensity;
          dh.peak = Math.max(dh.peak, ray.intensity);
          dh.sx += L.x * ray.intensity;
          dh.sy += L.y * ray.intensity;
          dh.sxx += L.x * L.x * ray.intensity;
          dh.syy += L.y * L.y * ray.intensity;
          if (ray.wavelength < dh.wlMin) dh.wlMin = ray.wavelength;
          if (ray.wavelength > dh.wlMax) dh.wlMax = ray.wavelength;
          dh.hits = dh.hits || [];
          if (!dh.hits) dh.hits = [];
          if (dh.hits.length < opts.maxDetectorHits) {
            dh.hits.push({
              x: L.x, y: L.y, wl: ray.wavelength, intensity: ray.intensity,
              baseIntensity: hitBase, ghost: !!ray.ghost, important: !!ray.important,
            });
          }
        }
        absorbed++;
        break;
      }
      case 'grin': {
        // Numeric integration inside a radial GRIN cylinder.
        const a = L.grinA, Lg = L.grinL;
        const entering = outwardDot < 0;
        const nSurface = cauchyN(obj.params.n || 1.6, obj.params.dispersion || 0, ray.wavelength);
        if (!entering) {
          // Starting inside / exiting: apply normal refraction from glass to air.
          const n = facingN;
          const cosi = Math.max(0, -dirLocal.dot(n));
          const k = 1 - (nSurface * nSurface) * (1 - cosi * cosi);
          if (k > 0) {
            const cost = Math.sqrt(k);
            const out = dirLocal.clone().multiplyScalar(nSurface).add(n.clone().multiplyScalar(nSurface * cosi - cost)).normalize();
            emit(new Vector3(L.x, L.y, L.z), out, ray.intensity, ray.wavelength);
          }
          break;
        }
        // Refract into the rod at the end face.
        const normal = new Vector3(0, 0, L.outward < 0 ? -1 : 1);
        const nIn = normal.clone().negate();
        const cosi = Math.max(0, dirLocal.dot(nIn));
        const eta = 1 / nSurface;
        const k = 1 - eta * eta * (1 - cosi * cosi);
        if (k <= 0) break;
        const cost = Math.sqrt(k);
        let dir = dirLocal.clone().multiplyScalar(eta).add(nIn.clone().multiplyScalar(eta * cosi - cost)).normalize();
        let pos = new Vector3(L.x, L.y, L.z);
        let wlDir = dir.clone();
        let escaped = false;
        const step = 0.55;
        const maxIter = Math.ceil((Lg * 3 + 12) / step);
        for (let it = 0; it < maxIter; it++) {
          const r = Math.hypot(pos.x, pos.y);
          if (r > a - 0.02) { escaped = true; break; }
          const nn = grinN(obj, ray.wavelength, Math.max(0.001, r));
          const grad = new Vector3(-2 * (obj.params.deltaN || 0.02) * pos.x / (a * a), -2 * (obj.params.deltaN || 0.02) * pos.y / (a * a), 0);
          const accel = grad.clone().addScaledVector(dir, -grad.dot(dir)).multiplyScalar(1 / nn);
          const newDir = dir.clone().addScaledVector(accel, step).normalize();
          const newPos = pos.clone().addScaledVector(newDir, step);
          if (newPos.z < -Lg / 2) {
            const f = (pos.z + Lg / 2) / (pos.z - newPos.z || 1e-9);
            const hitP = pos.clone().lerp(newPos, Math.max(0, f));
            addSegment(pos.clone().applyMatrix4(m.m), hitP.clone().applyMatrix4(m.m), ray.intensity, ray.wavelength, ray.depth, rec.id, 'ray', ray.baseIntensity ?? ray.intensity, !!ray.ghost);
            pos = hitP;
            dir = newDir.clone();
            escaped = false;
            break;
          }
          if (newPos.z > Lg / 2) {
            const f = (Lg / 2 - pos.z) / (newPos.z - pos.z || 1e-9);
            const hitP = pos.clone().lerp(newPos, Math.max(0, f));
            addSegment(pos.clone().applyMatrix4(m.m), hitP.clone().applyMatrix4(m.m), ray.intensity, ray.wavelength, ray.depth, rec.id, 'ray', ray.baseIntensity ?? ray.intensity, !!ray.ghost);
            pos = hitP;
            dir = newDir.clone();
            escaped = true;
            break;
          }
          addSegment(pos.clone().applyMatrix4(m.m), newPos.clone().applyMatrix4(m.m), ray.intensity, ray.wavelength, ray.depth, rec.id, 'ray', ray.baseIntensity ?? ray.intensity, !!ray.ghost);
          pos.copy(newPos);
          dir.copy(newDir);
          if (it === maxIter - 1) escaped = true;
        }
        if (escaped && Math.hypot(pos.x, pos.y) > a - 0.03) {
          // Hits the rough side wall: treat as scattered/absorbed.
          absorbed++;
          break;
        }
        const outward = pos.z > 0 ? new Vector3(0, 0, 1) : new Vector3(0, 0, -1);
        const n2 = grinN(obj, ray.wavelength, Math.hypot(pos.x, pos.y));
        // Orient the interface normal against the outgoing ray.
        const nOut = dir.dot(outward) > 0 ? outward.clone().negate() : outward;
        const cosi2 = Math.max(0, -dir.dot(nOut));
        const eta2 = n2 / 1;
        const k2 = 1 - eta2 * eta2 * (1 - cosi2 * cosi2);
        if (k2 <= 0) break;
        const cost2 = Math.sqrt(k2);
        const out = dir.clone().multiplyScalar(eta2)
          .add(nOut.clone().multiplyScalar(eta2 * cosi2 - cost2)).normalize();
        emit(pos, out, ray.intensity, ray.wavelength);
        break;
      }
      case 'absorb':
      default:
        absorbed++;
        break;
    }
  }

  // Shape detector statistics into UI-friendly values.
  for (const [id, dh] of detectorHits) {
    const power = Math.max(dh.power, 1e-12);
    const mx = dh.sx / power;
    const my = dh.sy / power;
    dh.meanX = mx;
    dh.meanY = my;
    dh.rmsX = Math.sqrt(Math.max(0, dh.sxx / power - mx * mx));
    dh.rmsY = Math.sqrt(Math.max(0, dh.syy / power - my * my));
    dh.maxWavelength = dh.wlMax;
    dh.minWavelength = dh.wlMin;
  }

  return {
    segments,
    detectorHits,
    stats: {
      launched,
      processed,
      segments: segmentCount,
      absorbed,
      invalid,
      objectCount: active.length,
      sourceCount: active.filter(o => o.type.startsWith('source-')).length,
      truncated: queue.length > head || segmentCount >= opts.maxSegments,
      seedLimited,
      seedDecimated,
      wavelengthCapped,
      storedSegments: segments.length,
    },
    records,
  };
}

export function computeRuler(objects, id) {
  const obj = objects.find(o => o.id === id);
  if (!obj) return 0;
  return obj.params?.length || 0;
}

export default { traceScene, wavelengthToRGB, wavelengthCss, cauchyN, lensGeometry, DEFAULT_SPECTRUM };

