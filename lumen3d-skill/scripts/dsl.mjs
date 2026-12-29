/* Lumen3D skill — compact scene DSL parser/compiler.
 * Pure JS: no dependency on three.js or the browser app.
 * Parameter schemas and defaults come from the simulator's src/catalog.js.
 */

export const TYPE_ALIASES = {
  ray: 'source-ray',
  beam: 'source-beam',
  broadband: 'source-broadband',
  wide: 'source-broadband',
  point: 'source-point',
  cone: 'source-cone',
  mirror: 'mirror-plane',
  'plane-mirror': 'mirror-plane',
  spherical: 'mirror-spherical',
  'sphere-mirror': 'mirror-spherical',
  parabola: 'mirror-parabolic',
  'parabolic-mirror': 'mirror-parabolic',
  'ideal-mirror': 'mirror-ideal',
  splitter: 'splitter',
  bs: 'splitter',
  dichroic: 'dichroic',
  glass: 'glass-plane',
  plate: 'glass-plane',
  ball: 'glass-ball',
  'ball-lens': 'glass-ball',
  lens: 'lens-spherical',
  asphere: 'lens-aspheric',
  'aspheric-lens': 'lens-aspheric',
  'ideal-lens': 'lens-ideal',
  'cyl-lens': 'lens-cylindrical',
  cylindrical: 'lens-cylindrical',
  prism: 'prism',
  grin: 'glass-grin',
  freeform: 'custom-glass',
  'freeform-glass': 'custom-glass',
  blocker: 'blocker-plane',
  'rect-blocker': 'blocker-plane',
  'disk-blocker': 'blocker-disk',
  aperture: 'aperture',
  'rect-aperture': 'aperture-rect',
  grating: 'grating',
  detector: 'detector',
  screen: 'detector',
  ruler: 'ruler',
  protractor: 'protractor',
  label: 'label',
  arrow: 'arrow',
  surface: 'custom-mirror',
  'custom-mirror': 'custom-mirror',
};

export const PARAM_ALIASES = {
  w: 'width',
  h: 'height',
  d: 'diameter',
  f: 'focalLength',
  wl: 'wavelength',
  div: 'divergence',
  bright: 'brightness',
  spec: 'spectrum',
  trans: 'transmission',
  refl: 'reflectivity',
  thick: 'thickness',
  len: 'length',
  lines: 'lineDensity',
  orders: 'orderCount',
  eff: 'efficiency',
  disp: 'dispersion',
  apex: 'apexAngle',
  delta: 'deltaN',
  hole: 'holeDiameter',
  holew: 'holeWidth',
  holeh: 'holeHeight',
  grid: 'showGrid',
  heat: 'showHeatmap',
  ticks: 'showTicks',
  start: 'wlStart',
  end: 'wlEnd',
  count: 'count',
};

const norm = s => String(s).toLowerCase().replace(/[_\-\s]/g, '');
const unquote = t => String(t).replace(/^\u0001/, '');

function tokenize(line) {
  const out = [];
  let cur = '';
  let quote = null;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      if (!cur) quoted = true;
      quote = c;
      continue;
    }
    if (c === '#' && cur === '') break;
    if (/\s/.test(c)) {
      if (cur) { out.push((quoted ? '\u0001' : '') + cur); cur = ''; quoted = false; }
      continue;
    }
    cur += c;
  }
  if (quote) throw new Error('未闭合的引号');
  if (cur) out.push((quoted ? '\u0001' : '') + cur);
  return out;
}

function parseTuple(text, n, what) {
  const parts = String(text).split(',').map(s => s.trim());
  if (parts.length !== n || parts.some(s => s === '')) {
    throw new Error(`${what} 需要 ${n} 个逗号分隔的数字，收到 "${text}"`);
  }
  const nums = parts.map(Number);
  if (nums.some(v => !Number.isFinite(v))) throw new Error(`${what} 含非数字："${text}"`);
  return nums;
}

function parseCamera(tokens) {
  const joined = tokens.join('');
  const [a, b] = joined.split('>');
  if (!a || !b) throw new Error('@camera 格式为 pos>target，例如 26,20,-24>0,4,0');
  return { pos: parseTuple(a, 3, '@camera pos'), target: parseTuple(b, 3, '@camera target') };
}

