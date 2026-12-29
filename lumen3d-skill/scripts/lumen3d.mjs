#!/usr/bin/env node
/* Lumen3D skill CLI — compact scene compiler, validator, headless tracer, previewer.
 *
 *   node scripts/lumen3d.mjs types [id...]
 *   node scripts/lumen3d.mjs build <file.lm3d|-> -o <scene.lumen3d.json>
 *   node scripts/lumen3d.mjs check <scene.json>
 *   node scripts/lumen3d.mjs trace <scene.lm3d|scene.json> [--strict]
 *   node scripts/lumen3d.mjs preview <scene.lm3d|scene.json> [--no-open]
 *   node scripts/lumen3d.mjs root
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseDSL, compileScene, checkScene, TYPE_ALIASES } from './dsl.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(SCRIPT_DIR, '..');
const HERE = path.resolve(SCRIPT_DIR, '..', '..', '..', '..'); // .dsh/skills/<name> -> project root

const err = msg => process.stderr.write(`${msg}\n`);
const out = msg => process.stdout.write(`${msg}\n`);

function findRoot() {
  const candidates = [];
  if (process.env.LUMEN3D_HOME) candidates.push(path.resolve(process.env.LUMEN3D_HOME));
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'config.json'), 'utf8'));
    if (cfg.simulatorRoot) candidates.push(path.resolve(SKILL_DIR, cfg.simulatorRoot));
  } catch { /* optional */ }
  const walk = start => {
    let dir = path.resolve(start);
    for (let i = 0; i < 8; i++) {
      candidates.push(dir);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  };
  walk(process.cwd());
  walk(SKILL_DIR);
  candidates.push(HERE);
  const seen = new Set();
  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    if (fs.existsSync(path.join(dir, 'src', 'catalog.js')) &&
        fs.existsSync(path.join(dir, 'src', 'engine.js')) &&
        fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return null;
}

const ROOT = findRoot();
if (!ROOT) {
  err('找不到 Lumen3D 项目（需要 src/catalog.js、src/engine.js、index.html）。');
  err('请设置 LUMEN3D_HOME，或在 skill 的 config.json 里写 simulatorRoot。');
  process.exit(2);
}

let catalogPromise = null;
async function getCatalog() {
  if (!catalogPromise) catalogPromise = import(pathToFileURL(path.join(ROOT, 'src', 'catalog.js')).href);
  return catalogPromise;
}

function argList(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o' || a === '--out') { flags.out = argv[++i]; }
    else if (a === '--stdout') flags.stdout = true;
    else if (a === '--strict') flags.strict = true;
    else if (a === '--no-open') flags.noOpen = true;
    else if (a === '--cap') flags.cap = Number(argv[++i]);
    else if (a === '--rays') flags.rays = Number(argv[++i]);
    else if (a.startsWith('--')) flags[a.slice(2)] = true;
    else if (a.startsWith('-')) { /* ignore */ }
    else pos.push(a);
  }
  return { pos, flags };
}

function readText(file) {
  if (file === '-') return fs.readFileSync(0, 'utf8');
  return fs.readFileSync(path.resolve(file), 'utf8');
}

function ensureParent(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
}

function printDiagnostics(label, list, max = 20) {
  for (const item of list.slice(0, max)) {
    const where = item.line ? `L${item.line}: ` : '';
    out(`${label} ${where}${item.message}`);
  }
  if (list.length > max) out(`${label} ...另有 ${list.length - max} 条`);
}

async function buildFromFile(file, { write = true, outFile = null, toStdout = false } = {}) {
  const catalog = await getCatalog();
  const text = readText(file);
  const parsed = parseDSL(text, catalog);
  const { scene, errors, warnings } = compileScene(parsed, catalog);
  if (errors.length) {
    printDiagnostics('ERROR', errors, 12);
    return { ok: false, scene, errors, warnings };
  }
  const json = JSON.stringify(scene, null, 2);
  if (toStdout) out(json);
  if (write) {
    const dest = outFile || (file !== '-' ? path.resolve(file).replace(/\.(lm3d|txt)$/i, '') + '.lumen3d.json' : 'scene.lumen3d.json');
    ensureParent(dest);
    fs.writeFileSync(dest, json + '\n', 'utf8');
    out(`BUILT ${scene.objects.length} objects -> ${path.relative(process.cwd(), path.resolve(dest))}`);
  }
  printDiagnostics('WARN', warnings);
  return { ok: true, scene, errors, warnings, dest: write ? (outFile || (file !== '-' ? path.resolve(file).replace(/\.(lm3d|txt)$/i, '') + '.lumen3d.json' : 'scene.lumen3d.json')) : null };
}