/** Direction of local +Z expressed as XYZ Euler degrees (matches three.js). */
export function dirToEuler(dir) {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(len > 0)) throw new Error('方向向量不能为零');
  const x = dir[0] / len, y = dir[1] / len, z = dir[2] / len;
  const dot = z;
  let qx, qy, qz, qw;
  if (dot < -0.999999) {
    qx = 0; qy = -1; qz = 0; qw = 0;
  } else {
    qx = -y; qy = x; qz = 0; qw = 1 + dot;
    const ql = Math.hypot(qx, qy, qz, qw) || 1;
    qx /= ql; qy /= ql; qz /= ql; qw /= ql;
  }
  const rx = Math.atan2(2 * (qw * qx - qy * qz), 1 - 2 * (qx * qx + qy * qy));
  const ry = Math.asin(Math.max(-1, Math.min(1, 2 * (qx * qz + qw * qy))));
  const rz = Math.atan2(2 * (qw * qz - qx * qy), 1 - 2 * (qy * qy + qz * qz));
  const deg = v => {
    const d = v * 180 / Math.PI;
    return Math.abs(d) < 1e-7 ? 0 : Math.round(d * 1000) / 1000;
  };
  return [deg(rx), deg(ry), deg(rz)];
}

function parseBool(v, key, line) {
  const s = String(v).toLowerCase();
  if (['true', 'yes', 'on', '1'].includes(s)) return true;
  if (['false', 'no', 'off', '0'].includes(s)) return false;
  throw new Error(`第 ${line} 行：${key} 需要布尔值（true/false），收到 "${v}"`);
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[m][n];
}

function suggest(word, choices) {
  let best = null, bestD = 99;
  for (const c of choices) {
    const d = levenshtein(norm(word), norm(c));
    if (d < bestD) { bestD = d; best = c; }
  }
  return bestD <= Math.max(2, Math.ceil(norm(word).length * 0.4)) ? best : null;
}

/** Parse the textual DSL into raw objects. */
export function parseDSL(text, catalog) {
  const tools = catalog.TOOLS;
  const typeNames = Object.keys(tools);
  const result = { name: '', plane: 4.35, camera: null, objects: [], errors: [], warnings: [] };
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    let tokens;
    try { tokens = tokenize(raw); } catch (e) {
      result.errors.push({ line: lineNo, message: e.message });
      continue;
    }
    if (!tokens.length) continue;
    if (tokens[0].startsWith('@')) {
      const key = tokens[0].slice(1).toLowerCase();
      const rest = tokens.slice(1);
      try {
        if (key === 'name') result.name = rest.map(unquote).join(' ').trim();
        else if (key === 'plane' || key === 'height') {
          const v = Number(rest[0]);
          if (!Number.isFinite(v)) throw new Error('@plane 需要一个数字');
          result.plane = v;
        } else if (key === 'camera' || key === 'view') {
          result.camera = parseCamera(rest);
        } else {
          throw new Error(`未知指令 @${key}`);
        }
      } catch (e) {
        result.errors.push({ line: lineNo, message: e.message });
      }
      continue;
    }

    let type = tokens[0].toLowerCase().replace(/_/g, '-');
    type = TYPE_ALIASES[type] || type;
    if (!tools[type]) {
      const hint = suggest(type, typeNames);
      result.errors.push({ line: lineNo, message: `未知元件类型 "${tokens[0]}"${hint ? `，是不是 ${hint}？` : ''}` });
      continue;
    }
    let idx = 1;
    let name = '';
    const clean = unquote;
    // A quoted second token, or any token that is neither a position nor key=value, is the name.
    if (tokens[idx] && (tokens[idx].startsWith('\u0001') || (!tokens[idx].includes(',') && !tokens[idx].includes('=')))) {
      name = clean(tokens[idx++]);
    }
    let pos = null;
    if (tokens[idx] && !tokens[idx].includes('=') && clean(tokens[idx]).includes(',')) {
      try {
        const t = parseTuple(clean(tokens[idx]), clean(tokens[idx]).split(',').length, '位置');
        if (t.length === 2) pos = [t[0], result.plane, t[1]];
        else if (t.length === 3) pos = t;
        else throw new Error('位置需要 x,z 或 x,y,z');
        idx++;
      } catch (e) {
        result.errors.push({ line: lineNo, message: e.message });
        continue;
      }
    }
    if (!pos) {
      result.errors.push({ line: lineNo, message: '缺少位置：在类型/名称后写 x,z（同平面）或 x,y,z' });
      continue;
    }
    const object = { type, name, pos, line: lineNo, params: {}, dir: null, look: null, rot: null };
    let keyError = false;
    for (; idx < tokens.length; idx++) {
      const tok = unquote(tokens[idx]);
      const eq = tok.indexOf('=');
      if (eq < 1) {
        result.errors.push({ line: lineNo, message: `无法识别的参数 "${tok}"（应为 key=value）` });
        keyError = true;
        continue;
      }
      const key = tok.slice(0, eq);
      const value = tok.slice(eq + 1);
      try {
        if (key === 'dir') object.dir = parseTuple(value, 3, 'dir');
        else if (key === 'look' || key === 'face') object.look = parseTuple(value, 3, 'look');
        else if (key === 'rot') object.rot = parseTuple(value, 3, 'rot');
        else object.params[key] = value;
      } catch (e) {
        result.errors.push({ line: lineNo, message: e.message });
      }
    }
    if (object.dir && object.look) {
      result.errors.push({ line: lineNo, message: 'dir 与 look 只能二选一' });
      keyError = true;
    }
    if ((object.dir || object.look) && object.rot) {
      result.errors.push({ line: lineNo, message: 'dir/look 与 rot 只能二选一' });
      keyError = true;
    }
    if (!keyError) result.objects.push(object);
  }
  if (!result.name) result.name = '未命名光路';
  return result;
}

function findParam(schema, key) {
  const canonical = new Map(schema.map(s => [norm(s.key), s.key]));
  const aliased = PARAM_ALIASES[key] || PARAM_ALIASES[norm(key)];
  const target = canonical.get(norm(aliased || key));
  if (target) return schema.find(s => s.key === target);
  // "thickness" is called height on prisms.
  if (norm(key) === 'thick' || norm(key) === 'thickness') {
    const h = canonical.get('height');
    if (h) return schema.find(s => s.key === h);
  }
  return null;
}

/** Compile parsed DSL into a Lumen3D scene; returns { scene, errors, warnings }. */
export function compileScene(parsed, catalog) {
  const { TOOLS, resolveType } = catalog;
  const errors = [...parsed.errors];
  const warnings = [...parsed.warnings];
  const objects = [];
  const usedNames = new Set();
  const opticalTypes = ['ruler', 'protractor', 'label', 'arrow'];

  parsed.objects.forEach((raw, index) => {
    const line = raw.line;
    const type = resolveType(raw.type);
    const tool = TOOLS[type];
    if (!tool) {
      errors.push({ line, message: `未知元件类型 "${raw.type}"` });
      return;
    }
    const params = { ...tool.defaults };
    if (raw.type === 'dichroic') params.dichroic = true;
    const schemaByNorm = new Map(tool.params.map(s => [norm(s.key), s]));
    for (const [rawKey, rawValue] of Object.entries(raw.params)) {
      const schema = findParam(tool.params, rawKey);
      if (!schema) {
        const hint = suggest(rawKey, tool.params.map(s => s.key));
        errors.push({ line, message: `${tool.id} 没有参数 "${rawKey}"${hint ? `，可用 ${hint}` : ''}` });
        continue;
      }
      try {
        if (schema.type === 'number') {
          const v = Number(rawValue);
          if (!Number.isFinite(v)) throw new Error(`${schema.key} 需要数字，收到 "${rawValue}"`);
          let clamped = v;
          if (Number.isFinite(schema.min)) clamped = Math.max(schema.min, clamped);
          if (Number.isFinite(schema.max)) clamped = Math.min(schema.max, clamped);
          if (clamped !== v) warnings.push({ line, message: `${schema.key}=${v} 超出范围 ${schema.min}…${schema.max}，已夹到 ${clamped}` });
          params[schema.key] = clamped;
        } else if (schema.type === 'boolean') {
          params[schema.key] = parseBool(rawValue, schema.key, line);
        } else if (schema.type === 'select') {
          const choices = schema.choices.map(c => c[0]);
          const hit = choices.find(c => norm(c) === norm(rawValue));
          if (!hit) throw new Error(`${schema.key} 只能是 ${choices.join(' / ')}，收到 "${rawValue}"`);
          params[schema.key] = hit;
        } else {
          params[schema.key] = String(rawValue);
        }
      } catch (e) {
        errors.push({ line, message: e.message });
      }
    }

    let rot = raw.rot;
    try {
      if (raw.dir) rot = dirToEuler(raw.dir);
      else if (raw.look) {
        const d = [raw.look[0] - raw.pos[0], raw.look[1] - raw.pos[1], raw.look[2] - raw.pos[2]];
        rot = dirToEuler(d);
      }
    } catch (e) {
      errors.push({ line, message: e.message });
    }
    rot = rot || [0, 0, 0];

    let name = (raw.name || tool.name || type).trim().slice(0, 60);
    if (usedNames.has(name)) {
      let n = 2;
      while (usedNames.has(`${name} ${n}`)) n++;
      name = `${name} ${n}`;
    }
    usedNames.add(name);

    if (raw.pos[1] < 0) warnings.push({ line, message: `${tool.id} 在光学台下方（y<0），光线会被台面吸收` });
    if (Math.abs(raw.pos[0]) > 1000 || Math.abs(raw.pos[2]) > 1000) {
      warnings.push({ line, message: `${tool.id} 的 x/z 超出 ±1000 cm 常用范围` });
    }

    objects.push({
      id: `o_${index + 1}`,
      type,
      name,
      x: raw.pos[0],
      y: raw.pos[1],
      z: raw.pos[2],
      rx: rot[0],
      ry: rot[1],
      rz: rot[2],
      visible: true,
      locked: false,
      params,
    });
  });

  if (!objects.some(o => o.type.startsWith('source-'))) {
    warnings.push({ line: 0, message: '场景没有光源，光线追迹不会产生任何光' });
  }
  if (!objects.some(o => o.type === 'detector')) {
    warnings.push({ line: 0, message: '场景没有检测屏，无法观测光斑/光谱' });
  }

  // Detector facing check: +Z must point roughly toward a source.
  const sources = objects.filter(o => o.type.startsWith('source-'));
  for (const det of objects.filter(o => o.type === 'detector')) {
    if (!sources.length) continue;
    const eulerToDir = (rx, ry, rz) => {
      const cx = Math.cos(rx * Math.PI / 180), sx = Math.sin(rx * Math.PI / 180);
      const cy = Math.cos(ry * Math.PI / 180), sy = Math.sin(ry * Math.PI / 180);
      // Three.js XYZ Euler: R = Rx * Ry * Rz applied to (0,0,1); Rz does not move +Z.
      void rz;
      return [sy, -sx * cy, cx * cy];
    };
    const n = eulerToDir(det.rx, det.ry, det.rz);
    let closest = null, best = Infinity;
    for (const s of sources) {
      const dist = Math.hypot(s.x - det.x, s.y - det.y, s.z - det.z);
      if (dist < best) { best = dist; closest = s; }
    }
    if (closest) {
      const v = [closest.x - det.x, closest.y - det.y, closest.z - det.z];
      const dot = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
      if (dot < 0) {
        warnings.push({
          line: 0,
          message: `检测屏「${det.name}」正面（+Z）背对最近的光源「${closest.name}」；加 look=${closest.x},${closest.y},${closest.z} 或翻转 180°`,
        });
      }
    }
  }

  // Ruler/label-only scenes are legal but useless for tracing.
  if (objects.length && objects.every(o => opticalTypes.includes(o.type))) {
    warnings.push({ line: 0, message: '场景只有辅助元件，没有可追迹的光学元件' });
  }

  return {
    scene: {
      app: 'Lumen3D',
      version: 1,
      name: parsed.name || '未命名光路',
      ...(parsed.camera ? { camera: parsed.camera } : {}),
      objects,
    },
    errors,
    warnings,
  };
}