async function loadSceneFile(file) {
  if (file === '-' || /\.lm3d$/i.test(file)) {
    const built = await buildFromFile(file, { write: false });
    return built.ok ? built.scene : null;
  }
  try {
    return JSON.parse(readText(file));
  } catch (e) {
    err(`ERROR 无法读取 JSON：${e.message}`);
    return null;
  }
}

const fmt = (v, n = 2) => (Number.isFinite(v) ? Number(v.toFixed(n)) : '—');

async function cmdTypes(args) {
  const catalog = await getCatalog();
  const { TOOLS, TOOL_LIST, TYPE_NAMES } = catalog;
  const ids = args.filter(a => !a.startsWith('-'));
  if (!ids.length) {
    out(`Lumen3D elements (${TOOL_LIST.length}) — id | 名称 | 参数`);
    for (const tool of TOOL_LIST) {
      out(`${tool.id} | ${tool.name} | ${tool.params.map(p => p.key).join(',')}`);
    }
    const aliasPairs = Object.entries(TYPE_ALIASES)
      .filter(([a]) => a !== TYPE_ALIASES[a])
      .map(([a, t]) => `${a}=${t}`);
    out(`Aliases: ${aliasPairs.join(' ')}`);
    out('用法: types <id...> 查看单个元件的范围、单位、默认值和选项。');
    return;
  }
  for (const id of ids) {
    const type = TYPE_ALIASES[id] || id;
    const tool = TOOLS[type];
    if (!tool) { err(`unknown type "${id}"`); continue; }
    out(`${tool.id} | ${tool.name} | ${tool.en}`);
    out(`  ${tool.desc}`);
    out(`  defaults: ${Object.entries(tool.defaults).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    for (const p of tool.params) {
      let line = `  ${p.key}: ${p.type}`;
      if (p.type === 'number') {
        const mn = Number.isFinite(p.min) ? p.min : '-∞';
        const mx = Number.isFinite(p.max) ? p.max : '∞';
        line += ` ${mn}..${mx}${p.unit ? ' ' + p.unit : ''} = ${tool.defaults[p.key]}`;
      } else if (p.type === 'select') {
        line += ` (${p.choices.map(c => c[0]).join('|')}) = ${tool.defaults[p.key]}`;
      } else if (p.type === 'boolean') {
        line += ` = ${tool.defaults[p.key]}`;
      } else {
        line += ` = ${JSON.stringify(tool.defaults[p.key])}`;
      }
      if (p.hint) line += ` — ${p.hint.replace(/\s+/g, ' ')}`;
      out(line);
    }
    void TYPE_NAMES;
  }
}

async function cmdBuild(file, flags) {
  if (!file) { err('用法: build <file.lm3d|-> [-o out.json]'); process.exit(2); }
  const result = await buildFromFile(file, {
    write: !flags.stdout || !!flags.out,
    outFile: flags.out || null,
    toStdout: !!flags.stdout,
  });
  if (!result.ok) process.exit(1);
}

async function cmdCheck(file) {
  if (!file) { err('用法: check <scene.json>'); process.exit(2); }
  const catalog = await getCatalog();
  const data = JSON.parse(readText(file));
  const { errors, warnings } = checkScene(data, catalog);
  if (errors.length) {
    printDiagnostics('ERROR', errors, 12);
    process.exit(1);
  }
  printDiagnostics('WARN', warnings, 10);
  out(`OK ${data.objects.length} objects, name="${data.name || ''}"`);
}

async function cmdTrace(file, flags) {
  if (!file) { err('用法: trace <scene.lm3d|scene.json>'); process.exit(2); }
  const scene = await loadSceneFile(file);
  if (!scene) process.exit(1);
  let engine;
  try {
    engine = await import(pathToFileURL(path.join(ROOT, 'src', 'engine.js')).href);
  } catch (e) {
    err(`ERROR 无法加载追迹引擎：${e.message}`);
    if (/Cannot find package 'three'/.test(e.message)) err(`在 ${ROOT} 运行 npm install 后再试。`);
    process.exit(1);
  }
  const t0 = performance.now();
  let result;
  try {
    result = engine.traceScene(scene.objects, {
      collectSegments: false,
      maxRays: flags.rays || 20000,
      maxSegments: 40000,
      maxDetectorHits: 6000,
      wavelengthCap: flags.cap || 64,
      seedBudget: 80000,
    });
  } catch (e) {
    err(`ERROR 追迹失败：${e.message}`);
    process.exit(1);
  }
  const ms = Math.round(performance.now() - t0);
  const st = result.stats;
  out(`TRACE ${scene.objects.length} objects, ${st.launched} rays, ${st.segments} segments, ${ms} ms`);
  if (st.truncated || st.seedLimited || st.seedDecimated) {
    out(`NOTE truncated=${st.truncated} seedLimited=${st.seedLimited} seedDecimated=${st.seedDecimated} (结果仍可用于判断光路是否通)`);
  }
  const byId = new Map(scene.objects.map(o => [o.id, o]));
  let hitTotal = 0;
  for (const [id, dh] of result.detectorHits) {
    const obj = byId.get(id);
    hitTotal += dh.count;
    const wl = dh.count ? `${fmt(dh.minWavelength, 0)}-${fmt(dh.maxWavelength, 0)}nm` : '—';
    out(`DET ${obj?.name || id}: hits=${dh.count} display=${dh.displayCount ?? dh.count} power=${dh.power.toExponential(2)} mean=(${fmt(dh.meanX)},${fmt(dh.meanY)})cm rms=${fmt(Math.hypot(dh.rmsX, dh.rmsY), 3)}cm wl=${wl}`);
  }
  const detectors = scene.objects.filter(o => o.type === 'detector');
  if (!detectors.length) {
    out('WARN 场景没有检测屏，无法验证光斑。');
  } else if (!hitTotal) {
    out('WARN 没有光线到达任何检测屏。检查：光源 dir、检测屏 look 是否朝向来光、元件是否在光路上。');
  }
  if (flags.strict && !hitTotal) process.exit(1);
}

function openExternal(target) {
  const platform = process.platform;
  let child;
  if (platform === 'win32') {
    child = spawn('rundll32', ['url.dll,FileProtocolHandler', target], { detached: true, stdio: 'ignore', windowsHide: true });
  } else if (platform === 'darwin') {
    child = spawn('open', [target], { detached: true, stdio: 'ignore' });
  } else {
    child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
  }
  child.unref();
}

async function cmdPreview(file, flags) {
  if (!file) { err('用法: preview <scene.lm3d|scene.json>'); process.exit(2); }
  const built = await loadSceneFile(file);
  if (!built) process.exit(1);
  const index = path.join(ROOT, 'index.html');
  const encoded = Buffer.from(JSON.stringify(built), 'utf8').toString('base64url');
  const fullUrl = `${pathToFileURL(index).href}#scene=${encoded}`;

  // Open a tiny local redirect page instead of the long fragment URL. Some
  // Windows launchers truncate the fragment or hit the command-line limit;
  // the browser then navigates internally and keeps #scene= intact.
  const redirect = path.join(os.tmpdir(), `lumen3d-preview-${process.pid}-${Date.now()}.html`);
  const html = `<!doctype html><meta charset="utf-8"><title>Lumen3D preview</title><script>location.replace(${JSON.stringify(fullUrl)});</script>`;
  fs.writeFileSync(redirect, html, 'utf8');
  const target = pathToFileURL(redirect).href;

  out(`PREVIEW ${path.relative(process.cwd(), file)} (${built.objects.length} objects)`);
  if (!flags.noOpen) openExternal(target);
}

function help() {
  out(`Lumen3D skill CLI
  types [id...]                 列出元件；给 id 时显示参数范围/单位/默认值
  build <file.lm3d|-> [-o out]  编译 DSL 为 .lumen3d.json
  check <scene.json>            检查已有场景
  trace <file> [--strict]       无界面追迹，输出检测屏摘要
  preview <file>                在浏览器打开场景（--no-open 只生成）
  root                          显示解析到的 Lumen3D 项目路径`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv.shift();
  const { pos, flags } = argList(argv);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return help();
  if (cmd === 'root') return out(ROOT);
  if (cmd === 'types') return cmdTypes(pos);
  if (cmd === 'build') return cmdBuild(pos[0], flags);
  if (cmd === 'check') return cmdCheck(pos[0]);
  if (cmd === 'trace') return cmdTrace(pos[0], flags);
  if (cmd === 'preview' || cmd === 'open') return cmdPreview(pos[0], flags);
  err(`未知命令 "${cmd}"`);
  help();
  process.exit(2);
}

main().catch(e => {
  err(`ERROR ${e.stack || e.message}`);
  process.exit(1);
});