/** Validate an existing scene object (hand-written JSON). */
export function checkScene(data, catalog) {
  const errors = [];
  const warnings = [];
  if (!data || typeof data !== 'object') return { errors: [{ line: 0, message: '不是 JSON 对象' }], warnings };
  if (!Array.isArray(data.objects)) return { errors: [{ line: 0, message: '缺少 objects 数组' }], warnings };
  const { TOOLS } = catalog;
  const seen = new Set();
  data.objects.forEach((o, i) => {
    const where = `objects[${i}]`;
    if (!o || typeof o !== 'object') { errors.push({ line: 0, message: `${where} 不是对象` }); return; }
    const type = o.type === 'dichroic' ? 'splitter' : o.type;
    if (!TOOLS[type]) { errors.push({ line: 0, message: `${where}: 未知 type "${o.type}"` }); return; }
    if (o.id && seen.has(o.id)) warnings.push({ line: 0, message: `${where}: id 重复 "${o.id}"` });
    if (o.id) seen.add(o.id);
    for (const k of ['x', 'y', 'z', 'rx', 'ry', 'rz']) {
      if (!Number.isFinite(Number(o[k]))) warnings.push({ line: 0, message: `${where}: ${k} 不是数字，应用会填默认值` });
    }
    const schema = TOOLS[type].params;
    for (const s of schema) {
      if (!(s.key in (o.params || {}))) warnings.push({ line: 0, message: `${where}: 缺少参数 ${s.key}，应用会用默认值` });
      else if (s.type === 'number' && !Number.isFinite(Number(o.params[s.key]))) {
        errors.push({ line: 0, message: `${where}: ${s.key} 需要数字` });
      }
    }
  });
  return { errors, warnings };
}
