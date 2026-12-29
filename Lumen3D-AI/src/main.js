/* Lumen3D — application shell, inspector, scene management and interactions. */
import { Euler, Quaternion, Vector3 } from 'three';
import { Viewport } from './viewport.js';
import { icon } from './icons.js';
import { initAIPanel } from './ai-panel.js';
import { initDetectorDock } from './detector-dock.js';
import {
  CATEGORIES, TOOLS, TOOL_LIST, resolveType, defaultParams, defaultHeight, isPolar,
  toolsByCategory,
} from './catalog.js';
import { PRESETS, presetScene } from './presets.js';
import {
  traceScene, wavelengthCss, compileSurfaceFormula, cauchyN, lensGeometry, parseWavelengthList,
  WAVELENGTH_MIN, WAVELENGTH_MAX,
} from './engine.js';

const STORAGE_KEY = 'lumen3d.scene.v1';
const SETTINGS_KEY = 'lumen3d.settings.v1';
const FILE_TYPES = [{ description: 'Lumen3D 场景文件', accept: { 'application/json': ['.json'] } }];
const APP_VERSION = 1;
const DEG = Math.PI / 180;
const VISUAL_WAVELENGTH_CAP = 128;
const DEFAULT_LIMITS = {
  wavelengthCap: VISUAL_WAVELENGTH_CAP,
  maxRays: 200000,
  maxSegments: 400000,
  seedBudget: 200000,
  maxDetectorHits: 100000,
  rayDisplayCap: 6000,
  detectorDisplayFloorPct: 3.5,
  spectrumMinRelPct: 5,
};
/* global __SPECTRUM_WORKER_SOURCE__, __SCAN_WORKER_SOURCE__ */
const SPECTRUM_WORKER_SOURCE = typeof __SPECTRUM_WORKER_SOURCE__ !== 'undefined'
  ? __SPECTRUM_WORKER_SOURCE__ : '';
const SCAN_WORKER_SOURCE = typeof __SCAN_WORKER_SOURCE__ !== 'undefined'
  ? __SCAN_WORKER_SOURCE__ : '';
let spectrumWorker = null;
let spectrumWorkerUrl = null;
let scanWorker = null;
let scanWorkerUrl = null;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  name: '球面透镜聚焦',
  objects: [],
  selectedId: null,
  selectedIds: [],
  selectedGroupId: null,
  groupAxisMode: 'world',
  groupReferenceId: '',
  camera: null,
  presetId: 'lens',
  options: {
    grid: true, labels: true, rays: true, glow: true, autoRotate: false,
    paletteCollapsed: false,
    ...DEFAULT_LIMITS,
  },
  lastTrace: null,
  spectrumSettings: {},
  spectrumResults: {},
  spectrumRunning: null,
  spectrumTask: null,
  scanSettings: {},
  scanResults: {},
  scanRunning: null,
  scanTask: null,
  scanCancel: false,
  scanPaused: false,
  sceneVersion: 0,
  fileHandle: null,
  fileDirty: false,
  alignRef: {},
  editBaseline: null,
  undo: [],
  redo: [],
  dragTool: null,
  traceTimer: null,
  syncTimer: null,
  saveTimer: null,
  busy: false,
  fps: 0,
  helpShown: false,
};

let viewport;
let detectorDock;
let idCounter = 0;

function uid(prefix = 'o') {
  idCounter++;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function fmtNum(v, precision = 3) {
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 1000) return v.toFixed(0);
  const n = Number(v.toFixed(precision));
  return String(n);
}

function hydrateIcons(root = document) {
  $$('[data-icon]', root).forEach(el => {
    if (el.dataset.iconReady === '1') return;
    const name = el.dataset.icon;
    const size = Number(el.dataset.iconSize || (el.classList.contains('icon-btn') ? 16 : 15));
    el.innerHTML = icon(name, size);
    el.dataset.iconReady = '1';
  });
}

/* -------------------------------------------------------------------------- */
/* Scene helpers                                                              */
/* -------------------------------------------------------------------------- */

function deepClone(v) {
  if (typeof structuredClone === 'function') return structuredClone(v);
  return JSON.parse(JSON.stringify(v));
}

function snapshot() {
  return JSON.stringify({
    name: state.name,
    objects: state.objects,
    selectedId: state.selectedId,
  });
}

function restore(snap) {
  let data;
  try { data = JSON.parse(snap); } catch (_) { return; }
  state.name = data.name || '未命名场景';
  state.objects = data.objects || [];
  state.selectedId = data.selectedId && state.objects.some(o => o.id === data.selectedId)
    ? data.selectedId : null;
  $('#scene-name').value = state.name;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  scheduleAutosave();
}

function pushUndo() {
  const snap = snapshot();
  if (state.undo[state.undo.length - 1] === snap) return;
  state.undo.push(snap);
  if (state.undo.length > 80) state.undo.shift();
  state.redo = [];
  updateHistoryButtons();
}

function beginEdit() {
  if (!state.editBaseline) state.editBaseline = snapshot();
}

function endEdit() {
  const base = state.editBaseline;
  state.editBaseline = null;
  if (!base) return;
  if (base !== snapshot()) {
    state.undo.push(base);
    if (state.undo.length > 80) state.undo.shift();
    state.redo = [];
    updateHistoryButtons();
    scheduleAutosave();
  }
}

function undo() {
  if (!state.undo.length) return;
  state.redo.push(snapshot());
  const snap = state.undo.pop();
  restore(snap);
  updateHistoryButtons();
  toast('已撤销');
}

function redo() {
  if (!state.redo.length) return;
  state.undo.push(snapshot());
  const snap = state.redo.pop();
  restore(snap);
  updateHistoryButtons();
  toast('已重做');
}

function updateHistoryButtons() {
  const bu = $('#btn-undo');
  const br = $('#btn-redo');
  if (bu) bu.disabled = !state.undo.length;
  if (br) br.disabled = !state.redo.length;
}

function setSceneName(name) {
  state.name = name || '未命名场景';
  const el = $('#scene-name');
  if (el && el.value !== state.name) el.value = state.name;
  markDirty();
  scheduleAutosave();
}

function nextObjectName(type, paletteId = type) {
  const base = (TOOLS[paletteId] || TOOLS[type] || { name: '元件' }).name;
  const used = new Set(state.objects.map(o => o.name));
  let n = 1;
  while (used.has(base === '分束镜' ? `${base} ${n}` : `${base} ${n}`)) n++;
  return `${base} ${n}`;
}

function findFreeSpot(type) {
  const target = type.startsWith('source-') ? [-10, -8] : [0, 0];
  const step = 3.2;
  const occupied = state.objects.filter(o => !['label', 'arrow'].includes(o.type));
  const candidates = [];
  for (let ring = 0; ring < 7; ring++) {
    for (let ix = -ring; ix <= ring; ix++) {
      for (let iz = -ring; iz <= ring; iz++) {
        if (ring > 0 && Math.max(Math.abs(ix), Math.abs(iz)) !== ring) continue;
        candidates.push([target[0] + ix * step, target[1] + iz * step]);
      }
    }
  }
  for (const [x, z] of candidates) {
    if (Math.abs(x) > 22 || Math.abs(z) > 22) continue;
    if (occupied.every(o => Math.hypot((o.x || 0) - x, (o.z || 0) - z) > 3.6)) return { x, z };
  }
  return { x: target[0], z: target[1] };
}

function addObject(paletteId, point = null, opts = {}) {
  const palette = TOOLS[paletteId];
  if (!palette) return null;
  const type = resolveType(paletteId);
  const tool = TOOLS[paletteId];
  const spot = point ? { x: point.x, z: point.z } : findFreeSpot(type);
  const y = defaultHeight(type);
  let rot = [0, 0, 0];
  if (type === 'ruler' || type === 'protractor') rot = [-90, 0, 0];
  const name = nextObjectName(type, paletteId);
  const params = { ...defaultParams(paletteId) };
  if (paletteId === 'dichroic') params.dichroic = true;
  if (type === 'label') params.label = '观察点';
  // New detector screens face the typical -Z direction from a +Z beam, so
  // they are immediately useful; the inspector can flip the face at any time.
  if (type === 'detector') rot = [0, 180, 0];
  const obj = {
    id: uid(),
    type,
    name,
    x: Number(spot.x.toFixed(2)),
    y,
    z: Number(spot.z.toFixed(2)),
    rx: rot[0], ry: rot[1], rz: rot[2],
    visible: true,
    locked: false,
    params,
  };
  pushUndo();
  state.objects.push(obj);
  state.selectedId = obj.id;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  document.body.classList.add('has-selection');
  if (window.innerWidth <= 1040) {
    document.body.classList.remove('palette-open');
    document.body.classList.add('inspector-open');
  }
  if (!opts.silent) toast(`已添加 ${name}`);
  return obj;
}

function duplicateSelected() {
  const obj = state.objects.find(o => o.id === state.selectedId);
  if (!obj) return;
  pushUndo();
  const copy = deepClone(obj);
  copy.id = uid();
  copy.name = `${obj.name} 副本`;
  copy.x = Math.min(24, (obj.x || 0) + 2.2);
  copy.z = Math.min(24, (obj.z || 0) + 2.2);
  state.objects.push(copy);
  state.selectedId = copy.id;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  toast('已复制元件');
}

function toggleGhost(obj = state.objects.find(o => o.id === state.selectedId)) {
  if (!obj) return;
  pushUndo();
  obj.ghosted = !obj.ghosted;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  toast(obj.ghosted ? `${obj.name} 已临时隐身，不参与追迹` : `${obj.name} 已恢复光学功能`);
}

function deleteSelected() {
  if (state.selectedGroupId) {
    deleteSelectedGroup();
    return;
  }
  const idx = state.objects.findIndex(o => o.id === state.selectedId);
  if (idx < 0) return;
  pushUndo();
  const name = state.objects[idx].name;
  state.objects.splice(idx, 1);
  state.selectedId = null;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  toast(`已删除 ${name}`);
}

function groupReferenceObject() {
  return state.objects.find(o => o.id === state.groupReferenceId && !o.groupId) || null;
}

function applyMultiOrGroupSelection() {
  if (state.selectedGroupId) {
    const members = state.objects.filter(o => o.groupId === state.selectedGroupId);
    if (!members.length) {
      state.selectedGroupId = null;
      state.selectedIds = [];
      viewport.setSelected(null, false);
      return;
    }
    state.selectedIds = members.map(o => o.id);
    viewport.setGroupSelection(
      state.selectedIds,
      groupReferenceObject(),
      state.groupAxisMode,
    );
    document.body.classList.add('has-selection');
    return;
  }
  if (state.selectedIds.length > 1) {
    viewport.setGroupSelection(
      state.selectedIds,
      groupReferenceObject(),
      state.groupAxisMode,
    );
    document.body.classList.add('has-selection');
  }
}

function selectGroup(groupId) {
  const members = state.objects.filter(o => o.groupId === groupId);
  if (!members.length) return;
  state.selectedGroupId = groupId;
  state.selectedIds = members.map(o => o.id);
  state.selectedId = null;
  viewport.setSelected(null, false);
  viewport.setGroupSelection(state.selectedIds, groupReferenceObject(), state.groupAxisMode);
  document.body.classList.add('has-selection');
  renderInspector();
  if (window.innerWidth <= 1040) document.body.classList.add('inspector-open');
}

function selectObject(id, additive = false) {
  if (additive && id) {
    const obj = state.objects.find(o => o.id === id);
    if (!obj) return;
    const ids = new Set(state.selectedIds);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    state.selectedGroupId = null;
    state.selectedIds = [...ids];
    state.selectedId = state.selectedIds.length === 1 ? state.selectedIds[0] : null;
    if (state.selectedIds.length === 1) {
      viewport.setSelected(state.selectedId, false);
    } else if (state.selectedIds.length > 1) {
      viewport.setSelected(null, false);
      viewport.setGroupSelection(state.selectedIds, groupReferenceObject(), state.groupAxisMode);
    } else {
      viewport.setSelected(null, false);
    }
    document.body.classList.toggle('has-selection', state.selectedIds.length > 0);
    renderInspector();
    return;
  }
  if (!id) {
    clearSelection();
    return;
  }
  const obj = state.objects.find(o => o.id === id);
  if (obj?.groupId) {
    selectGroup(obj.groupId);
    return;
  }
  if (state.selectedId === id && !state.selectedGroupId && state.selectedIds.length === 1) return;
  state.selectedGroupId = null;
  state.selectedIds = [id];
  state.selectedId = id;
  viewport.setSelected(id, false);
  document.body.classList.toggle('has-selection', !!id);
  renderInspector();
  if (id && window.innerWidth <= 1040) document.body.classList.add('inspector-open');
}

function clearSelection() {
  if (!state.selectedId && !state.selectedGroupId && !state.selectedIds.length) return;
  state.selectedId = null;
  state.selectedIds = [];
  state.selectedGroupId = null;
  viewport.setSelected(null, false);
  document.body.classList.remove('has-selection');
  renderInspector();
}

/* -------------------------------------------------------------------------- */
/* Viewport & tracing                                                         */
/* -------------------------------------------------------------------------- */

function combineSelected() {
  const ids = state.selectedIds.filter(id => state.objects.some(o => o.id === id));
  if (ids.length < 2) return;
  pushUndo();
  const groupId = `g_${uid()}`;
  for (const id of ids) {
    const obj = state.objects.find(o => o.id === id);
    if (obj) obj.groupId = groupId;
  }
  state.selectedGroupId = groupId;
  state.selectedIds = ids;
  state.selectedId = null;
  syncScene();
  renderInspector();
  toast(`已组合 ${ids.length} 个元件`);
}

function ungroupSelected() {
  if (!state.selectedGroupId) return;
  const groupId = state.selectedGroupId;
  const members = state.objects.filter(o => o.groupId === groupId);
  if (!members.length) return;
  pushUndo();
  for (const obj of members) obj.groupId = null;
  state.selectedGroupId = null;
  state.selectedId = members[0].id;
  state.selectedIds = [members[0].id];
  syncScene();
  renderInspector();
  toast('已解除组合');
}

function deleteSelectedGroup() {
  if (!state.selectedGroupId) return;
  const groupId = state.selectedGroupId;
  const members = state.objects.filter(o => o.groupId === groupId);
  if (!members.length) return;
  pushUndo();
  state.objects = state.objects.filter(o => o.groupId !== groupId);
  state.selectedGroupId = null;
  state.selectedIds = [];
  state.selectedId = null;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  toast(`已删除组合（${members.length} 个元件）`);
}

function syncScene() {
  viewport.setObjects(state.objects, state.selectedId);
  const hasGroup = !!state.selectedGroupId;
  const hasMulti = state.selectedIds.length > 1;
  document.body.classList.toggle('has-selection', !!state.selectedId || hasGroup || hasMulti);
  document.body.classList.toggle('is-empty', state.objects.length === 0);
  const sel = state.objects.find(o => o.id === state.selectedId);
  if (sel) viewport.setSelected(sel.id, false);
  if (hasGroup || hasMulti) applyMultiOrGroupSelection();
  syncTransformFields();
  detectorDock?.refresh();
  markDirty();
}

function scheduleSceneSync() {
  state.sceneVersion++;
  clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => {
    syncScene();
    scheduleTrace(30);
  }, 38);
}

function scheduleTrace(delay = 55) {
  clearTimeout(state.traceTimer);
  state.traceTimer = setTimeout(runTrace, delay);
  if (delay > 0) setBusy(true, '计算中');
}

function runTrace() {
  if (!state.objects) return;
  const t0 = performance.now();
  try {
    const limits = state.options;
    // BFS processes every seed before the branches they create. If the seed
    // budget is close to maxRays, a dense source can fill the whole frame with
    // source→first-surface segments and never reach the detector. Reserve at
    // least ~12 processed rays per seed so the main path can finish.
    const seedBudget = Math.min(
      Math.max(1000, Number(limits.seedBudget) || 200000),
      Math.max(1000, Math.floor((Number(limits.maxRays) || 200000) / 12)),
    );
    const result = traceScene(state.objects, {
      maxSegments: limits.maxSegments,
      maxRays: limits.maxRays,
      seedBudget,
      // The 3D view is a representative spectral sample. Tracing every source
      // wavelength would spend the frame near the first surface and never
      // reach downstream optics. The spectral scan keeps the full list.
      wavelengthCap: limits.wavelengthCap,
      maxDetectorHits: limits.maxDetectorHits,
      detectorDisplayFloor: Math.max(0, Number(limits.detectorDisplayFloorPct) || 0) / 100,
    });
    state.lastTrace = result;
    viewport.setTraceResult(result);
    detectorDock?.setTrace(result);
    const ms = performance.now() - t0;
    $('#stat-objects').textContent = state.objects.length;
    $('#stat-rays').textContent = result.segments.length;
    $('#status-mode').textContent = '就绪';
    setBusy(false);
    updateLiveReadouts();
    updateSceneStats();
    if (ms > 220) {
      // Keep long traces smooth; no toast spam, but expose timing in the result.
    }
    scheduleAutosave();
  } catch (err) {
    console.error(err);
    setBusy(false, '计算错误');
    $('#status-mode').textContent = '计算错误';
    toast(`光线追迹失败：${err.message}`, 'warn');
  }
}

function setBusy(busy, label = '计算中') {
  state.busy = busy;
  const pill = $('.status-pill');
  const mode = $('#status-mode');
  if (pill) pill.classList.toggle('busy', busy);
  if (mode) mode.textContent = busy ? label : '就绪';
}

/* -------------------------------------------------------------------------- */
/* Palette                                                                    */
/* -------------------------------------------------------------------------- */

function renderPalette(filter = '') {
  const q = filter.trim().toLowerCase();
  const host = $('#tool-groups');
  const all = [];
  let html = '';
  for (const cat of CATEGORIES) {
    const tools = toolsByCategory(cat.id).filter(t => {
      if (!q) return true;
      return [t.name, t.en, t.desc, t.id].some(s => s.toLowerCase().includes(q));
    });
    if (!tools.length) continue;
    all.push(...tools);
    const collapsed = !q && cat.id !== 'sources';
    html += `
      <div class="tool-group ${collapsed ? 'collapsed' : ''}" data-cat="${cat.id}">
        <button class="group-head" data-group-toggle="${cat.id}">
          <span class="group-left">${icon(cat.icon, 14)}<span>${cat.name}</span></span>
          <span class="g-chev">${icon('chevron', 13)}</span>
        </button>
        <div class="tool-grid">
          ${tools.map(t => `
            <button class="tool-card" draggable="true" data-tool="${t.id}" title="${escapeHtml(t.desc)}">
              <span class="tc-grip">⠿</span>
              <span class="tc-icon">${icon(t.icon, 25)}</span>
              <span class="tc-name">${t.name}</span>
              <span class="tc-en">${t.en}</span>
            </button>`).join('')}
        </div>
      </div>`;
  }
  if (!all.length) {
    html = `<div style="padding:28px 10px;text-align:center;color:var(--faint);font-size:10px;line-height:1.7">没有找到匹配的元件<br><button class="ghost-btn" id="clear-search" style="margin-top:10px;height:28px">清除搜索</button></div>`;
  }
  host.innerHTML = html;
  $('#tool-count').textContent = all.length;
  $$('.group-head', host).forEach(btn => {
    btn.addEventListener('click', () => {
      btn.closest('.tool-group').classList.toggle('collapsed');
    });
  });
  $$('.tool-card', host).forEach(card => {
    card.addEventListener('dragstart', ev => {
      const id = card.dataset.tool;
      state.dragTool = id;
      card.classList.add('dragging');
      ev.dataTransfer.effectAllowed = 'copy';
      ev.dataTransfer.setData('application/x-lumen-tool', id);
      ev.dataTransfer.setData('text/plain', id);
      $('#drop-title').textContent = `放置 ${TOOLS[id].name}`;
      $('#drop-overlay').classList.add('active');
    });
    card.addEventListener('dragend', () => {
      state.dragTool = null;
      card.classList.remove('dragging');
      $('#drop-overlay').classList.remove('active');
      viewport.hideDropMarker();
    });
    card.addEventListener('click', () => addObject(card.dataset.tool));
  });
  const clear = $('#clear-search');
  if (clear) clear.addEventListener('click', () => {
    $('#tool-search').value = '';
    renderPalette('');
    $('#tool-search').focus();
  });
}

/* -------------------------------------------------------------------------- */
/* Inspector                                                                  */
/* -------------------------------------------------------------------------- */

function paramValue(obj, key) {
  return obj.params?.[key];
}

function fieldHtml(obj, schema) {
  const val = paramValue(obj, schema.key);
  const hint = schema.hint ? `<div class="field-hint">${escapeHtml(schema.hint)}</div>` : '';
  const swatch = schema.key === 'wavelength' && Number.isFinite(Number(val))
    ? `<span class="wave-dot" style="background:${wavelengthCss(Number(val))};box-shadow:0 0 8px ${wavelengthCss(Number(val))}"></span>`
    : '';
  if (schema.type === 'number') {
    const min = Number.isFinite(schema.min) ? schema.min : -1000;
    const max = Number.isFinite(schema.max) ? schema.max : 1000;
    const step = schema.step || 0.1;
    const unit = schema.unit ? `<span class="suffix">${escapeHtml(schema.unit)}</span>` : '';
    const slider = schema.slider !== false && Number.isFinite(schema.min) && Number.isFinite(schema.max)
      ? `<div class="range-row">
          <input type="range" min="${min}" max="${max}" step="${step}" value="${Number(val) || 0}" data-range="${schema.key}" />
          <span class="range-val">${fmtNum(val, 2)}</span>
        </div>` : '';
    const spectrumKey = { wlStart: 'custom', wlEnd: 'custom', wlCount: 'custom', wlList: 'list' }[schema.key];
    const conditional = spectrumKey ? 'spectrum-option' : '';
    const monoConditional = schema.key === 'wavelength' ? 'data-spectrum-mono="1"' : '';
    const showIf = schema.showIf ? `data-show-if="${schema.showIf.key}=${schema.showIf.value}"` : '';
    return `
      <div class="field ${conditional}" ${conditional ? `data-spectrum-option="${spectrumKey}"` : ''} ${monoConditional} ${showIf}>
        <div class="field-head">
          <label class="field-label" for="p-${schema.key}">${swatch}${schema.label}</label>
        </div>
        <div class="input-wrap">
          <input id="p-${schema.key}" type="number" value="${Number.isFinite(Number(val)) ? Number(val) : 0}"
            step="${step}" data-param="${schema.key}" />
          ${unit}
        </div>
        ${slider}
        ${hint}
      </div>`;
  }
  if (schema.type === 'boolean') {
    return `
      <div class="toggle-row">
        <label class="field-label" for="p-${schema.key}">${schema.label}</label>
        <label class="switch">
          <input id="p-${schema.key}" type="checkbox" data-param="${schema.key}" ${val ? 'checked' : ''} />
          <span></span>
        </label>
      </div>${hint ? `<div class="field-hint" style="margin:-2px 0 9px">${escapeHtml(schema.hint)}</div>` : ''}`;
  }
  if (schema.type === 'select') {
    return `
      <div class="field">
        <div class="field-head"><label class="field-label">${schema.label}</label></div>
        <div class="select-wrap">
          <select data-param="${schema.key}">
            ${schema.choices.map(([v, l]) => `<option value="${escapeHtml(v)}" ${String(v) === String(val) ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
          </select>
        </div>
        ${hint}
      </div>`;
  }
  if (schema.type === 'text') {
    const preview = schema.key === 'wlList' ? '<div class="field-hint" data-wl-preview></div>' : '';
    return `
      <div class="field formula-input">
        <div class="field-head"><label class="field-label" for="p-${schema.key}">${schema.label}</label></div>
        <div class="input-wrap">
          <input id="p-${schema.key}" type="text" value="${escapeHtml(val ?? '')}" data-param="${schema.key}" placeholder="${escapeHtml(schema.placeholder || '')}" spellcheck="false" />
        </div>
        ${hint}${preview}
      </div>`;
  }
  return '';
}

function transformSection(obj) {
  const axes = [['x', 'X', 'cm'], ['y', 'Y', 'cm'], ['z', 'Z', 'cm']];
  const rots = [['rx', 'X', '°'], ['ry', 'Y', '°'], ['rz', 'Z', '°']];
  return `
    <div class="section">
      <div class="section-head"><span class="section-label">Transform</span><span class="section-note">场景坐标 · cm</span></div>
      <div class="vec-grid" style="margin-bottom:10px">
        ${axes.map(([key, label, unit]) => `
          <div class="vec-field">
            <div class="vec-label">${label} <span style="opacity:.6">${unit}</span></div>
            <div class="vec-input"><span>${label.toLowerCase()}</span><input type="number" step="0.1" value="${fmtNum(obj[key] || 0, 2)}" data-transform="${key}" /></div>
          </div>`).join('')}
      </div>
      <div class="vec-grid">
        ${rots.map(([key, label, unit]) => `
          <div class="vec-field">
            <div class="vec-label">R${label} <span style="opacity:.6">${unit}</span></div>
            <div class="vec-input"><span>r${label.toLowerCase()}</span><input type="number" step="1" value="${fmtNum(obj[key] || 0, 2)}" data-rotation="${key}" /></div>
          </div>`).join('')}
      </div>
      <div class="field-hint" style="margin-top:8px">拖动元件移动 · Shift+拖动改变高度 · Alt+拖动绕 Y 轴旋转</div>
    </div>`;
}

/* -------------------------------------------------------------------------- */
/* Alignment: orient / centre-offset relative to another element's plane      */
/* -------------------------------------------------------------------------- */

function objQuaternion(obj) {
  return new Quaternion().setFromEuler(new Euler(
    (obj.rx || 0) * DEG, (obj.ry || 0) * DEG, (obj.rz || 0) * DEG, 'XYZ'
  ));
}

function setObjectQuaternion(obj, q) {
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  obj.rx = e.x / DEG;
  obj.ry = e.y / DEG;
  obj.rz = e.z / DEG;
}

/** Local XY plane of an element in world space (normal = local +Z). */
function elementPlane(obj) {
  const q = objQuaternion(obj);
  return {
    origin: new Vector3(obj.x || 0, obj.y || 0, obj.z || 0),
    normal: new Vector3(0, 0, 1).applyQuaternion(q).normalize(),
    xAxis: new Vector3(1, 0, 0).applyQuaternion(q).normalize(),
    yAxis: new Vector3(0, 1, 0).applyQuaternion(q).normalize(),
  };
}

const ALIGN_DIRECTIONS = [
  ['ref-z', '参考法向 (+Z)'],
  ['ref-x', '参考 +X'],
  ['ref-y', '参考 +Y'],
  ['world-z', '世界 +Z'],
  ['world-x', '世界 +X'],
  ['world-y', '世界 +Y'],
];

function alignDirection(ref, key) {
  const plane = elementPlane(ref);
  switch (key) {
    case 'ref-x': return plane.xAxis;
    case 'ref-y': return plane.yAxis;
    case 'ref-z': return plane.normal;
    case 'world-x': return new Vector3(1, 0, 0);
    case 'world-y': return new Vector3(0, 1, 0);
    default: return new Vector3(0, 0, 1);
  }
}

/** Rotate `obj` so its plane is parallel (or perpendicular) to `ref`'s plane. */
function alignToReference(obj, ref, mode) {
  const plane = elementPlane(ref);
  const target = mode === 'perpendicular' ? plane.xAxis : plane.normal;
  const qCur = objQuaternion(obj);
  const nCur = new Vector3(0, 0, 1).applyQuaternion(qCur).normalize();
  setObjectQuaternion(obj, new Quaternion().setFromUnitVectors(nCur, target).multiply(qCur));
}

function normalMetrics(obj, ref) {
  const plane = elementPlane(ref);
  const nObj = new Vector3(0, 0, 1).applyQuaternion(objQuaternion(obj)).normalize();
  const delta = new Vector3(obj.x || 0, obj.y || 0, obj.z || 0).sub(plane.origin);
  const angle = Math.acos(Math.min(1, Math.max(-1, nObj.dot(plane.normal)))) / DEG;
  return { angle, distance: delta.dot(plane.normal), plane };
}

/** Move `obj` along the reference normal to a signed distance, keeping the tangential offset. */
function placeAtNormalDistance(obj, ref, distance) {
  const { plane } = normalMetrics(obj, ref);
  const p = new Vector3(obj.x || 0, obj.y || 0, obj.z || 0);
  const h = p.clone().sub(plane.origin).dot(plane.normal);
  p.addScaledVector(plane.normal, distance - h);
  obj.x = p.x; obj.y = p.y; obj.z = p.z;
}

/** Put the element's centre at reference centre + direction × distance. */
function alignCenterToReference(obj, ref, dirKey, distance) {
  const dir = alignDirection(ref, dirKey).clone().normalize();
  const origin = new Vector3(ref.x || 0, ref.y || 0, ref.z || 0);
  const target = origin.addScaledVector(dir, distance);
  obj.x = target.x;
  obj.y = target.y;
  obj.z = target.z;
}

function alignmentSection(obj) {
  const others = state.objects.filter(o => o.id !== obj.id &&
    !['ruler', 'protractor', 'label', 'arrow'].includes(o.type));
  if (!others.length) return '';
  const remembered = state.alignRef?.[obj.id];
  const refId = others.some(o => o.id === remembered) ? remembered : others[0].id;
  const options = others.map(o =>
    `<option value="${escapeHtml(o.id)}" ${o.id === refId ? 'selected' : ''}>${escapeHtml(o.name)}</option>`).join('');
  return `
    <div class="section">
      <div class="section-head"><span class="section-label">Align</span><span class="section-note">相对参考元件的平面</span></div>
      <div class="field">
        <div class="field-head"><label class="field-label">参考元件</label></div>
        <div class="select-wrap"><select data-align-ref>${options}</select></div>
      </div>
      <div class="align-readout" data-align-readout>—</div>
      <div class="align-row">
        <button class="ghost-btn" data-align="parallel" title="两个平面平行（法向同向）">平面平行</button>
        <button class="ghost-btn" data-align="perpendicular" title="本平面垂直于参考平面（法向正交）">平面垂直</button>
      </div>
      <div class="align-row">
        <div class="select-wrap" style="flex:1"><select data-align-dir>${ALIGN_DIRECTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
        <div class="input-wrap" style="flex:0 0 92px"><input type="number" step="0.5" value="0" data-align-distance /><span class="suffix">cm</span></div>
      </div>
      <div class="align-row">
        <button class="ghost-btn" data-align-center title="把本元件中心放到“参考中心 + 方向 × 距离”">中心对齐</button>
        <button class="ghost-btn" data-align-move title="只沿参考法向移动到该距离，切向位置不变">沿法向定位</button>
      </div>
      <label class="align-check"><input type="checkbox" data-align-face /> 中心对齐时同时使平面平行</label>
      <div class="field-hint">“平面”指元件的局部 XY 面，法向为局部 +Z。中心对齐按选定的方向与距离平移，可顺带把朝向也对齐。</div>
    </div>`;
}

function detectorNormal(obj) {
  const q = new Quaternion().setFromEuler(new Euler(
    (obj.rx || 0) * DEG, (obj.ry || 0) * DEG, (obj.rz || 0) * DEG, 'XYZ'
  ));
  return new Vector3(0, 0, 1).applyQuaternion(q).normalize();
}

function detectionInfoHtml(obj) {
  const n = detectorNormal(obj);
  const vec = `(${fmtNum(n.x, 2)}, ${fmtNum(n.y, 2)}, ${fmtNum(n.z, 2)})`;
  const isDetector = obj.type === 'detector';
  const isSource = obj.type.startsWith('source-');
  const title = isDetector
    ? '单面检测 · 仅正面（局部 +Z）'
    : isSource
      ? '有向光源 · 沿局部 +Z 出射'
      : '有正反 · 正面为局部 +Z';
  const copy = isDetector
    ? '只记录真正与局部 <b>+Z</b> 探测平面相交的光线；背面外壳遮光，不产生检测数据。透视视角中从屏幕前方或后方擦过、只是视觉上叠在屏幕上的光束不会计入光斑。'
    : isSource
      ? '光束沿元件的局部 <b>+Z</b> 方向发出；旋转元件即改变出射方向。'
      : obj.type === 'mirror-spherical' || obj.type === 'mirror-parabolic'
        ? '<b>凹面</b>为正面（局部 +Z 侧）：正面反射会聚，从背面（凸面）反射则发散，翻转 180° 后光路不同。'
        : obj.type === 'grating'
          ? '<b>正面</b>为局部 +Z 侧：透射光栅两面近似等效，反射光栅的有效工作面在正面。'
          : obj.type === 'prism'
            ? '<b>正面</b>沿局部 +Z：翻转 180° 会改变偏向方向与色散方向。'
            : obj.type === 'lens-spherical' || obj.type === 'lens-aspheric'
              ? '<b>正面</b>为局部 +Z 侧：前后表面半径 / 非球面系数不同，翻转 180° 会改变球差与等效焦距。'
              : '<b>正面</b>为局部 +Z 侧：前后表面不同，翻转 180° 会改变结果。';
  return `
    <div class="normal-card">
      <div class="normal-arrow">+Z</div>
      <div class="normal-copy">
        <b>${title}</b>
        <p>${copy}</p>
        <span class="normal-vector">局部 +Z 在世界坐标中的方向 ${vec}</span>
      </div>
      <button class="ghost-btn mini" data-flip-orientation title="绕局部 Y 轴旋转 180°">翻转 180°</button>
    </div>`;
}

function wavelengthLabel(nm) {
  const n = Number(nm);
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 1 : 2)} µm`;
  if (n >= 100) return `${Math.round(n)} nm`;
  return `${n.toFixed(1)} nm`;
}

function sourceSpectrumBounds(obj) {
  const p = obj.params || {};
  if (obj.type === 'source-broadband') {
    let a = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(p.wlStart) || 380));
    let b = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(p.wlEnd) || 780));
    if (b < a) [a, b] = [b, a];
    return { lo: a, hi: b };
  }
  if (obj.type === 'source-ray') {
    const w = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(p.wavelength) || 532));
    return { lo: w, hi: w };
  }
  if (p.spectrum === 'white') return { lo: 380, hi: 780 };
  if (p.spectrum === 'list') {
    const list = parseWavelengthList(p.wlList, 532);
    return { lo: Math.min(...list), hi: Math.max(...list) };
  }
  if (p.spectrum === 'custom') {
    let a = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(p.wlStart) || 380));
    let b = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(p.wlEnd) || 780));
    if (b < a) [a, b] = [b, a];
    return { lo: a, hi: b };
  }
  const w = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(p.wavelength) || 532));
  return { lo: w, hi: w };
}

function ensureSpectrumSettings(detector) {
  if (state.spectrumSettings[detector.id]) return state.spectrumSettings[detector.id];
  let lo = Infinity;
  let hi = -Infinity;
  for (const obj of state.objects) {
    if (obj.visible === false || obj.ghosted || !obj.type.startsWith('source-')) continue;
    const b = sourceSpectrumBounds(obj);
    lo = Math.min(lo, b.lo);
    hi = Math.max(hi, b.hi);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 380; hi = 780; }
  if (hi - lo < 0.01) {
    const pad = Math.max(1, lo * 0.03);
    lo = Math.max(WAVELENGTH_MIN, lo - pad);
    hi = Math.min(WAVELENGTH_MAX, hi + pad);
  }
  const settings = {
    start: Math.round(lo * 100) / 100,
    end: Math.round(hi * 100) / 100,
    samples: 601,
    continuous: true,
  };
  state.spectrumSettings[detector.id] = settings;
  return settings;
}

function spectrumChartHtml(detId, r) {
  if (!r) {
    return '<div class="spectrum-placeholder">点击上方按钮，以极大空间/波长采样密度测量当前检测屏上的光谱。</div>';
  }
  if (!r.bins || !r.hits) {
    return '<div class="spectrum-placeholder warn">没有测到落在正面的光线。请确认检测面朝向和光路，然后重新扫描。</div>';
  }
  const W = 300, H = 122, pl = 31, pr = 8, pt = 8, pb = 23;
  const base = H - pb;
  const maxP = Math.max(...r.bins, 1e-12);
  const n = r.bins.length;
  const xs = i => pl + (W - pl - pr) * (n <= 1 ? 0 : i / (n - 1));
  const ys = i => pt + (base - pt) * (1 - r.bins[i] / maxP);
  const linePoints = r.bins.map((_, i) => `${xs(i).toFixed(2)},${ys(i).toFixed(2)}`).join(' ');
  const area = `M ${xs(0).toFixed(2)} ${base} L ${linePoints.replaceAll(' ', ' L ')} L ${xs(n - 1).toFixed(2)} ${base} Z`;
  const peakI = r.bins.indexOf(maxP);
  const gid = `specgrad-${String(detId).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const stops = Array.from({ length: 11 }, (_, i) => {
    const t = i / 10;
    return `<stop offset="${t}" stop-color="${wavelengthCss(r.start + (r.end - r.start) * t)}"/>`;
  }).join('');
  const grid = [0, 0.25, 0.5, 0.75, 1].map(t => {
    const y = pt + (base - pt) * (1 - t);
    return `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" class="spec-grid"/>`;
  }).join('');
  return `
    <div class="spectrum-result">
      <div class="spectrum-chart-wrap">
        <svg class="spectrum-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="检测屏光谱">
          <defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="0">${stops}</linearGradient></defs>
          ${grid}
          <line x1="${xs(peakI)}" x2="${xs(peakI)}" y1="${pt}" y2="${base}" class="spec-peak"/>
          <path d="${area}" fill="url(#${gid})" opacity=".18"/>
          <polyline points="${linePoints}" fill="none" stroke="url(#${gid})" stroke-width="1.7" stroke-linejoin="round"/>
          <text x="${pl}" y="${H - 6}" class="spec-axis">${wavelengthLabel(r.start)}</text>
          <text x="${W - pr}" y="${H - 6}" text-anchor="end" class="spec-axis">${wavelengthLabel(r.end)}</text>
          <text x="${(W - pr + pl) / 2}" y="${H - 6}" text-anchor="middle" class="spec-axis">${wavelengthLabel((r.start + r.end) / 2)}</text>
          <text x="${pl - 4}" y="${pt + 4}" text-anchor="end" class="spec-axis">1</text>
          <text x="${pl - 4}" y="${base}" text-anchor="end" class="spec-axis">0</text>
        </svg>
      </div>
      <div class="result-row"><span>峰值波长</span><b>${wavelengthLabel(r.peakWavelength)}</b></div>
      <div class="result-row"><span>光谱质心</span><b>${wavelengthLabel(r.centroid)}</b></div>
      <div class="result-row"><span>FWHM（主峰）</span><b>${r.fwhm > 0 ? wavelengthLabel(r.fwhm) : '—'}</b></div>
      <div class="result-row"><span>波长采样 / 空间采样</span><b>${r.samples} / ≈${r.spatialRays}</b></div>
      <div class="result-row"><span>命中光线 / 初始光线</span><b>${r.hitCount} / ${r.launched}</b></div>
      <div class="result-row"><span>扫描耗时</span><b>${(r.elapsedMs / 1000).toFixed(2)} s</b></div>
      ${r.storedHits < r.hitCount ? `<div class="warn-inline">直方图使用了 ${r.storedHits} 个存储落点；统计仍按全部命中计算。</div>` : ''}
      ${(r.truncated || r.seedLimited) ? '<div class="warn-inline">本次扫描触及光线预算，部分样本被截断；可降低波长数后重试。</div>' : ''}
      ${r.sceneVersion !== state.sceneVersion ? '<div class="warn-inline">场景在扫描后已修改，这是之前场景的光谱结果；请重新扫描。</div>' : ''}
      <button class="ghost-btn spectrum-csv" data-spectrum-csv="${r.detectorId}">导出光谱 CSV</button>
    </div>`;
}

function spectrumSectionHtml(detector) {
  const s = ensureSpectrumSettings(detector);
  const result = state.spectrumResults[detector.id];
  const running = state.spectrumRunning === detector.id;
  return `
    <div class="section spectrum-section" id="spectrum-section">
      <div class="section-head">
        <span class="section-label">Spectral scan</span>
        <span class="section-note">单面 · 高密度</span>
      </div>
      <p class="spectrum-intro">对当前检测屏做一次独立的高密度光谱扫描：自动提高空间光线密度并逐波长采样，不会改变场景中的可见光线。</p>
      <div class="vec-grid spectrum-range-grid">
        <div class="vec-field">
          <div class="vec-label">起点 <span style="opacity:.6">nm</span></div>
          <div class="vec-input"><input type="number" min="${WAVELENGTH_MIN}" max="${WAVELENGTH_MAX}" step="1" value="${s.start}" data-spectrum-field="start" /></div>
        </div>
        <div class="vec-field">
          <div class="vec-label">终点 <span style="opacity:.6">nm</span></div>
          <div class="vec-input"><input type="number" min="${WAVELENGTH_MIN}" max="${WAVELENGTH_MAX}" step="1" value="${s.end}" data-spectrum-field="end" /></div>
        </div>
        <div class="vec-field">
          <div class="vec-label">波长数</div>
          <div class="vec-input"><input type="number" min="2" max="4096" step="1" value="${s.samples}" data-spectrum-field="samples" /></div>
        </div>
      </div>
      <label class="spectrum-continuous">
        <input type="checkbox" data-spectrum-toggle="continuous" ${s.continuous !== false ? 'checked' : ''} />
        <span>连续谱近似</span>
        <small>对离散波长列表按最小–最大范围均匀展开；关闭后只采样列表中的分立谱线。</small>
      </label>
      <div class="spectrum-estimate">自动高密度采样：光束约 17×17 个空间点，点/锥光源约 280 条；每个空间点按设定波长数展开，总初始光线通常为 3–20 万。</div>
      <button class="scan-btn" data-spectrum-run ${running ? 'disabled' : ''}>${running ? '高密度扫描中…' : '开始高密度光谱扫描'}</button>
      ${running ? '<div class="spectrum-running"><i></i><span>后台扫描中，界面仍可操作</span><button class="ghost-btn spectrum-cancel" data-spectrum-cancel>取消</button></div>' : ''}
      ${spectrumChartHtml(detector.id, result)}
    </div>`;
}

function buildSpectrumProbe(detectorId, start, end, samples, continuous = true) {
  const probe = deepClone(state.objects.filter(o => o.visible !== false && !o.ghosted));
  const sourceInfo = [];
  for (const obj of probe) {
    if (!obj.type.startsWith('source-')) continue;
    const p = obj.params || {};
    const b = sourceSpectrumBounds(obj);
    const lo = Math.max(start, b.lo);
    const hi = Math.min(end, b.hi);
    if (hi < lo) { obj.visible = false; continue; }
    // A discrete list has no power between its lines. In continuous mode we
    // deliberately treat it as a sampled band so the spectrometer can render
    // a quasi-continuous curve; turn this off to keep a true line spectrum.
    const broad = obj.type === 'source-broadband'
      || p.spectrum === 'white'
      || p.spectrum === 'custom'
      || (continuous && p.spectrum === 'list');
    if (broad) {
      if (obj.type !== 'source-broadband') p.spectrum = 'custom';
      p.wlStart = lo;
      p.wlEnd = hi;
      p.wlCount = samples;
    } else if (obj.type === 'source-ray') {
      const w = Number(p.wavelength) || 532;
      if (w < start || w > end) { obj.visible = false; continue; }
    }
    if (obj.type === 'source-beam' || obj.type === 'source-broadband') {
      p.count = 17;
    } else if (obj.type === 'source-point' || obj.type === 'source-cone') {
      p.count = 280;
    }
    sourceInfo.push({ obj, broad });
  }

  // Keep the wavelength axis fully sampled, but scale the spatial sampling so
  // the scan fits the scan budget (200k seeds × ~6 rays per seed).
  const maxSpatialTotal = Math.max(1, Math.floor(200000 / Math.max(1, samples)));
  const spatialOf = (o) => {
    if (o.type === 'source-beam' || o.type === 'source-broadband') {
      return (o.params.shape === 'rect' ? 1 : 0.785) * o.params.count ** 2;
    }
    if (o.type === 'source-point' || o.type === 'source-cone') return o.params.count;
    return 1;
  };
  const desired = sourceInfo.reduce((sum, s) => sum + spatialOf(s.obj), 0);
  const factor = desired > maxSpatialTotal ? maxSpatialTotal / desired : 1;
  for (const s of sourceInfo) {
    const p = s.obj.params;
    if (s.obj.type === 'source-beam' || s.obj.type === 'source-broadband') {
      p.count = Math.max(3, Math.floor(17 * Math.sqrt(factor)));
    } else if (s.obj.type === 'source-point' || s.obj.type === 'source-cone') {
      p.count = Math.max(40, Math.floor(280 * factor));
    }
  }
  const spatialRays = sourceInfo.reduce((sum, s) => sum + Math.max(1, Math.round(spatialOf(s.obj))), 0);
  return { probe, sourceInfo, spatialRays };
}

function summarizeSpectrum(detectorId, start, end, samples, bins, hitCount, storedHits, stats, elapsedMs, spatialRays) {
  const maxPower = Math.max(...bins, 0);
  let peak = 0;
  let total = 0;
  let centroid = 0;
  for (let i = 0; i < samples; i++) {
    total += bins[i];
    centroid += bins[i] * (start + (end - start) * (i + 0.5) / samples);
    if (bins[i] > bins[peak]) peak = i;
  }
  let fwhm = 0;
  if (maxPower > 0) {
    const half = maxPower / 2;
    let l = peak, r = peak;
    while (l > 0 && bins[l - 1] >= half) l--;
    while (r < samples - 1 && bins[r + 1] >= half) r++;
    fwhm = (r - l + 1) * (end - start) / samples;
  }
  return {
    detectorId,
    start, end, samples,
    bins: Array.from(bins),
    hits: hitCount > 0,
    hitCount,
    storedHits,
    launched: stats?.launched || 0,
    spatialRays,
    totalPower: total,
    peakWavelength: maxPower > 0 ? start + (end - start) * (peak + 0.5) / samples : 0,
    centroid: total > 0 ? centroid / total : 0,
    fwhm,
    maxPower,
    elapsedMs,
    seedLimited: !!stats?.seedLimited,
    truncated: !!stats?.truncated,
    sceneVersion: state.sceneVersion,
  };
}

function finishSpectrumScan(scan) {
  if (!state.spectrumTask) return;
  const detectorId = state.spectrumTask.detectorId;
  state.spectrumTask = null;
  state.spectrumRunning = null;
  setBusy(false);
  if (state.objects.some(o => o.id === detectorId)) {
    state.spectrumResults[detectorId] = scan;
  }
  renderInspector();
  const section = $('#spectrum-section');
  if (section) section.scrollIntoView({ block: 'nearest' });
  const hitCount = scan.hitCount;
  toast(hitCount ? `光谱扫描完成：${hitCount} 条命中，${scan.samples} 个波长采样点` : '扫描完成，但检测面没有接收到光线', hitCount ? 'info' : 'warn');
}

function failSpectrumScan(message) {
  if (!state.spectrumTask) return;
  state.spectrumTask = null;
  state.spectrumRunning = null;
  setBusy(false, '扫描错误');
  renderInspector();
  toast(`光谱扫描失败：${message}`, 'warn');
}

function getSpectrumWorker() {
  if (spectrumWorker) return spectrumWorker;
  if (!SPECTRUM_WORKER_SOURCE || typeof Worker === 'undefined' || typeof Blob === 'undefined') return null;
  try {
    spectrumWorkerUrl = URL.createObjectURL(new Blob([SPECTRUM_WORKER_SOURCE], { type: 'text/javascript' }));
    spectrumWorker = new Worker(spectrumWorkerUrl);
    spectrumWorker.onmessage = (event) => {
      const task = state.spectrumTask;
      if (!task || event.data?.taskId !== task.taskId) return;
      if (!event.data.ok) { failSpectrumScan(event.data.error || 'worker error'); return; }
      const scan = summarizeSpectrum(
        task.detectorId, task.start, task.end, task.samples,
        event.data.bins, event.data.hitCount, event.data.storedHits,
        event.data.stats, event.data.elapsedMs, task.spatialRays
      );
      finishSpectrumScan(scan);
    };
    spectrumWorker.onerror = (event) => {
      console.error(event);
      if (spectrumWorker) spectrumWorker.terminate();
      spectrumWorker = null;
      if (spectrumWorkerUrl) URL.revokeObjectURL(spectrumWorkerUrl);
      spectrumWorkerUrl = null;
      if (state.spectrumTask) failSpectrumScan(event.message || 'worker execution error');
    };
    return spectrumWorker;
  } catch (err) {
    console.warn('Worker unavailable, using synchronous spectral scan', err);
    spectrumWorker = null;
    if (spectrumWorkerUrl) URL.revokeObjectURL(spectrumWorkerUrl);
    spectrumWorkerUrl = null;
    return null;
  }
}

function cancelSpectrumScan() {
  if (!state.spectrumTask) return;
  if (spectrumWorker) {
    spectrumWorker.terminate();
    spectrumWorker = null;
    if (spectrumWorkerUrl) URL.revokeObjectURL(spectrumWorkerUrl);
    spectrumWorkerUrl = null;
  }
  state.spectrumTask = null;
  state.spectrumRunning = null;
  setBusy(false);
  renderInspector();
  toast('光谱扫描已取消');
}

const SPECTRUM_TRACE_OPTIONS = {
  collectSegments: false,
  // A scan expands every spatial sample into `samples` wavelengths, so the ray
  // count is seeds × (surfaces + 1). Keep the seed budget at ~1/6 of the ray
  // budget so a full path (source → lens → detector) always completes instead
  // of dying half-way and reporting "no light".
  maxRays: 1200000,
  maxSegments: 1200000,
  maxBounces: 8,
  maxDistance: 5000,
  maxDetectorHits: 900000,
  seedBudget: 200000,
  // Do not use the visual ghost floor here: legitimate grating orders and
  // low-transmission splits can be below 30% of the seed power. 5% still
  // suppresses single-surface Fresnel ghosts (~4%) but keeps real branches.
  minRelativePower: 0.05,
  threshold: 1e-9,
};

function spectrumTraceOptions() {
  const pct = Math.max(0, Math.min(50, Number(state.options.spectrumMinRelPct ?? 5)));
  return { ...SPECTRUM_TRACE_OPTIONS, minRelativePower: pct / 100 };
}

const SCAN_AXIS_MODES = [
  ['world-x', '世界 X 轴'], ['world-y', '世界 Y 轴'], ['world-z', '世界 Z 轴'],
  ['local-x', '局部 X 轴'], ['local-y', '局部 Y 轴'], ['local-z', '局部 Z 轴'],
  ['plane-normal', '参考平面法线（垂直）'],
  ['plane-x', '参考平面内 X 轴（平行）'],
  ['plane-y', '参考平面内 Y 轴（平行）'],
];

function scanNumericParams(obj) {
  const schema = TOOLS[obj.type]?.params || [];
  return schema.filter(s => s.type === 'number');
}

function scanPlaneOptions(obj) {
  const options = [
    { value: 'world-xy', label: '世界 XY 平面' },
    { value: 'world-xz', label: '世界 XZ 平面' },
    { value: 'world-yz', label: '世界 YZ 平面' },
  ];
  for (const other of state.objects) {
    if (other.id === obj.id) continue;
    options.push({ value: other.id, label: `参考：${other.name}` });
  }
  return options;
}

function ensureScanSettings(obj) {
  let s = state.scanSettings[obj.id];
  const detector = state.objects.find(o => o.type === 'detector' && o.visible !== false && !o.ghosted);
  if (!s) {
    s = {
      parameter: 'rotation',
      axisMode: 'world-z',
      plane: 'world-xy',
      start: -15,
      end: 15,
      points: 21,
      mode: 'bounce',
      detectorId: detector?.id || '',
      metric: 'hits',
    };
    state.scanSettings[obj.id] = s;
  }
  if (!['rotation', 'translation'].includes(s.parameter) && !scanNumericParams(obj).some(p => p.key === s.parameter)) {
    s.parameter = 'rotation';
  }
  if (s.parameter === 'rotation' || s.parameter === 'translation') {
    if (!SCAN_AXIS_MODES.some(([value]) => value === s.axisMode)) s.axisMode = 'world-z';
  }
  if (!['forward', 'bounce', 'loop'].includes(s.mode)) s.mode = 'bounce';
  if (!state.objects.some(o => o.id === s.detectorId && o.type === 'detector' && o.visible !== false && !o.ghosted)) {
    s.detectorId = detector?.id || '';
  }
  return s;
}

function resetScanRange(obj, s) {
  if (s.parameter === 'rotation') {
    s.start = -15;
    s.end = 15;
    s.points = 21;
    return;
  }
  if (s.parameter === 'translation') {
    s.start = -10;
    s.end = 10;
    s.points = 21;
    return;
  }
  const schema = scanNumericParams(obj).find(p => p.key === s.parameter);
  const value = Number(obj.params?.[s.parameter]);
  const min = Number.isFinite(schema?.min) ? schema.min : -100;
  const max = Number.isFinite(schema?.max) ? schema.max : 100;
  if (!Number.isFinite(value)) {
    s.start = min;
    s.end = max;
  } else {
    const span = Math.max(1e-6, Math.abs(value) * 0.2, Number(schema?.step) * 5 || 1);
    s.start = Math.max(min, value - span);
    s.end = Math.min(max, value + span);
    if (Math.abs(s.end - s.start) < 1e-9) {
      s.start = Math.max(min, value - 1);
      s.end = Math.min(max, value + 1);
    }
  }
  s.points = 21;
}

function scanPlaneAxes(plane) {
  const world = {
    'world-xy': { normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] },
    'world-xz': { normal: [0, 1, 0], x: [1, 0, 0], y: [0, 0, 1] },
    'world-yz': { normal: [1, 0, 0], x: [0, 1, 0], y: [0, 0, 1] },
  }[plane];
  if (world) {
    return {
      normal: new Vector3(...world.normal),
      x: new Vector3(...world.x),
      y: new Vector3(...world.y),
    };
  }
  const ref = state.objects.find(o => o.id === plane);
  if (!ref) return scanPlaneAxes('world-xy');
  const q = new Quaternion().setFromEuler(new Euler(
    (ref.rx || 0) * DEG, (ref.ry || 0) * DEG, (ref.rz || 0) * DEG, 'XYZ',
  ));
  return {
    normal: new Vector3(0, 0, 1).applyQuaternion(q).normalize(),
    x: new Vector3(1, 0, 0).applyQuaternion(q).normalize(),
    y: new Vector3(0, 1, 0).applyQuaternion(q).normalize(),
  };
}

function scanAxisVector(obj, s) {
  const qBase = new Quaternion().setFromEuler(new Euler(
    (obj.rx || 0) * DEG, (obj.ry || 0) * DEG, (obj.rz || 0) * DEG, 'XYZ',
  ));
  const local = {
    'local-x': [1, 0, 0], 'local-y': [0, 1, 0], 'local-z': [0, 0, 1],
  }[s.axisMode];
  if (local) {
    return new Vector3(...local).applyQuaternion(qBase).normalize();
  }
  const world = {
    'world-x': [1, 0, 0], 'world-y': [0, 1, 0], 'world-z': [0, 0, 1],
  }[s.axisMode];
  if (world) return new Vector3(...world);
  const plane = scanPlaneAxes(s.plane);
  if (s.axisMode === 'plane-x') return plane.x;
  if (s.axisMode === 'plane-y') return plane.y;
  return plane.normal;
}

function buildScanVariants(obj, s) {
  const count = Math.max(2, Math.min(101, Math.round(Number(s.points) || 21)));
  const start = Number(s.start);
  const end = Number(s.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (Math.abs(end - start) < 1e-12) return null;
  const values = Array.from({ length: count }, (_, i) =>
    start + (end - start) * (i / (count - 1)));
  const variantObjects = [];
  const isAxisMotion = s.parameter === 'rotation' || s.parameter === 'translation';
  const schema = isAxisMotion ? null : scanNumericParams(obj).find(p => p.key === s.parameter);
  const axis = isAxisMotion ? scanAxisVector(obj, s) : null;
  const baseQuat = s.parameter === 'rotation'
    ? new Quaternion().setFromEuler(new Euler((obj.rx || 0) * DEG, (obj.ry || 0) * DEG, (obj.rz || 0) * DEG, 'XYZ'))
    : null;
  for (const value of values) {
    const objects = deepClone(state.objects);
    const target = objects.find(o => o.id === obj.id);
    if (!target) continue;
    if (s.parameter === 'rotation') {
      if (value !== 0) {
        const qDelta = new Quaternion().setFromAxisAngle(axis, value * DEG);
        const qNew = qDelta.clone().multiply(baseQuat).normalize();
        const e = new Euler().setFromQuaternion(qNew, 'XYZ');
        target.rx = e.x / DEG;
        target.ry = e.y / DEG;
        target.rz = e.z / DEG;
      }
    } else if (s.parameter === 'translation') {
      target.x = (target.x || 0) + axis.x * value;
      target.y = (target.y || 0) + axis.y * value;
      target.z = (target.z || 0) + axis.z * value;
    } else if (schema) {
      let v = value;
      if (Number.isFinite(schema.min)) v = Math.max(schema.min, v);
      if (Number.isFinite(schema.max)) v = Math.min(schema.max, v);
      target.params[s.parameter] = v;
    }
    variantObjects.push({ value, objects });
  }
  return { values, variants: variantObjects };
}

function scanMetricInfo(s) {
  return {
    hits: { label: '命中数', unit: '条' },
    power: { label: '总功率', unit: '' },
    meanX: { label: '质心 X', unit: 'cm' },
    meanY: { label: '质心 Y', unit: 'cm' },
    rms: { label: '均方根半径', unit: 'cm' },
  }[s.metric] || { label: '命中数', unit: '条' };
}

function scanMetricValue(row, metric) {
  if (metric === 'hits') return row.hits;
  if (metric === 'power') return row.power;
  if (metric === 'meanX') return row.meanX;
  if (metric === 'meanY') return row.meanY;
  return Math.hypot(row.rmsX || 0, row.rmsY || 0);
}

function scanSectionHtml(obj) {
  const s = ensureScanSettings(obj);
  const result = state.scanResults[obj.id];
  const running = state.scanRunning === obj.id;
  const detectors = state.objects.filter(o => o.type === 'detector' && o.visible !== false && !o.ghosted);
  const params = scanNumericParams(obj);
  const isRotation = s.parameter === 'rotation';
  const isTranslation = s.parameter === 'translation';
  const isAxisMotion = isRotation || isTranslation;
  const paramSchema = params.find(p => p.key === s.parameter);
  const unit = isRotation ? '°' : isTranslation ? 'cm' : (paramSchema?.unit || '');
  const metric = scanMetricInfo(s);
  const rangeStartLabel = isRotation ? '起始角' : isTranslation ? '起始位移' : '起始值';
  const rangeEndLabel = isRotation ? '终止角' : isTranslation ? '终止位移' : '终止值';
  const planeOptions = scanPlaneOptions(obj);
  const canRun = detectors.length > 0 && !running;
  return `
    <div class="section scan-section">
      <div class="section-head"><span class="section-label">Parameter scan</span><span class="section-note">参数扫描</span></div>
      <p class="scan-intro">对选中的元件做实时扫描：3D 光束、检测屏和读数会随每个步进立即刷新。可绕选定轴转动，也可沿选定轴平移；停止或结束后自动恢复原姿态。</p>
      ${obj.ghosted ? '<div class="warn-inline">当前元件处于隐身状态；扫描仍会按“忽略该元件”计算。</div>' : ''}
      <div class="scan-grid">
        <div class="scan-field">
          <label>扫描参数</label>
          <select data-scan-field="parameter">
            <option value="rotation" ${isRotation ? 'selected' : ''}>旋转角（绕选定轴）</option>
            <option value="translation" ${isTranslation ? 'selected' : ''}>沿轴平移（沿选定轴）</option>
            ${params.map(p => `<option value="${escapeHtml(p.key)}" ${s.parameter === p.key ? 'selected' : ''}>${escapeHtml(p.label)}</option>`).join('')}
          </select>
        </div>
        <div class="scan-field">
          <label>检测屏</label>
          <select data-scan-field="detectorId">
            ${detectors.length ? detectors.map(d => `<option value="${d.id}" ${s.detectorId === d.id ? 'selected' : ''}>${escapeHtml(d.name)}</option>`).join('') : '<option value="">无可用检测屏</option>'}
          </select>
        </div>
      </div>
      <div class="scan-grid">
        <div class="scan-field">
          <label>扫描方式</label>
          <select data-scan-field="mode">
            <option value="forward" ${s.mode === 'forward' ? 'selected' : ''}>单向：起点 → 终点</option>
            <option value="bounce" ${s.mode === 'bounce' ? 'selected' : ''}>往返一次：终点 → 起点</option>
            <option value="loop" ${s.mode === 'loop' ? 'selected' : ''}>往返循环：持续来回</option>
          </select>
        </div>
        ${isAxisMotion ? `
        <div class="scan-field">
          <label>${isTranslation ? '运动轴' : '转动轴'}</label>
          <select data-scan-field="axisMode">
            ${SCAN_AXIS_MODES.map(([value, label]) => `<option value="${value}" ${s.axisMode === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </div>` : '<div></div>'}
      </div>
      ${isAxisMotion && s.axisMode.startsWith('plane-') ? `
      <div class="scan-field scan-plane-field">
        <label>参考平面</label>
        <select data-scan-field="plane">
          ${planeOptions.map(o => `<option value="${escapeHtml(o.value)}" ${s.plane === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
        </select>
      </div>` : ''}
      <div class="scan-grid scan-range-grid">
        <div class="scan-field"><label>${rangeStartLabel}${unit ? ` <span>${unit}</span>` : ''}</label><input type="number" step="any" data-scan-field="start" value="${s.start}" /></div>
        <div class="scan-field"><label>${rangeEndLabel}${unit ? ` <span>${unit}</span>` : ''}</label><input type="number" step="any" data-scan-field="end" value="${s.end}" /></div>
        <div class="scan-field"><label>步数</label><input type="number" min="2" max="101" step="1" data-scan-field="points" value="${s.points}" /></div>
      </div>
      ${!detectors.length ? '<div class="warn-inline">场景中没有参与追迹的检测屏，无法记录扫描结果。</div>' : ''}
      ${running ? `
        <div class="scan-progress">
          <div class="scan-progress-bar"><i id="scan-progress-fill"></i></div>
          <div class="scan-progress-row"><span id="scan-progress-text">0 / ${s.points}</span><span class="scan-progress-actions"><button class="ghost-btn" data-scan-pause>暂停</button><button class="ghost-btn" data-scan-cancel>停止并恢复</button></span></div>
          <div class="scan-live-metrics" id="scan-live-metrics">准备中…</div>
        </div>` : `<button class="scan-btn" data-scan-run ${canRun ? '' : 'disabled'}>开始实时扫描</button>`}
      ${result ? scanResultHtml(obj, result, s) : '<div class="scan-placeholder">选择范围和步数后开始，光束会实时扫过各步；停止后自动恢复原姿态并保留曲线。</div>'}
    </div>`;
}

function scanResultHtml(obj, result, s) {
  if (!result?.rows?.length) return '';
  const metric = scanMetricInfo(s);
  const rows = result.rows;
  const values = rows.map(r => scanMetricValue(r, s.metric));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1e-12, max - min);
  const W = 320, H = 126, pl = 36, pr = 8, pt = 10, pb = 24;
  const x = (i) => pl + (W - pl - pr) * (rows.length <= 1 ? 0 : i / (rows.length - 1));
  const y = (v) => H - pb - (H - pt - pb) * ((v - min) / span);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const peakIdx = values.indexOf(max);
  const peakValue = rows[peakIdx]?.value;
  const startValue = rows[0]?.value;
  const endValue = rows[rows.length - 1]?.value;
  const unit = result.unit || '';
  const fmt = (v) => {
    if (!Number.isFinite(v)) return '—';
    if (Math.abs(v) >= 1000) return v.toExponential(2);
    return v.toFixed(3);
  };
  return `
    <div class="scan-result">
      <div class="scan-result-head">
        <b>扫描结果</b>
        <select data-scan-field="metric">
          ${Object.entries({ hits: '命中数', power: '总功率', meanX: '质心 X', meanY: '质心 Y', rms: '均方根半径' }).map(([key, label]) => `<option value="${key}" ${s.metric === key ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </div>
      <div class="scan-chart-wrap">
        <svg viewBox="0 0 ${W} ${H}" class="scan-chart" role="img" aria-label="参数扫描曲线">
          <line x1="${pl}" y1="${H - pb}" x2="${W - pr}" y2="${H - pb}" class="scan-axis"/>
          <line x1="${pl}" y1="${pt}" x2="${pl}" y2="${H - pb}" class="scan-axis"/>
          <text x="${pl}" y="${H - 8}" class="scan-tick">${fmt(startValue)}${unit}</text>
          <text x="${W - pr}" y="${H - 8}" text-anchor="end" class="scan-tick">${fmt(endValue)}${unit}</text>
          <text x="${pl - 4}" y="${pt + 4}" text-anchor="end" class="scan-tick">${fmt(max)}</text>
          <text x="${pl - 4}" y="${H - pb}" text-anchor="end" class="scan-tick">${fmt(min)}</text>
          <line x1="${x(peakIdx)}" y1="${pt}" x2="${x(peakIdx)}" y2="${H - pb}" class="scan-peak"/>
          <polyline points="${points}" fill="none" class="scan-line"/>
          <circle cx="${x(peakIdx)}" cy="${y(max)}" r="2.5" class="scan-dot"/>
        </svg>
      </div>
      <div class="scan-summary">
        <span>峰值：${metric.label} <b>${fmt(max)}</b> ${metric.unit}</span>
        <span>${result.label} <b>${fmt(peakValue)}${unit}</b></span>
      </div>
      <div class="scan-summary">
        <span>扫描 ${rows.length} 点</span>
        <span>检测屏 ${escapeHtml(result.detectorName)}</span>
        <span>${result.elapsedMs ? (result.elapsedMs / 1000).toFixed(2) + ' s' : ''}</span>
      </div>
      ${result.sceneVersion !== state.sceneVersion ? '<div class="warn-inline">场景在扫描后已修改，结果为旧场景；请重新扫描。</div>' : ''}
      <button class="ghost-btn scan-csv" data-scan-csv="${result.objectId}">导出扫描 CSV</button>
    </div>`;
}

function scanTraceOptions() {
  return {
    collectSegments: false,
    maxRays: Math.min(250000, Number(state.options.maxRays) || 200000),
    maxSegments: Math.min(300000, Number(state.options.maxSegments) || 400000),
    seedBudget: Math.min(30000, Number(state.options.seedBudget) || 20000),
    wavelengthCap: state.options.wavelengthCap,
    detectorDisplayFloor: Math.max(0, Number(state.options.detectorDisplayFloorPct) || 0) / 100,
    maxDetectorHits: 50000,
    minRelativePower: 2e-4,
  };
}

function getScanWorker() {
  if (scanWorker) return scanWorker;
  if (!SCAN_WORKER_SOURCE || typeof Worker === 'undefined' || typeof Blob === 'undefined') return null;
  try {
    scanWorkerUrl = URL.createObjectURL(new Blob([SCAN_WORKER_SOURCE], { type: 'text/javascript' }));
    scanWorker = new Worker(scanWorkerUrl);
    scanWorker.onmessage = (event) => {
      const task = state.scanTask;
      if (!task || event.data?.taskId !== task.taskId) return;
      if (event.data.type === 'progress') {
        setScanProgress(event.data.done, event.data.total);
        return;
      }
      if (!event.data.ok) {
        failScan(event.data.error || '扫描失败');
        return;
      }
      finishScan(event.data.results, event.data.elapsedMs);
    };
    scanWorker.onerror = (event) => {
      if (scanWorker) scanWorker.terminate();
      scanWorker = null;
      if (scanWorkerUrl) URL.revokeObjectURL(scanWorkerUrl);
      scanWorkerUrl = null;
      failScan(event.message || 'worker execution error');
    };
    return scanWorker;
  } catch (err) {
    console.warn('Scan worker unavailable', err);
    scanWorker = null;
    if (scanWorkerUrl) URL.revokeObjectURL(scanWorkerUrl);
    scanWorkerUrl = null;
    return null;
  }
}

function setScanProgress(done, total) {
  const fill = $('#scan-progress-fill');
  const text = $('#scan-progress-text');
  if (fill) fill.style.width = `${Math.max(0, Math.min(100, (done / Math.max(1, total)) * 100))}%`;
  if (text) text.textContent = `${done} / ${total}`;
}

function pauseScan() {
  if (!state.scanTask) return;
  state.scanPaused = !state.scanPaused;
  const btn = $('[data-scan-pause]');
  if (btn) btn.textContent = state.scanPaused ? '继续' : '暂停';
  const live = $('#scan-live-metrics');
  if (live && state.scanPaused) live.textContent += ' · 已暂停';
  toast(state.scanPaused ? '扫描已暂停' : '继续扫描');
}

function cancelScan() {
  if (!state.scanTask) return;
  state.scanCancel = true;
  state.scanPaused = false;
  const btn = $('[data-scan-cancel]');
  if (btn) { btn.disabled = true; btn.textContent = '正在恢复…'; }
  toast('正在停止并恢复原姿态…');
}

function failScan(message) {
  if (!state.scanTask) return;
  state.scanTask = null;
  state.scanRunning = null;
  scanWorker = null;
  renderInspector();
  toast(`参数扫描失败：${message}`, 'warn');
}

function finishScan(rows, elapsedMs) {
  const task = state.scanTask;
  if (!task) return;
  state.scanResults[task.objectId] = {
    objectId: task.objectId,
    detectorId: task.detectorId,
    detectorName: task.detectorName,
    label: task.label,
    unit: task.unit,
    parameter: task.parameter,
    sceneVersion: task.sceneVersion,
    elapsedMs,
    rows,
  };
  state.scanTask = null;
  state.scanRunning = null;
  renderInspector();
  toast(`参数扫描完成：${rows.length} 个点`);
}

function applyScanVariant(target, s, variant) {
  const source = variant.objects.find(o => o.id === target.id);
  if (!source) return;
  if (s.parameter === 'rotation') {
    target.rx = source.rx;
    target.ry = source.ry;
    target.rz = source.rz;
  } else if (s.parameter === 'translation') {
    target.x = source.x;
    target.y = source.y;
    target.z = source.z;
  } else {
    target.params[s.parameter] = source.params[s.parameter];
  }
}

function scanLiveOptions() {
  return {
    collectSegments: true,
    maxRays: Math.min(180000, Number(state.options.maxRays) || 200000),
    maxSegments: Math.min(260000, Number(state.options.maxSegments) || 400000),
    seedBudget: Math.min(24000, Number(state.options.seedBudget) || 20000),
    wavelengthCap: state.options.wavelengthCap,
    detectorDisplayFloor: Math.max(0, Number(state.options.detectorDisplayFloorPct) || 0) / 100,
    maxDetectorHits: 50000,
    minRelativePower: 2e-4,
  };
}

function formatScanNumber(v) {
  if (!Number.isFinite(v)) return '—';
  return Math.abs(v) >= 1000 ? v.toExponential(2) : v.toFixed(3);
}

async function runParameterScan(objectId) {
  if (state.scanRunning) return;
  const obj = state.objects.find(o => o.id === objectId);
  if (!obj) return;
  const s = ensureScanSettings(obj);
  const detector = state.objects.find(o => o.id === s.detectorId);
  if (!detector) { toast('请先选择一个可用的检测屏', 'warn'); return; }
  const built = buildScanVariants(obj, s);
  if (!built) { toast('扫描范围无效：起点和终点不能相同', 'warn'); return; }
  const isAxisMotion = s.parameter === 'rotation' || s.parameter === 'translation';
  const paramSchema = isAxisMotion ? null : scanNumericParams(obj).find(p => p.key === s.parameter);
  const task = {
    taskId: Date.now() + '_' + Math.random().toString(36).slice(2),
    objectId,
    detectorId: s.detectorId,
    detectorName: detector.name,
    label: s.parameter === 'rotation' ? '旋转角' : s.parameter === 'translation' ? '沿轴位移' : (paramSchema?.label || s.parameter),
    unit: s.parameter === 'rotation' ? '°' : s.parameter === 'translation' ? 'cm' : (paramSchema?.unit || ''),
    parameter: s.parameter,
    sceneVersion: state.sceneVersion,
  };
  const original = {
    x: obj.x, y: obj.y, z: obj.z,
    rx: obj.rx, ry: obj.ry, rz: obj.rz,
    param: isAxisMotion ? undefined : obj.params[s.parameter],
  };
  const variantSeq = s.mode === 'forward'
    ? built.variants
    : built.variants.concat(built.variants.slice(0, -1).reverse());
  const loopMode = s.mode === 'loop';
  const maxLoopSteps = 2000;
  state.scanCancel = false;
  state.scanPaused = false;
  state.scanTask = task;
  state.scanRunning = objectId;
  renderInspector();
  const t0 = performance.now();
  const rows = [];
  let step = 0;
  try {
    while (true) {
      if (state.scanCancel) break;
      if (!loopMode && step >= variantSeq.length) break;
      if (loopMode && step >= maxLoopSteps) break;
      if (state.scanPaused) {
        await new Promise(r => setTimeout(r, 80));
        continue;
      }
      const variant = variantSeq[step % variantSeq.length];
      const target = state.objects.find(o => o.id === objectId);
      if (!target) break;
      applyScanVariant(target, s, variant);
      viewport.setObjects(state.objects, state.selectedId);
      syncTransformFields();
      const result = traceScene(state.objects, scanLiveOptions());
      state.lastTrace = result;
      viewport.setTraceResult(result);
      detectorDock?.setTrace(result);
      updateLiveReadouts();
      updateSceneStats();
      const statRays = $('#stat-rays');
      if (statRays) statRays.textContent = result.segments.length;
      const dh = result.detectorHits.get(task.detectorId);
      const row = {
        value: variant.value,
        hits: dh?.count || 0,
        displayCount: dh?.displayCount || 0,
        power: dh?.power || 0,
        meanX: dh?.meanX || 0,
        meanY: dh?.meanY || 0,
        rmsX: dh?.rmsX || 0,
        rmsY: dh?.rmsY || 0,
        truncated: !!result.stats?.truncated,
      };
      rows.push(row);
      const cycle = loopMode ? Math.floor(step / variantSeq.length) + 1 : 1;
      const localStep = (step % variantSeq.length) + 1;
      setScanProgress(localStep, variantSeq.length);
      const progressText = $('#scan-progress-text');
      if (progressText) {
        progressText.textContent = loopMode
          ? `第 ${cycle} 次往返 · ${localStep} / ${variantSeq.length}`
          : `${step + 1} / ${variantSeq.length}`;
      }
      const metric = scanMetricInfo(s);
      const live = $('#scan-live-metrics');
      if (live) {
        live.textContent = `${task.label} ${formatScanNumber(variant.value)}${task.unit} · 命中 ${row.hits} · ${metric.label} ${formatScanNumber(scanMetricValue(row, s.metric))}${metric.unit}`;
      }
      step++;
      await new Promise(r => setTimeout(r, 55));
    }
  } catch (err) {
    state.scanCancel = true;
    toast(`扫描中断：${err.message || err}`, 'warn');
  }
  const canceled = state.scanCancel;
  // Always restore the original pose/parameter. The pivot itself is never
  // moved during a sweep, so this restores the exact starting position.
  const target = state.objects.find(o => o.id === objectId);
  if (target) {
    target.x = original.x;
    target.y = original.y;
    target.z = original.z;
    target.rx = original.rx;
    target.ry = original.ry;
    target.rz = original.rz;
    if (original.param !== undefined) target.params[s.parameter] = original.param;
    viewport.setObjects(state.objects, state.selectedId);
    syncTransformFields();
    const restored = traceScene(state.objects, scanLiveOptions());
    state.lastTrace = restored;
    viewport.setTraceResult(restored);
    detectorDock?.setTrace(restored);
    updateLiveReadouts();
    updateSceneStats();
  }
  state.scanTask = null;
  state.scanRunning = null;
  state.scanCancel = false;
  state.scanPaused = false;
  if (rows.length) {
    state.scanResults[objectId] = {
      ...task,
      elapsedMs: performance.now() - t0,
      rows,
    };
  }
  renderInspector();
  if (rows.length) toast(canceled ? '扫描已停止，已恢复原姿态并保留数据' : '扫描完成，已恢复原姿态');
  else toast('扫描已取消', 'warn');
}

function exportScanCsv(objectId) {
  const result = state.scanResults[objectId];
  if (!result) return;
  const rows = ['value,unit,hits,display_hits,power,mean_x_cm,mean_y_cm,rms_x_cm,rms_y_cm'];
  for (const r of result.rows) {
    rows.push([r.value, result.unit, r.hits, r.displayCount, r.power, r.meanX, r.meanY, r.rmsX, r.rmsY].join(','));
  }
  download(`${safeFilename()}-scan-${result.label}.csv`, rows.join('\r\n'), 'text/csv;charset=utf-8');
  toast('扫描 CSV 已导出');
}

function bindScanControls(obj) {
  const host = $('#inspector-content');
  const s = ensureScanSettings(obj);
  $$('[data-scan-field]', host).forEach(input => {
    const key = input.dataset.scanField;
    input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', () => {
      if (key === 'start' || key === 'end') {
        const v = Number(input.value);
        if (Number.isFinite(v)) s[key] = v;
      } else if (key === 'points') {
        const v = Number(input.value);
        if (Number.isFinite(v)) s.points = Math.max(2, Math.min(101, Math.round(v)));
      } else if (key === 'detectorId' || key === 'parameter' || key === 'axisMode' || key === 'plane' || key === 'metric' || key === 'mode') {
        s[key] = input.value;
        if (key === 'parameter') resetScanRange(obj, s);
        renderInspector();
      }
    });
  });
  $$('[data-scan-toggle]', host).forEach(input => {
    input.addEventListener('change', () => {
      if (input.dataset.scanToggle === 'restore') s.restore = !!input.checked;
    });
  });
  const run = $('[data-scan-run]', host);
  if (run) run.addEventListener('click', () => runParameterScan(obj.id));
  const pause = $('[data-scan-pause]', host);
  if (pause) pause.addEventListener('click', pauseScan);
  const cancel = $('[data-scan-cancel]', host);
  if (cancel) cancel.addEventListener('click', cancelScan);
  const csv = $('[data-scan-csv]', host);
  if (csv) csv.addEventListener('click', () => exportScanCsv(obj.id));
}

function runSpectrumScan(detectorId) {
  if (state.spectrumRunning) return;
  const detector = state.objects.find(o => o.id === detectorId);
  if (!detector) return;
  const s = state.spectrumSettings[detectorId];
  if (!s) return;
  let start = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(s.start)));
  let end = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, Number(s.end)));
  if (!Number.isFinite(start) || !Number.isFinite(end) || Math.abs(end - start) < 1e-9) {
    toast('光谱扫描需要有效的非零波长范围', 'warn');
    return;
  }
  if (end < start) [start, end] = [end, start];
  const samples = Math.max(2, Math.min(4096, Math.round(Number(s.samples) || 401)));
  s.start = start; s.end = end; s.samples = samples;

  const { probe, spatialRays } = buildSpectrumProbe(detectorId, start, end, samples, s.continuous !== false);
  const task = {
    taskId: Date.now() + '_' + Math.random().toString(36).slice(2),
    detectorId, start, end, samples, spatialRays, t0: performance.now(),
  };
  state.spectrumTask = task;
  state.spectrumRunning = detectorId;
  setBusy(true, '光谱扫描中');
  renderInspector();
  const section = $('#spectrum-section');
  if (section) section.scrollIntoView({ block: 'nearest' });

  const worker = getSpectrumWorker();
  if (worker) {
    worker.postMessage({
      taskId: task.taskId,
      objects: probe,
      detectorId,
      options: spectrumTraceOptions(),
      start, end, samples,
    });
    return;
  }

  // Environments without Worker support: run in a deferred task. The UI is
  // frozen for the duration, but the same high-density scan is performed.
  setTimeout(() => {
    try {
      const result = traceScene(probe, spectrumTraceOptions());
      const dh = result.detectorHits.get(detectorId);
      const bins = new Float64Array(samples);
      const hitCount = dh?.count || 0;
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
      finishSpectrumScan(summarizeSpectrum(
        detectorId, start, end, samples, bins, hitCount, storedHits,
        result.stats, performance.now() - task.t0, spatialRays
      ));
    } catch (err) {
      console.error(err);
      failSpectrumScan(err.message || String(err));
    }
  }, 40);
}

function exportSpectrumCsv(detectorId) {
  const r = state.spectrumResults[detectorId];
  if (!r) { toast('尚无光谱测量结果', 'warn'); return; }
  const det = state.objects.find(o => o.id === detectorId);
  const name = (det?.name || 'detector').replace(/[\\/:*?"<>|,]+/g, '_');
  const rows = ['wavelength_nm,relative_power'];
  const max = Math.max(...r.bins, 1e-12);
  for (let i = 0; i < r.bins.length; i++) {
    const wl = r.start + (r.end - r.start) * (i + 0.5) / r.samples;
    rows.push(`${wl.toFixed(4)},${(r.bins[i] / max).toFixed(8)}`);
  }
  download(`${safeFilename()}-${name}-spectrum.csv`, rows.join('\r\n'), 'text/csv;charset=utf-8');
  toast('光谱数据 CSV 已导出');
}

function objectExtraHtml(obj) {
  const trace = state.lastTrace;
  if (obj.type === 'lens-spherical' || obj.type === 'lens-aspheric') {
    const g = lensGeometry(obj);
    const f = g.focal;
    const fText = Number.isFinite(f) && Math.abs(f) > 1e-6
      ? `${fmtNum(f, 2)} cm` : '∞（无光焦度）';
    return `<div class="result-card" id="lens-geometry">
      <div class="result-title">透镜几何</div>
      <div class="result-row"><span>等效焦距 f</span><b>${fText}</b></div>
      <div class="result-row"><span>中心厚度 / 口径</span><b>${fmtNum(g.t, 2)} / ${fmtNum(g.aperture * 2, 2)} cm</b></div>
      <div class="result-row"><span>前 / 后表面</span><b>${g.front.R ? fmtNum(g.front.R, 1) : '∞'} / ${g.rear.R ? fmtNum(g.rear.R, 1) : '∞'} cm</b></div>
    </div>`;
  }
  if (obj.type === 'detector') {
    const dh = trace?.detectorHits?.get(obj.id);
    if (!dh) {
      return `<div class="result-card" id="live-result">
        <div class="result-title">实时检测</div>
        <div class="result-row"><span>暂无光线落点</span><b>—</b></div>
        <div class="warn-inline">只有从局部 +Z 正面入射的光线会被记录。若光束来自背面，请用上方「翻转 180°」或旋转元件。</div>
      </div>`;
    }
    const wavelengthText = dh.count
      ? `${fmtNum(dh.minWavelength, 0)}–${fmtNum(dh.maxWavelength, 0)} nm`
      : '—';
    const displayCount = dh.displayCount ?? dh.count;
    return `<div class="result-card" id="live-result">
      <div class="result-title">实时检测</div>
      <div class="result-row"><span>有效命中（屏幕绘制）</span><b>${displayCount}</b></div>
      <div class="result-row"><span>总命中（含弱鬼像）</span><b>${dh.count}</b></div>
      <div class="result-row"><span>光斑质心 (x, y)</span><b>${fmtNum(dh.meanX, 2)}, ${fmtNum(dh.meanY, 2)} cm</b></div>
      <div class="result-row"><span>均方根半径</span><b>${fmtNum(Math.hypot(dh.rmsX, dh.rmsY), 3)} cm</b></div>
      <div class="result-row"><span>波长范围</span><b>${wavelengthText}</b></div>
      ${displayCount < dh.count ? `<div class="warn-inline">${dh.count - displayCount} 条低于显示阈值的弱菲涅耳分支只保留在 CSV/统计中，不绘制到热图，以免屏幕被鬼像铺满。</div>` : ''}
      ${dh.count > dh.hits.length ? `<div class="warn-inline">热图显示 ${displayCount} / ${dh.count} 个落点；CSV 仍包含全部命中。</div>` : ''}
    </div>`;
  }
  if (obj.type === 'ruler') {
    return `<div class="result-card" id="live-result">
      <div class="result-title">测量尺</div>
      <div class="result-row"><span>长度</span><b>${fmtNum(obj.params.length, 1)} cm</b></div>
      <div class="result-row"><span>朝向</span><b>RY ${fmtNum(obj.ry || 0, 1)}°</b></div>
    </div>`;
  }
  if (obj.type === 'grating') {
    const ld = Number(obj.params.lineDensity) || 0;
    const sin1 = 0.55 * ld * 1e-6;
    const angle = sin1 <= 1 ? Math.asin(sin1) / DEG : NaN;
    return `<div class="result-card" id="live-result">
      <div class="result-title">光栅估算</div>
      <div class="result-row"><span>550 nm 一级衍射角</span><b>${Number.isFinite(angle) ? fmtNum(angle, 1) + '°' : '不存在'}</b></div>
      <div class="result-row"><span>刻线间距</span><b>${ld ? fmtNum(1e6 / ld, 0) + ' nm' : '—'}</b></div>
    </div>`;
  }
  if (obj.type === 'custom-mirror' || obj.type === 'custom-glass') {
    let error = '';
    try { compileSurfaceFormula(obj.params.formula); } catch (e) { error = e.message; }
    return `<div class="result-card" id="live-result">
      <div class="result-title">曲面状态</div>
      <div class="result-row"><span>公式</span><b>${error ? '无效' : '有效'}</b></div>
      ${error ? `<div class="warn-inline">${escapeHtml(error)}</div>` : `<div class="result-row"><span>网格密度</span><b>${obj.params.detail} × ${obj.params.detail}</b></div>`}
    </div>`;
  }
  if (obj.type === 'lens-spherical') {
    const n = Number(obj.params.n) || 1.5;
    const f = Number(obj.params.focalLength) || 14;
    const R = 2 * (n - 1) * f;
    return `<div class="result-card" id="live-result">
      <div class="result-title">透镜估算</div>
      <div class="result-row"><span>球面曲率半径</span><b>${fmtNum(R, 2)} cm</b></div>
      <div class="result-row"><span>550 nm 折射率</span><b>${fmtNum(n, 3)}</b></div>
      <div class="result-row"><span>边缘厚度</span><b>0.0 cm</b></div>
    </div>`;
  }
  if (obj.type === 'prism') {
    const n = Number(obj.params.n) || 1.58;
    return `<div class="result-card" id="live-result">
      <div class="result-title">色散介质</div>
      <div class="result-row"><span>n(486 nm)</span><b>${fmtNum(cauchyN(n, obj.params.dispersion || 0, 486), 4)}</b></div>
      <div class="result-row"><span>n(656 nm)</span><b>${fmtNum(cauchyN(n, obj.params.dispersion || 0, 656), 4)}</b></div>
      <div class="result-row"><span>550 nm 临界角</span><b>${fmtNum(Math.asin(1 / n) / DEG, 1)}°</b></div>
    </div>`;
  }
  return '';
}

function groupInspectorHtml() {
  const members = state.objects.filter(o => o.groupId === state.selectedGroupId);
  const others = state.objects.filter(o => o.groupId !== state.selectedGroupId);
  return `
    <div class="inspector-head">
      <div class="eyebrow">GROUP</div>
      <div class="obj-title">组合 · ${members.length} 个元件</div>
      <p class="obj-desc">组合后的元件共用一套移动/旋转手柄。选择参考坐标后，手柄会沿参考元件的局部轴工作；绝对坐标使用世界 XYZ。</p>
      <div class="section" style="padding:10px 0 2px">
        <div class="toggle-row"><label class="field-label">坐标轴</label>
          <select data-group-axis style="height:27px;border:1px solid var(--line);border-radius:6px;background:var(--input-bg);color:var(--text);padding:0 7px;font-size:9px">
            <option value="world" ${state.groupAxisMode === 'world' ? 'selected' : ''}>绝对坐标（世界 XYZ）</option>
            <option value="reference" ${state.groupAxisMode === 'reference' ? 'selected' : ''}>参考坐标</option>
          </select>
        </div>
        ${state.groupAxisMode === 'reference' ? `<div class="toggle-row"><label class="field-label">参考元件</label>
          <select data-group-ref style="height:27px;border:1px solid var(--line);border-radius:6px;background:var(--input-bg);color:var(--text);padding:0 7px;font-size:9px;max-width:145px">
            ${others.length ? others.map(o => `<option value="${o.id}" ${state.groupReferenceId === o.id ? 'selected' : ''}>${escapeHtml(o.name)}</option>`).join('') : '<option value="">无</option>'}
          </select>
        </div>` : ''}
      </div>
    </div>
    <div class="section">
      <div class="section-head"><span class="section-label">Members</span><span class="section-note">${members.length}</span></div>
      ${members.map(o => `<div class="layer-row"><span class="l-name">${escapeHtml(o.name)}</span></div>`).join('')}
    </div>
    <div class="section" style="border-bottom:0">
      <div style="display:flex;gap:6px">
        <button class="ghost-btn" data-group-action="ungroup" style="flex:1;height:30px">解除组合</button>
        <button class="ghost-btn ghost-danger" data-group-action="delete" style="height:30px">删除组合</button>
      </div>
      <button class="ghost-btn" data-group-action="clear" style="width:100%;height:28px;margin-top:6px">取消选择</button>
    </div>`;
}

function multiInspectorHtml() {
  const members = state.selectedIds.map(id => state.objects.find(o => o.id === id)).filter(Boolean);
  return `
    <div class="inspector-head">
      <div class="eyebrow">MULTI SELECT</div>
      <div class="obj-title">已选 ${members.length} 个元件</div>
      <p class="obj-desc">按住 Ctrl / Shift 点击图层可继续增减选择；组合后可使用统一手柄移动或旋转。</p>
    </div>
    <div class="section">
      ${members.map(o => `<div class="layer-row"><span class="l-name">${escapeHtml(o.name)}</span></div>`).join('')}
    </div>
    <div class="section" style="border-bottom:0">
      <button class="primary-btn" data-group-action="combine" style="width:100%;height:30px">组合选中元件</button>
      <button class="ghost-btn" data-group-action="clear" style="width:100%;height:28px;margin-top:6px">取消选择</button>
    </div>`;
}

function bindGroupInspector() {
  const host = $('#inspector-content');
  const axis = $('[data-group-axis]', host);
  if (axis) axis.addEventListener('change', () => {
    state.groupAxisMode = axis.value;
    if (axis.value === 'reference' && !groupReferenceObject()) {
      const ref = state.objects.find(o => o.groupId !== state.selectedGroupId);
      state.groupReferenceId = ref?.id || '';
    }
    applyMultiOrGroupSelection();
    renderInspector();
  });
  const ref = $('[data-group-ref]', host);
  if (ref) ref.addEventListener('change', () => {
    state.groupReferenceId = ref.value;
    applyMultiOrGroupSelection();
  });
  $$('[data-group-action]', host).forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.groupAction;
      if (action === 'combine') combineSelected();
      if (action === 'ungroup') ungroupSelected();
      if (action === 'delete') deleteSelectedGroup();
      if (action === 'clear') clearSelection();
    });
  });
}

function renderInspector() {
  const host = $('#inspector-content');
  if (!host) return;
  if (state.selectedGroupId) {
    const members = state.objects.filter(o => o.groupId === state.selectedGroupId);
    if (members.length) {
      host.innerHTML = groupInspectorHtml();
      bindGroupInspector();
      hydrateIcons(host);
      document.body.classList.add('has-selection');
      return;
    }
    state.selectedGroupId = null;
    state.selectedIds = [];
  }
  if (state.selectedIds.length > 1) {
    host.innerHTML = multiInspectorHtml();
    bindGroupInspector();
    hydrateIcons(host);
    document.body.classList.add('has-selection');
    return;
  }
  const obj = state.objects.find(o => o.id === state.selectedId);
  document.body.classList.toggle('has-selection', !!obj);
  if (!obj) {
    host.innerHTML = sceneInspectorHtml();
    bindSceneInspector();
    hydrateIcons(host);
    updateSceneStats();
    return;
  }
  const tool = TOOLS[obj.type] || { name: obj.type, en: obj.type, icon: 'custom', desc: '', params: [] };
  const schema = tool.params || [];
  const typeLabel = tool.en || obj.type;
  const body = schema.map(s => fieldHtml(obj, s)).join('');
  host.innerHTML = `
    <div class="inspector-head">
      <div class="inspector-topline">
        <div class="obj-icon">${icon(tool.icon || 'custom', 23)}</div>
        <div style="min-width:0;flex:1">
          <div class="obj-kicker">${obj.type === 'source-ray' || obj.type.startsWith('source-') ? 'LIGHT SOURCE' : obj.type === 'detector' ? 'MEASUREMENT' : 'OPTICAL ELEMENT'}</div>
          <div class="obj-title" contenteditable="true" spellcheck="false" id="obj-name-edit" title="点击重命名">${escapeHtml(obj.name)}</div>
          <div class="obj-sub">${escapeHtml(typeLabel)} · ${escapeHtml(obj.id.split('_').slice(-1)[0].toUpperCase())}</div>
        </div>
        <div class="obj-head-actions">
          <button class="icon-btn small ${obj.ghosted ? 'active' : ''}" data-obj-action="ghost" title="${obj.ghosted ? '恢复光学功能' : '临时隐身（不参与追迹）'}" data-icon="ghost"></button>
          <button class="icon-btn small" data-obj-action="duplicate" title="复制 (Ctrl+D)" data-icon="copy"></button>
          <button class="icon-btn small" data-obj-action="focus" title="聚焦 (F)" data-icon="focus"></button>
          <button class="icon-btn small" data-obj-action="delete" title="删除 (Del)" data-icon="trash"></button>
        </div>
      </div>
      <p class="obj-desc">${escapeHtml(tool.desc || '')}</p>
      <div class="ghost-toggle ${obj.ghosted ? 'is-ghosted' : ''}">
        <div>
          <span>临时隐身</span>
          <small>保留半透明标注，光线追迹时忽略此元件</small>
        </div>
        <label class="switch"><input type="checkbox" data-obj-ghost ${obj.ghosted ? 'checked' : ''}><span></span></label>
      </div>
    </div>
    ${isPolar(obj.type) ? detectionInfoHtml(obj) : ''}
    ${transformSection(obj)}
    ${alignmentSection(obj)}
    <div class="section">
      <div class="section-head"><span class="section-label">Parameters</span><span class="section-note">${escapeHtml(tool.en || '')}</span></div>
      ${body || '<div class="field-hint">此元件没有额外参数。</div>'}
    </div>
    ${scanSectionHtml(obj)}
    ${objectExtraHtml(obj)}
    ${obj.type === 'detector' ? spectrumSectionHtml(obj) : ''}
    <div class="section" style="border-bottom:0">
      <div class="section-head"><span class="section-label">Actions</span></div>
      <div style="display:flex;gap:6px">
        <button class="ghost-btn" data-obj-action="focus" style="flex:1;height:30px">聚焦此元件</button>
        <button class="ghost-btn ghost-danger" data-obj-action="delete" style="height:30px">删除</button>
      </div>
    </div>`;
  hydrateIcons(host);
  bindObjectInspector(obj);
}

function sceneInspectorHtml() {
  const trace = state.lastTrace;
  const detCount = state.objects.filter(o => o.type === 'detector' && o.visible !== false && !o.ghosted).length;
  return `
    <div class="scene-hero">
      <div class="eyebrow">SCENE</div>
      <h2>场景设置</h2>
      <p>从左侧元件库拖入或点击添加。每个元件都可在右侧实时调节参数，光束与检测结果会立即更新。</p>
      <div class="stat-grid">
        <div class="stat-cell"><div class="sc-val" id="scene-stat-objects">${state.objects.length}</div><div class="sc-label">元件</div></div>
        <div class="stat-cell"><div class="sc-val" id="scene-stat-segments">${trace?.stats.segments ?? 0}</div><div class="sc-label">光线线段</div></div>
        <div class="stat-cell"><div class="sc-val" id="scene-stat-detectors">${detCount}</div><div class="sc-label">检测屏</div></div>
        <div class="stat-cell"><div class="sc-val" id="scene-stat-fps">${state.fps || '—'}</div><div class="sc-label">FPS</div></div>
      </div>
    </div>
    <div class="section">
      <div class="section-head"><span class="section-label">Display</span><span class="section-note">视图叠加</span></div>
      <div class="toggle-row"><label class="field-label">光学平台网格</label><label class="switch"><input type="checkbox" data-option="grid" ${state.options.grid ? 'checked' : ''}><span></span></label></div>
      <div class="toggle-row"><label class="field-label">元件标签</label><label class="switch"><input type="checkbox" data-option="labels" ${state.options.labels ? 'checked' : ''}><span></span></label></div>
      <div class="toggle-row"><label class="field-label">光线</label><label class="switch"><input type="checkbox" data-option="rays" ${state.options.rays ? 'checked' : ''}><span></span></label></div>
      <div class="toggle-row"><label class="field-label">辉光后处理</label><label class="switch"><input type="checkbox" data-option="glow" ${state.options.glow ? 'checked' : ''}><span></span></label></div>
      <div class="toggle-row"><label class="field-label">自动环绕</label><label class="switch"><input type="checkbox" data-option="autoRotate" ${state.options.autoRotate ? 'checked' : ''}><span></span></label></div>
    </div>
    <div class="section">
      <div class="section-head"><span class="section-label">Scene</span><span class="section-note">${state.objects.length} 个元件</span></div>
      <div style="display:flex;gap:6px;margin-bottom:10px">
        <button class="ghost-btn" data-scene-action="frame" style="flex:1;height:29px">适配全部</button>
        <button class="ghost-btn" data-scene-action="new" style="height:29px">新建</button>
        <button class="ghost-btn" data-scene-action="save-as" style="height:29px">另存为</button>
      </div>
      <div class="file-line">
        <span class="file-label">当前文件</span>
        <span class="file-name" id="file-current">尚未保存到文件</span>
      </div>
      <div class="hint-card">
        <b>交互提示</b>
        <p>拖动元件移动；Shift+拖动调整高度；Alt+拖动旋转。旋转手柄按 E，移动手柄按 W。</p>
      </div>
      ${(trace?.stats?.truncated || trace?.stats?.seedLimited || trace?.stats?.seedDecimated) ? `<div class="hint-card" style="border-color:rgba(255,125,135,.28)">
        <b style="color:var(--red)">光线采样超出单帧预算</b>
        <p>当前参数生成了非常多的光线，系统已对初始光线做均匀抽样或截断部分分支，以保证整束光和整个光谱仍有代表性。可降低采样密度、光谱波长数、最大级次或光源数量。高密度光谱测量不受此视觉预算限制。</p>
      </div>` : ''}
      ${trace?.stats?.wavelengthCapped ? `<div class="hint-card" style="border-color:rgba(215,255,82,.2)">
        <b style="color:var(--cyan)">3D 视图按 ${state.options.wavelengthCap} 个波长抽样</b>
        <p>为了既保留完整口径/光路，又避免几千个波长把单帧光线预算耗在光源附近，交互视图会对每个光源的波长做均匀抽样。检测屏的「高密度光谱扫描」仍使用完整波长列表。</p>
      </div>` : ''}
    </div>
    <div class="section">
      <div class="section-head"><span class="section-label">Layers</span><span class="section-note">点击选中 · 勾选可多选</span></div>
      <div class="layer-bulk">
        <span><b id="layer-selected-count">${state.selectedIds.length}</b> 已选</span>
        <button class="ghost-btn" data-combine-selected ${state.selectedIds.length < 2 ? 'disabled' : ''}>组合选中</button>
        <button class="ghost-btn" data-clear-layer-selection>清空</button>
      </div>
      <div id="layer-list">
        ${state.objects.length ? state.objects.slice().reverse().map(o => {
          const t = TOOLS[o.type] || { name: o.type, icon: 'custom' };
          const checked = state.selectedIds.includes(o.id);
          return `<div class="layer-row ${o.visible === false ? 'hidden-object' : ''} ${o.ghosted ? 'ghost-object' : ''} ${checked ? 'layer-selected' : ''}" data-layer-id="${o.id}">
            <label class="layer-check" title="多选"><input type="checkbox" data-layer-check="${o.id}" ${checked ? 'checked' : ''}></label>
            <span class="l-icon">${icon(t.icon || 'custom', 14)}</span>
            <span class="l-name">${escapeHtml(o.name)}</span>
            ${o.groupId ? '<span class="group-badge">组合</span>' : ''}
            ${o.ghosted ? '<span class="ghost-badge">GHOST</span>' : `<span class="l-type">${escapeHtml(t.en || o.type)}</span>`}
            <button class="icon-btn small l-ghost ${o.ghosted ? 'active' : ''}" data-layer-ghost="${o.id}" title="${o.ghosted ? '恢复光学功能' : '临时隐身（不参与追迹）'}">${icon('ghost', 14)}</button>
            <button class="icon-btn small l-vis" data-layer-vis="${o.id}" title="显示/隐藏">${icon('eye', 14)}</button>
          </div>`;
        }).join('') : '<div class="field-hint">场景为空。拖入元件开始。</div>'}
      </div>
    </div>
    <div class="section" style="border-bottom:0">
      <div class="section-head"><span class="section-label">Library coverage</span></div>
      <p style="font-size:9px;line-height:1.7;color:var(--faint);margin:0">
        ${TOOL_LIST.length} 类三维元件：光源、球面/抛物面/理想镜、分束与二向色、玻璃与厚透镜、棱镜、GRIN、光阑、光栅、检测屏及测量辅助。
      </p>
    </div>`;
}

function updateLayerSelectionUi(host = $('#inspector-content')) {
  if (!host) return;
  const count = state.selectedIds.length;
  const countEl = $('#layer-selected-count', host);
  if (countEl) countEl.textContent = count;
  const combine = $('[data-combine-selected]', host);
  if (combine) combine.disabled = count < 2;
  $$('[data-layer-id]', host).forEach(row => {
    const checked = state.selectedIds.includes(row.dataset.layerId);
    row.classList.toggle('layer-selected', checked);
    const cb = row.querySelector('[data-layer-check]');
    if (cb) cb.checked = checked;
  });
}

function setLayerChecked(id, checked) {
  const ids = new Set(state.selectedIds);
  if (checked) ids.add(id);
  else ids.delete(id);
  state.selectedGroupId = null;
  state.selectedIds = [...ids];
  state.selectedId = state.selectedIds.length === 1 ? state.selectedIds[0] : null;
  if (!state.selectedIds.length) {
    viewport.setSelected(null, false);
  } else if (state.selectedIds.length === 1) {
    viewport.setSelected(state.selectedId, false);
  } else {
    viewport.setSelected(null, false);
    viewport.setGroupSelection(state.selectedIds, groupReferenceObject(), state.groupAxisMode);
  }
  document.body.classList.toggle('has-selection', state.selectedIds.length > 0);
  updateLayerSelectionUi();
}

function bindSceneInspector() {
  const host = $('#inspector-content');
  $$('[data-option]', host).forEach(input => {
    input.addEventListener('change', () => {
      const key = input.dataset.option;
      state.options[key] = input.checked;
      viewport.setOptions(state.options);
      saveSettings();
    });
  });
  $$('[data-scene-action]', host).forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.sceneAction;
      if (action === 'frame') viewport.frameAll();
      if (action === 'new') newSceneFile();
      if (action === 'save-as') saveScene({ asNew: true });
    });
  });
  $$('[data-layer-id]', host).forEach(row => {
    row.addEventListener('click', ev => {
      if (ev.target.closest('[data-layer-vis]') || ev.target.closest('[data-layer-ghost]') || ev.target.closest('.layer-check')) return;
      selectObject(row.dataset.layerId);
    });
  });
  $$('[data-layer-check]', host).forEach(cb => {
    cb.addEventListener('click', ev => ev.stopPropagation());
    cb.addEventListener('change', () => setLayerChecked(cb.dataset.layerCheck, cb.checked));
  });
  const combine = $('[data-combine-selected]', host);
  if (combine) combine.addEventListener('click', combineSelected);
  const clearSel = $('[data-clear-layer-selection]', host);
  if (clearSel) clearSel.addEventListener('click', () => {
    clearSelection();
    renderInspector();
  });
  $$('[data-layer-ghost]', host).forEach(btn => {
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      const obj = state.objects.find(o => o.id === btn.dataset.layerGhost);
      if (obj) toggleGhost(obj);
    });
  });
  $$('[data-layer-vis]', host).forEach(btn => {
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      const obj = state.objects.find(o => o.id === btn.dataset.layerVis);
      if (!obj) return;
      pushUndo();
      obj.visible = obj.visible === false;
      syncScene();
      renderInspector();
      scheduleTrace(0);
    });
  });
}

function bindObjectInspector(obj) {
  const host = $('#inspector-content');
  $$('[data-obj-action]', host).forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.objAction;
      if (action === 'ghost') toggleGhost(obj);
      if (action === 'duplicate') duplicateSelected();
      if (action === 'delete') deleteSelected();
      if (action === 'focus') viewport.focusObject(obj.id);
    });
  });
  const ghostToggle = $('[data-obj-ghost]', host);
  if (ghostToggle) {
    ghostToggle.addEventListener('change', () => toggleGhost(obj));
  }
  bindScanControls(obj);

  const spectrumMode = $('[data-param="spectrum"]', host);
  const syncSpectrumFields = () => {
    if (!spectrumMode) return;
    $$('[data-spectrum-option]', host).forEach(el => {
      el.style.display = el.dataset.spectrumOption === spectrumMode.value ? '' : 'none';
    });
    $$('[data-spectrum-mono]', host).forEach(el => {
      el.style.display = spectrumMode.value === 'mono' ? '' : 'none';
    });
  };
  syncSpectrumFields();

  const syncConditionalFields = () => {
    $$('[data-show-if]', host).forEach(el => {
      const [key, value] = el.dataset.showIf.split('=');
      el.classList.toggle('param-hidden', String(obj.params?.[key]) !== value);
    });
  };
  syncConditionalFields();

  $$('[data-spectrum-field]', host).forEach(input => {
    input.addEventListener('input', () => {
      const settings = state.spectrumSettings[obj.id];
      if (!settings) return;
      const key = input.dataset.spectrumField;
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      if (key === 'samples') settings.samples = Math.max(2, Math.min(4096, Math.round(v)));
      else settings[key] = Math.max(WAVELENGTH_MIN, Math.min(WAVELENGTH_MAX, v));
    });
  });
  $$('[data-spectrum-toggle]', host).forEach(input => {
    input.addEventListener('change', () => {
      const settings = state.spectrumSettings[obj.id];
      if (settings) settings.continuous = !!input.checked;
    });
  });
  const spectrumRun = $('[data-spectrum-run]', host);
  if (spectrumRun) {
    spectrumRun.addEventListener('click', () => runSpectrumScan(obj.id));
  }
  const spectrumCancel = $('[data-spectrum-cancel]', host);
  if (spectrumCancel) {
    spectrumCancel.addEventListener('click', cancelSpectrumScan);
  }
  const spectrumCsv = $('[data-spectrum-csv]', host);
  if (spectrumCsv) {
    spectrumCsv.addEventListener('click', () => exportSpectrumCsv(obj.id));
  }

  const flip = $('[data-flip-orientation]', host);
  if (flip) {
    flip.addEventListener('click', () => {
      pushUndo();
      const q = new Quaternion().setFromEuler(new Euler(
        (obj.rx || 0) * DEG, (obj.ry || 0) * DEG, (obj.rz || 0) * DEG, 'XYZ'
      ));
      q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI));
      const e = new Euler().setFromQuaternion(q, 'XYZ');
      obj.rx = e.x / DEG;
      obj.ry = e.y / DEG;
      obj.rz = e.z / DEG;
      syncScene();
      renderInspector();
      scheduleTrace(0);
      toast('已翻转 180°');
    });
  }

  const alignRefSel = $('[data-align-ref]', host);
  const alignReadout = $('[data-align-readout]', host);
  const alignDistance = $('[data-align-distance]', host);
  const alignDir = $('[data-align-dir]', host);
  const alignFace = $('[data-align-face]', host);
  if (alignRefSel) {
    const currentRef = () => state.objects.find(o => o.id === alignRefSel.value) || null;
    const refreshAlign = () => {
      const ref = currentRef();
      if (!ref) return;
      const { angle, distance } = normalMetrics(obj, ref);
      const centerDist = Math.hypot(
        (obj.x || 0) - (ref.x || 0),
        (obj.y || 0) - (ref.y || 0),
        (obj.z || 0) - (ref.z || 0),
      );
      if (alignReadout) {
        alignReadout.innerHTML =
          `<span>夹角 <b>${fmtNum(angle, 1)}°</b></span><span>法向距 <b>${fmtNum(distance, 2)}</b></span><span>中心距 <b>${fmtNum(centerDist, 2)} cm</b></span>`;
      }
      if (alignDistance && document.activeElement !== alignDistance) alignDistance.value = fmtNum(distance, 2);
    };
    state.alignRef[obj.id] = alignRefSel.value;
    alignRefSel.addEventListener('change', () => {
      state.alignRef[obj.id] = alignRefSel.value;
      refreshAlign();
    });
    refreshAlign();

    $$('[data-align]', host).forEach(btn => {
      btn.addEventListener('click', () => {
        const ref = currentRef();
        if (!ref) return;
        pushUndo();
        alignToReference(obj, ref, btn.dataset.align);
        syncScene();
        renderInspector();
        scheduleTrace(0);
        toast(btn.dataset.align === 'parallel' ? '已与参考平面平行' : '已与参考平面垂直');
      });
    });
    const moveBtn = $('[data-align-move]', host);
    if (moveBtn) {
      moveBtn.addEventListener('click', () => {
        const ref = currentRef();
        const d = Number(alignDistance?.value);
        if (!ref || !Number.isFinite(d)) return;
        pushUndo();
        placeAtNormalDistance(obj, ref, d);
        syncScene();
        renderInspector();
        scheduleTrace(0);
        toast(`已定位到参考面法向 ${fmtNum(d, 2)} cm`);
      });
    }
    const centerBtn = $('[data-align-center]', host);
    if (centerBtn) {
      centerBtn.addEventListener('click', () => {
        const ref = currentRef();
        const d = Number(alignDistance?.value) || 0;
        if (!ref) return;
        pushUndo();
        alignCenterToReference(obj, ref, alignDir?.value || 'ref-z', d);
        if (alignFace?.checked) alignToReference(obj, ref, 'parallel');
        syncScene();
        renderInspector();
        scheduleTrace(0);
        toast(`中心已对齐到参考元件 ${fmtNum(d, 2)} cm 处`);
      });
    }
  }

  const nameEl = $('#obj-name-edit');
  if (nameEl) {
    nameEl.addEventListener('focus', beginEdit);
    nameEl.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); nameEl.blur(); }
      if (ev.key === 'Escape') nameEl.blur();
      ev.stopPropagation();
    });
    nameEl.addEventListener('blur', () => {
      const name = nameEl.textContent.trim().slice(0, 60) || (TOOLS[obj.type]?.name || '元件');
      obj.name = name;
      nameEl.textContent = name;
      endEdit();
      syncScene();
      scheduleAutosave();
    });
  }

  $$('[data-transform]', host).forEach(input => {
    const key = input.dataset.transform;
    input.addEventListener('focus', beginEdit);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      obj[key] = key === 'y'
        ? Math.max(-1000, Math.min(3000, v))
        : Math.max(-1000, Math.min(1000, v));
      scheduleSceneSync();
    });
    input.addEventListener('blur', () => {
      input.value = fmtNum(obj[key] || 0, 2);
      endEdit();
    });
  });
  $$('[data-rotation]', host).forEach(input => {
    const key = input.dataset.rotation;
    input.addEventListener('focus', beginEdit);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      obj[key] = v;
      scheduleSceneSync();
    });
    input.addEventListener('blur', () => {
      input.value = fmtNum(obj[key] || 0, 2);
      endEdit();
    });
  });

  $$('[data-param]', host).forEach(input => {
    const key = input.dataset.param;
    const schema = (TOOLS[obj.type]?.params || []).find(s => s.key === key);
    if (!schema) return;
    if (schema.type === 'boolean') {
      input.addEventListener('change', () => {
        pushUndo();
        obj.params[key] = input.checked;
        scheduleSceneSync();
        scheduleAutosave();
      });
      return;
    }
    if (schema.type === 'select') {
      input.addEventListener('change', () => {
        pushUndo();
        obj.params[key] = input.value;
        if (key === 'spectrum') syncSpectrumFields();
        syncConditionalFields();
        scheduleSceneSync();
        scheduleAutosave();
      });
      return;
    }
    if (schema.type === 'text') {
      const refreshPreview = () => {
        if (key !== 'wlList') return;
        const el = $('[data-wl-preview]', host);
        if (!el) return;
        const list = parseWavelengthList(input.value, 532);
        const shown = list.slice(0, 14).map(v => fmtNum(v, 1)).join(' / ');
        el.textContent = `已识别 ${list.length} 个波长：${shown}${list.length > 14 ? ' …' : ''} nm`;
      };
      refreshPreview();
      input.addEventListener('focus', beginEdit);
      input.addEventListener('input', () => {
        obj.params[key] = input.value;
        refreshPreview();
        scheduleSceneSync();
      });
      input.addEventListener('blur', () => endEdit());
      input.addEventListener('keydown', ev => ev.stopPropagation());
      return;
    }
    input.addEventListener('focus', beginEdit);
    input.addEventListener('pointerdown', beginEdit);
    input.addEventListener('input', () => {
      let v = Number(input.value);
      if (!Number.isFinite(v)) return;
      if (Number.isFinite(schema.min)) v = Math.max(schema.min, v);
      if (Number.isFinite(schema.max)) v = Math.min(schema.max, v);
      obj.params[key] = v;
      const range = $(`[data-range="${key}"]`, host);
      if (range && document.activeElement !== range) range.value = v;
      const val = range?.parentElement?.querySelector('.range-val');
      if (val) val.textContent = fmtNum(v, 2);
      if (key === 'wavelength') {
        const dot = input.closest('.field')?.querySelector('.wave-dot');
        if (dot) {
          const color = wavelengthCss(v);
          dot.style.background = color;
          dot.style.boxShadow = `0 0 8px ${color}`;
        }
      }
      scheduleSceneSync();
    });
    input.addEventListener('blur', () => {
      input.value = fmtNum(obj.params[key], 2);
      endEdit();
    });
  });

  $$('[data-range]', host).forEach(range => {
    const key = range.dataset.range;
    const schema = (TOOLS[obj.type]?.params || []).find(s => s.key === key);
    const numberInput = $(`input[data-param="${key}"]`, host);
    range.addEventListener('pointerdown', beginEdit);
    range.addEventListener('input', () => {
      const v = Number(range.value);
      obj.params[key] = v;
      if (numberInput) numberInput.value = fmtNum(v, 2);
      const val = range.parentElement.querySelector('.range-val');
      if (val) val.textContent = fmtNum(v, 2);
      if (key === 'wavelength') {
        const dot = range.closest('.field')?.querySelector('.wave-dot');
        if (dot) {
          const color = wavelengthCss(v);
          dot.style.background = color;
          dot.style.boxShadow = `0 0 8px ${color}`;
        }
      }
      scheduleSceneSync();
    });
    range.addEventListener('change', () => endEdit());
    range.addEventListener('pointerup', () => endEdit());
    void schema;
  });
}

function syncTransformFields() {
  const obj = state.objects.find(o => o.id === state.selectedId);
  if (!obj) return;
  const host = $('#inspector-content');
  if (!host) return;
  $$('[data-transform]', host).forEach(input => {
    if (document.activeElement !== input) input.value = fmtNum(obj[input.dataset.transform] || 0, 2);
  });
  $$('[data-rotation]', host).forEach(input => {
    if (document.activeElement !== input) input.value = fmtNum(obj[input.dataset.rotation] || 0, 2);
  });
}

function updateLiveReadouts() {
  const obj = state.objects.find(o => o.id === state.selectedId);
  if (!obj) return;
  if (obj.type === 'detector') {
    const n = detectorNormal(obj);
    const nv = $('.normal-vector');
    if (nv) nv.textContent = `局部 +Z 在世界坐标中的方向 (${fmtNum(n.x, 2)}, ${fmtNum(n.y, 2)}, ${fmtNum(n.z, 2)})`;
  }
  if (!['detector', 'ruler', 'grating', 'custom-mirror', 'custom-glass', 'lens-spherical', 'prism'].includes(obj.type)) return;
  const live = $('#live-result');
  if (!live) return;
  const wrapper = document.createElement('div');
  wrapper.innerHTML = objectExtraHtml(obj);
  const fresh = wrapper.firstElementChild;
  if (fresh) live.replaceWith(fresh);
}

function updateSceneStats() {
  const trace = state.lastTrace;
  const so = $('#scene-stat-objects');
  const ss = $('#scene-stat-segments');
  const sd = $('#scene-stat-detectors');
  const sf = $('#scene-stat-fps');
  if (so) so.textContent = state.objects.length;
  if (ss) ss.textContent = trace?.stats.segments ?? 0;
  if (sd) sd.textContent = state.objects.filter(o => o.type === 'detector' && o.visible !== false).length;
  if (sf) sf.textContent = state.fps || '—';
}

/* -------------------------------------------------------------------------- */
/* Save / load / export                                                       */
/* -------------------------------------------------------------------------- */

function serializeScene(includeCamera = true) {
  return {
    app: 'Lumen3D',
    version: APP_VERSION,
    name: state.name,
    savedAt: new Date().toISOString(),
    camera: includeCamera ? viewport.getCameraState() : undefined,
    objects: state.objects,
  };
}

function scheduleAutosave() {
  // A #scene= preview tab is disposable: never let it overwrite the user's
  // autosaved working scene in localStorage.
  if (/^#scene=/.test(location.hash || '')) return;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeScene(true)));
      const ind = $('#saved-indicator');
      if (ind) {
        ind.textContent = '已自动保存';
        ind.classList.add('show');
        clearTimeout(ind._t);
        ind._t = setTimeout(() => ind.classList.remove('show'), 1300);
      }
    } catch (_) { /* storage may be unavailable on file:// in some browsers */ }
  }, 420);
}

function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.options)); } catch (_) {}
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    Object.assign(state.options, data);
  } catch (_) {}
}

function sanitizeObjects(rawObjects) {
  if (!Array.isArray(rawObjects)) throw new Error('场景文件缺少 objects 数组');
  const validTypes = new Set(TOOL_LIST.map(t => t.id));
  validTypes.add('splitter');
  const usedIds = new Set();
  const objects = [];
  for (const raw of rawObjects) {
    if (!raw || typeof raw.type !== 'string' || !validTypes.has(raw.type)) continue;
    const type = raw.type === 'dichroic' ? 'splitter' : raw.type;
    const tool = TOOLS[type] || TOOLS.splitter;
    const id = typeof raw.id === 'string' && !usedIds.has(raw.id) ? raw.id : uid();
    usedIds.add(id);
    const nums = ['x', 'y', 'z', 'rx', 'ry', 'rz'];
    const obj = {
      id,
      type,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.slice(0, 60) : (tool?.name || type),
      visible: raw.visible !== false,
      ghosted: !!raw.ghosted,
      groupId: typeof raw.groupId === 'string' && raw.groupId ? raw.groupId : null,
      locked: !!raw.locked,
      params: { ...(tool?.defaults || {}), ...(raw.params && typeof raw.params === 'object' ? raw.params : {}) },
    };
    if (raw.type === 'dichroic') obj.params.dichroic = true;
    for (const k of nums) {
      const v = Number(raw[k]);
      obj[k] = Number.isFinite(v) ? v : (k === 'y' ? defaultHeight(type) : 0);
    }
    const schema = tool?.params || [];
    for (const s of schema) {
      if (s.type === 'number') {
        let v = Number(obj.params[s.key]);
        if (!Number.isFinite(v)) v = Number.isFinite(s.min) ? s.min : 0;
        if (Number.isFinite(s.min)) v = Math.max(s.min, v);
        if (Number.isFinite(s.max)) v = Math.min(s.max, v);
        obj.params[s.key] = v;
      }
      if (s.type === 'text' && typeof obj.params[s.key] !== 'string') obj.params[s.key] = '';
    }
    objects.push(obj);
  }
  return objects;
}

function loadSceneData(data, opts = {}) {
  if (!data || typeof data !== 'object') throw new Error('无效的场景数据');
  const objects = sanitizeObjects(data.objects);
  if (opts.pushHistory !== false) pushUndo();
  state.objects = objects;
  state.name = typeof data.name === 'string' && data.name.trim() ? data.name.slice(0, 60) : '未命名场景';
  state.selectedId = null;
  $('#scene-name').value = state.name;
  syncScene();
  renderInspector();
  if (data.camera?.pos && data.camera?.target) {
    viewport.setCameraState(data.camera.pos, data.camera.target, true);
  } else if (opts.frame !== false) {
    viewport.frameAll();
  }
  scheduleTrace(0);
  if (opts.autosave !== false) scheduleAutosave();
  state.fileDirty = false;
  updateFileStatus();
}

/** Read a scene embedded in the URL fragment: index.html#scene=<base64url>. */
function sceneFromLocationHash() {
  const m = /^#scene=(.+)$/.exec(location.hash || '');
  if (!m) return null;
  const encoded = m[1];
  if (encoded.length > 1500000) throw new Error('场景链接过长');
  const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
  const raw = atob(b64 + pad);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function loadPreset(id, opts = {}) {
  const preset = PRESETS.find(p => p.id === id);
  if (!preset) return;
  let scene;
  try { scene = presetScene(id); } catch (e) { toast(`示例加载失败：${e.message}`, 'warn'); return; }
  if (opts.pushHistory !== false) pushUndo();
  state.objects = scene.objects;
  state.name = preset.name;
  state.selectedId = null;
  state.presetId = id;
  $('#scene-name').value = state.name;
  syncScene();
  renderInspector();
  if (scene.camera?.pos && scene.camera?.target) {
    viewport.frameAllFrom(scene.camera.pos, scene.camera.target);
  } else {
    viewport.frameAll();
  }
  scheduleTrace(0);
  scheduleAutosave();
  closePopovers();
  state.fileHandle = null;
  state.fileDirty = false;
  updateFileStatus();
  if (!opts.silent) toast(`已载入示例「${preset.name}」`);
}

function download(filename, content, mime = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

function safeFilename() {
  return (state.name || 'lumen3d-scene').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 50);
}

function exportJson() {
  download(`${safeFilename()}.lumen3d.json`, JSON.stringify(serializeScene(true), null, 2), 'application/json');
  toast('场景 JSON 已导出');
}

function exportPng() {
  try {
    const url = viewport.screenshot();
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeFilename()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('场景截图已导出');
  } catch (e) {
    toast(`截图失败：${e.message}`, 'warn');
  }
}

function exportCsv() {
  const trace = state.lastTrace;
  if (!trace?.detectorHits?.size) {
    toast('场景中还没有检测屏数据', 'warn');
    return;
  }
  const rows = ['detector,x_cm,y_cm,wavelength_nm,intensity'];
  for (const [id, dh] of trace.detectorHits) {
    const obj = state.objects.find(o => o.id === id);
    const name = (obj?.name || id).replace(/,/g, '_');
    for (const hit of dh.hits || []) {
      rows.push(`${name},${(hit.x / 10).toFixed(4)},${(hit.y / 10).toFixed(4)},${hit.wl.toFixed(1)},${hit.intensity.toExponential(4)}`);
    }
  }
  download(`${safeFilename()}-detector.csv`, rows.join('\r\n'), 'text/csv;charset=utf-8');
  toast('检测数据 CSV 已导出');
}

/* -------------------------------------------------------------------------- */
/* File session: new / open / save straight to disk                           */
/* -------------------------------------------------------------------------- */

function fsApi() {
  return typeof window.showOpenFilePicker === 'function' &&
    typeof window.showSaveFilePicker === 'function';
}

async function ensureWritePermission(handle) {
  try {
    const opts = { mode: 'readwrite' };
    if (await handle.queryPermission(opts) === 'granted') return true;
    return await handle.requestPermission(opts) === 'granted';
  } catch (_) {
    return false;
  }
}

function updateFileStatus() {
  const dot = $('#scene-dot');
  const handle = state.fileHandle;
  if (dot) {
    dot.classList.toggle('dirty', !!state.fileDirty);
    dot.classList.toggle('loose', !handle);
    dot.title = state.fileDirty
      ? '有未保存到文件的修改'
      : (handle ? `已保存到 ${handle.name}` : '场景尚未保存到文件');
  }
  document.title = `${state.fileDirty ? '● ' : ''}${state.name} · Lumen3D`;
  const row = $('#file-current');
  if (row) {
    row.textContent = handle ? handle.name : (fsApi() ? '尚未保存到文件' : '此浏览器不支持直接写文件');
    row.title = handle?.name || '';
  }
  const saveBtn = $('#btn-save');
  if (saveBtn) saveBtn.title = handle ? `保存到 ${handle.name} (Ctrl+S)` : '保存到文件 (Ctrl+S)';
}

function markDirty() {
  if (state.fileDirty) return;
  state.fileDirty = true;
  updateFileStatus();
}

function serializedScene() {
  return JSON.stringify(serializeScene(true), null, 2);
}

async function writeSceneTo(handle) {
  const writable = await handle.createWritable();
  try {
    await writable.write(serializedScene());
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch (_) {}
    throw err;
  }
}

async function resolveSaveHandle(asNew) {
  if (!asNew && state.fileHandle) {
    if (await ensureWritePermission(state.fileHandle)) return state.fileHandle;
    toast('写入权限被拒绝，请用「另存为」重新选择文件', 'warn');
    return null;
  }
  try {
    return await window.showSaveFilePicker({
      suggestedName: `${safeFilename()}.json`,
      types: FILE_TYPES,
      excludeAcceptAllOption: false,
    });
  } catch (err) {
    if (err?.name !== 'AbortError') toast(`无法保存：${err?.message || err}`, 'warn');
    return null;
  }
}

async function saveScene({ asNew = false } = {}) {
  if (!fsApi()) {
    download(`${safeFilename()}.json`, serializedScene(), 'application/json');
    state.fileDirty = false;
    updateFileStatus();
    toast('当前浏览器不支持直接写入文件，已下载 JSON 副本');
    return false;
  }
  const handle = await resolveSaveHandle(asNew);
  if (!handle) return false;
  try {
    await writeSceneTo(handle);
  } catch (err) {
    toast(`写入失败：${err?.message || err}`, 'warn');
    return false;
  }
  state.fileHandle = handle;
  state.fileDirty = false;
  updateFileStatus();
  const ind = $('#saved-indicator');
  if (ind) {
    ind.textContent = '已保存';
    ind.classList.add('show');
    clearTimeout(ind._t);
    ind._t = setTimeout(() => ind.classList.remove('show'), 1400);
  }
  toast(`已保存到 ${handle.name}`);
  return true;
}

async function loadHandle(handle) {
  try {
    const file = await handle.getFile();
    const data = JSON.parse(await file.text());
    loadSceneData(data, { pushHistory: true });
    state.fileHandle = handle;
    state.fileDirty = false;
    updateFileStatus();
    toast(`已打开 ${file.name}`);
  } catch (e) {
    toast(`打开失败：${e.message}`, 'warn');
  }
}

async function openSceneFile() {
  if (!fsApi()) {
    openFileDialog();
    return;
  }
  let handle;
  try {
    [handle] = await window.showOpenFilePicker({
      multiple: false,
      types: FILE_TYPES,
      excludeAcceptAllOption: false,
    });
  } catch (err) {
    if (err?.name !== 'AbortError') toast(`无法打开：${err?.message || err}`, 'warn');
    return;
  }
  if (handle) await loadHandle(handle);
}

function openFileDialog() {
  $('#file-input').value = '';
  $('#file-input').click();
}

async function handleFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    loadSceneData(data, { pushHistory: true });
    state.fileHandle = null;
    state.fileDirty = false;
    updateFileStatus();
    toast(`已载入 ${file.name}`);
  } catch (e) {
    toast(`打开失败：${e.message}`, 'warn');
  }
}

function applyNewScene() {
  pushUndo();
  state.objects = [];
  state.selectedId = null;
  state.presetId = null;
  state.fileHandle = null;
  setSceneName('未命名场景');
  syncScene();
  renderInspector();
  scheduleTrace(0);
  state.fileDirty = false;
  updateFileStatus();
  viewport.resetCamera();
  toast(fsApi() ? '已新建空白场景 · 按 Ctrl+S 选择保存位置' : '已新建空白场景', 'info', 3000);
}

function newSceneFile() {
  if (state.fileDirty) {
    showConfirm('当前文件有尚未保存的修改。新建会清空场景（可用 Ctrl+Z 撤销），是否继续？', applyNewScene);
    return;
  }
  applyNewScene();
}

/* -------------------------------------------------------------------------- */
/* Popovers, modal, toast                                                     */
/* -------------------------------------------------------------------------- */

function closePopovers() {
  $$('.popover').forEach(p => p.classList.remove('open'));
}

function openPopover(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const isOpen = el.classList.contains('open');
  closePopovers();
  if (!isOpen) el.classList.add('open');
}

function toast(message, kind = 'info', ms = 2400) {
  const stack = $('#toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${kind === 'warn' ? 'warn' : ''}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 280);
  }, ms);
}

function showHelp() {
  const tools = TOOL_LIST.map(t => `<li><b style="color:var(--text-soft);font-weight:500">${t.name}</b> · ${t.en}</li>`).join('');
  $('#modal-card').innerHTML = `
    <button class="icon-btn small modal-close" data-modal-close data-icon="close"></button>
    <div class="eyebrow">GUIDE · LUMEN3D</div>
    <h2>三维光线的实验台</h2>
    <p class="modal-lead">Lumen3D 是一个完全在本地运行的三维几何射线光学模拟器。所有元件都可拖拽放置、自由旋转并实时调参；光线会按反射、菲涅耳折射、色散与衍射方程逐面追迹。</p>
    <div class="modal-grid">
      <div class="modal-block">
        <h4>快速上手</h4>
        <ul>
          <li>从左侧元件库拖入元件，或点击快速添加。</li>
          <li>单击元件后在右侧设置位置、角度和物理参数。</li>
          <li>直接拖动元件移动；Shift+拖动改变高度；Alt+拖动旋转。</li>
          <li>检测屏是单面元件：只从局部 +Z 正面接收光线，可在右侧一键翻转。</li>
          <li>光源支持单色、白光或自定义光谱范围；「宽谱光束」可直接设置起止波长与波长个数。</li>
          <li>选中检测屏后，在检查器底部执行「高密度光谱扫描」，后台逐波长采样并生成光谱曲线，可导出 CSV。</li>
          <li>高密度检测热图由 GPU 直接绘制在屏幕局部坐标上；画面线段超过显示预算时会保留高级次并均匀抽样，避免整束光变成纯白。</li>
          <li>按 F 聚焦选中元件，或使用右上角视角与显示开关。</li>
          <li>右上角滑杆按钮打开「性能与显示阈值」：可调整 3D 波长抽样、检测屏/光谱扫描阈值和追迹预算。</li>
          <li>选中任意元件后，检查器顶部的「临时隐身」开关会让它变成半透明标注并暂时退出追迹，再次关闭即恢复。</li>
          <li>检查器下方的「参数扫描」会实时扫过转动角或数值参数，3D 光束和检测屏随每一步刷新；支持单向/往返循环、暂停和停止，停止后自动恢复原姿态。</li>
          <li>在场景设置的图层中勾选多个元件，点「组合选中」即可整体移动/旋转；组合坐标轴可选绝对世界 XYZ 或任意参考元件的局部轴。</li>
          <li>元件库标题右侧的折叠按钮可收起左侧面板；收起后点击左边缘的竖向「元件库」标签重新展开。</li>
        </ul>
      </div>
      <div class="modal-block">
        <h4>快捷键</h4>
        <div class="keys">
          <div class="key-row"><span>撤销 / 重做</span><span><kbd>Ctrl</kbd><kbd>Z</kbd><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>Z</kbd></span></div>
          <div class="key-row"><span>移动到元件 / 旋转</span><span><kbd>W</kbd><kbd>E</kbd></span></div>
          <div class="key-row"><span>聚焦 / 删除</span><span><kbd>F</kbd><kbd>Del</kbd></span></div>
          <div class="key-row"><span>网格 / 标签</span><span><kbd>G</kbd><kbd>L</kbd></span></div>
          <div class="key-row"><span>搜索元件</span><span><kbd>/</kbd></span></div>
        </div>
      </div>
      <div class="modal-block">
        <h4>物理模型</h4>
        <p>球面/抛物面镜使用解析曲面与反射定律；玻璃与透镜使用精确三维 Snell 折射和菲涅耳分光，并由 Cauchy 项产生色散；理想透镜/镜、分束镜、二向色镜、衍射光栅和多级次光栅分别使用相应相位模型。检测屏为单面元件，仅记录从局部 +Z 面入射的光线，背面为遮光外壳。高密度光谱扫描在后台 Worker 中按波长与空间双重采样，并把落点强度累积成直方图；扫描过程不改变场景中的可见光线。</p>
      </div>
      <div class="modal-block">
        <h4>覆盖的元件</h4>
        <ul style="columns:2;column-gap:18px">${tools}</ul>
      </div>
    </div>
    <div class="modal-foot">
      <small>入口文件为单个 HTML，可离线使用。场景自动保存在浏览器本地；导出 JSON 后可在另一台设备重新载入。</small>
      <button class="primary-btn" data-modal-close>开始探索</button>
    </div>`;
  $('#modal').classList.add('open');
  hydrateIcons($('#modal-card'));
  $$('[data-modal-close]').forEach(el => el.addEventListener('click', closeModal));
}

function showSettings() {
  const o = state.options;
  const field = (key, label, hint, min, max, step) => `
    <label class="setting-item">
      <span>${label}</span>
      <input type="number" id="limit-${key}" data-limit="${key}" min="${min}" max="${max}" step="${step}" value="${o[key]}" />
      <small>${hint}</small>
    </label>`;
  $('#modal-card').innerHTML = `
    <button class="icon-btn small modal-close" data-modal-close data-icon="close"></button>
    <div class="eyebrow">SETTINGS · RENDER LIMITS</div>
    <h2>性能与显示阈值</h2>
    <p class="modal-lead">这些参数只影响 3D 交互视图和实时检测屏，不会改变场景几何或物理方程。调整后立即重算。</p>
    <div class="settings-grid">
      ${field('wavelengthCap', '3D 可见波长上限', '每个光源参与交互视图的波长数。光谱扫描不受此值影响。', 2, 4096, 1)}
      ${field('detectorDisplayFloorPct', '检测屏显示阈值 (%)', '低于初始光线该比例功率的命中不绘制。设为 0 可显示所有微弱命中。', 0, 50, 0.1)}
      ${field('spectrumMinRelPct', '光谱扫描最小功率 (%)', '光谱扫描时丢弃低于该比例功率的分支。设为 0 保留全部。', 0, 50, 0.1)}
      ${field('rayDisplayCap', '可见线段上限', '3D 视图最多绘制多少条线段；超出后均匀抽样。', 500, 20000, 100)}
      ${field('maxRays', '最大追迹光线', '单次交互追迹最多处理的光线数。', 10000, 1000000, 1000)}
      ${field('maxSegments', '最大线段数', '单次交互追迹最多生成的线段数。', 20000, 2000000, 1000)}
      ${field('seedBudget', '种子预算', '光源初始种子数上限；实际还会限制在最大光线数/12 内，给下游光路留出预算。', 5000, 1000000, 1000)}
      ${field('maxDetectorHits', '检测屏落点上限', '实时热图/统计最多保存的落点数。', 1000, 1000000, 1000)}
    </div>
    <div class="modal-foot">
      <small>数值越大越完整，也越耗 CPU/GPU。修改检测屏显示阈值是查看微弱光斑的最直接方式。</small>
      <div class="settings-actions">
        <button class="ghost-btn" id="settings-reset">恢复默认</button>
        <button class="primary-btn" id="settings-apply">应用并重算</button>
      </div>
    </div>`;
  $('#modal').classList.add('open');
  hydrateIcons($('#modal-card'));
  $$('[data-modal-close]').forEach(el => el.addEventListener('click', closeModal));
  $('#settings-reset').addEventListener('click', () => {
    Object.assign(state.options, DEFAULT_LIMITS);
    saveSettings();
    viewport.setOptions(state.options);
    closeModal();
    scheduleTrace(0);
    toast('已恢复默认显示阈值');
  });
  $('#settings-apply').addEventListener('click', () => {
    const read = (key, min, max) => {
      const el = $(`#limit-${key}`);
      let v = Number(el?.value);
      if (!Number.isFinite(v)) v = DEFAULT_LIMITS[key];
      v = Math.max(min, Math.min(max, v));
      state.options[key] = v;
    };
    read('wavelengthCap', 2, 4096);
    read('detectorDisplayFloorPct', 0, 50);
    read('spectrumMinRelPct', 0, 50);
    read('rayDisplayCap', 500, 20000);
    read('maxRays', 10000, 1000000);
    read('maxSegments', 20000, 2000000);
    read('seedBudget', 5000, 1000000);
    read('maxDetectorHits', 1000, 1000000);
    state.options.seedBudget = Math.min(state.options.seedBudget, state.options.maxRays);
    saveSettings();
    viewport.setOptions(state.options);
    closeModal();
    scheduleTrace(0);
    toast('显示阈值已应用');
  });
}

function closeModal() {
  $('#modal').classList.remove('open');
}

function showConfirm(message, onConfirm) {
  $('#modal-card').innerHTML = `
    <div class="eyebrow">CONFIRM</div>
    <h2>请确认</h2>
    <p class="modal-lead">${escapeHtml(message)}</p>
    <div class="modal-foot">
      <button class="ghost-btn" data-cancel>取消</button>
      <button class="primary-btn" data-confirm>继续</button>
    </div>`;
  $('#modal').classList.add('open');
  $('[data-cancel]').addEventListener('click', closeModal);
  $('[data-confirm]').addEventListener('click', () => { closeModal(); onConfirm(); });
}

/* -------------------------------------------------------------------------- */
/* UI binding                                                                 */
/* -------------------------------------------------------------------------- */

function renderPresetMenu() {
  const host = $('#preset-list');
  host.innerHTML = PRESETS.map(p => `
    <button class="preset-item" data-preset="${p.id}">
      <span class="pi-name">${p.name}</span>
      <span class="pi-en">${p.en}</span>
      <span class="pi-desc">${p.desc}</span>
    </button>`).join('');
  $$('.preset-item', host).forEach(btn => {
    btn.addEventListener('click', () => loadPreset(btn.dataset.preset));
  });
}

function applyPaletteState() {
  document.body.classList.toggle('palette-collapsed', !!state.options.paletteCollapsed);
  const collapse = $('#btn-palette-collapse');
  if (collapse) collapse.setAttribute('aria-expanded', String(!state.options.paletteCollapsed));
}

function setPaletteCollapsed(collapsed) {
  state.options.paletteCollapsed = !!collapsed;
  applyPaletteState();
  saveSettings();
}

function bindGlobalUI() {
  hydrateIcons();
  updateHistoryButtons();

  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  $('#btn-new').addEventListener('click', newSceneFile);
  $('#btn-save').addEventListener('click', () => saveScene());
  $('#btn-open').addEventListener('click', openSceneFile);
  $('#btn-export').addEventListener('click', () => openPopover('export-menu'));
  $('#btn-settings').addEventListener('click', showSettings);
  $('#btn-help').addEventListener('click', showHelp);
  $('#btn-presets').addEventListener('click', () => openPopover('preset-menu'));
  $('#empty-preset').addEventListener('click', () => openPopover('preset-menu'));
  $('#btn-reset-view').addEventListener('click', () => {
    viewport.resetCamera();
    $$('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === 'perspective'));
  });
  $('#btn-export-png').addEventListener('click', () => { closePopovers(); exportPng(); });
  $('#btn-export-json').addEventListener('click', () => { closePopovers(); exportJson(); });
  $('#btn-export-csv').addEventListener('click', () => { closePopovers(); exportCsv(); });
  $('#btn-focus').addEventListener('click', () => state.selectedId && viewport.focusObject(state.selectedId));
  $('#btn-delete').addEventListener('click', deleteSelected);
  $('#file-input').addEventListener('change', ev => handleFile(ev.target.files?.[0]));

  $$('[data-close]').forEach(btn => btn.addEventListener('click', () => {
    document.getElementById(btn.dataset.close)?.classList.remove('open');
  }));
  document.addEventListener('pointerdown', ev => {
    if (!ev.target.closest('.popover') && !ev.target.closest('#btn-presets') &&
        !ev.target.closest('#btn-export') && !ev.target.closest('#empty-preset')) closePopovers();
  });
  $('#modal').addEventListener('click', ev => {
    if (ev.target === $('#modal')) closeModal();
  });

  $('#scene-name').addEventListener('focus', beginEdit);
  $('#scene-name').addEventListener('input', ev => setSceneName(ev.target.value));
  $('#scene-name').addEventListener('blur', () => endEdit());
  $('#scene-name').addEventListener('keydown', ev => {
    if (ev.key === 'Enter') ev.target.blur();
  });

  $('#tool-search').addEventListener('input', ev => renderPalette(ev.target.value));
  $('#tool-search').addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      ev.target.value = '';
      renderPalette('');
      ev.target.blur();
    }
  });

  $('#btn-palette').addEventListener('click', () => {
    document.body.classList.toggle('palette-open');
    document.body.classList.remove('inspector-open');
  });
  const paletteCollapse = $('#btn-palette-collapse');
  if (paletteCollapse) paletteCollapse.addEventListener('click', () => setPaletteCollapsed(true));
  const paletteReopen = $('#btn-palette-reopen');
  if (paletteReopen) paletteReopen.addEventListener('click', () => setPaletteCollapsed(false));
  $('#btn-inspector').addEventListener('click', () => {
    document.body.classList.toggle('inspector-open');
    document.body.classList.remove('palette-open');
    if (!state.selectedId) {
      state.selectedId = null;
      renderInspector();
    }
  });

  $$('.view-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      viewport.setView(btn.dataset.view);
      $$('.view-btn').forEach(b => b.classList.toggle('active', b === btn));
    });
  });

  $$('[data-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.toggle;
      state.options[key] = !state.options[key];
      btn.classList.toggle('active', state.options[key]);
      viewport.setOptions(state.options);
      saveSettings();
    });
  });

  $$('[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      viewport.setTransformMode(btn.dataset.mode);
      $$('[data-mode]').forEach(b => b.classList.toggle('active', b === btn));
    });
  });

  // Drag & drop onto the 3D viewport.
  const viewportEl = $('#viewport');
  viewportEl.addEventListener('dragover', ev => {
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    if (state.dragTool) {
      const point = viewport.groundPointFromEvent(ev);
      viewport.showDropMarker(point);
      $('#drop-overlay').classList.add('active');
    }
  });
  viewportEl.addEventListener('dragleave', ev => {
    if (!ev.relatedTarget || !viewportEl.contains(ev.relatedTarget)) viewport.hideDropMarker();
  });
  viewportEl.addEventListener('drop', ev => {
    ev.preventDefault();
    $('#drop-overlay').classList.remove('active');
    viewport.hideDropMarker();
    const id = state.dragTool || ev.dataTransfer.getData('application/x-lumen-tool') || ev.dataTransfer.getData('text/plain');
    state.dragTool = null;
    if (!id || !TOOLS[id]) return;
    const point = viewport.groundPointFromEvent(ev);
    addObject(id, point);
  });

  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('resize', () => {
    if (window.innerWidth > 1040) {
      document.body.classList.remove('palette-open', 'inspector-open');
    }
  });
  window.addEventListener('beforeunload', () => {
    if (/^#scene=/.test(location.hash || '')) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeScene(true))); } catch (_) {}
  });
}

function isTypingTarget(target) {
  return target && (
    target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' || target.isContentEditable
  );
}

function handleKeydown(ev) {
  const typing = isTypingTarget(ev.target);
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !typing) {
    ev.preventDefault();
    if (ev.shiftKey) redo(); else undo();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y' && !typing) {
    ev.preventDefault();
    redo();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
    ev.preventDefault();
    saveScene({ asNew: ev.shiftKey });
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'o') {
    ev.preventDefault();
    openSceneFile();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'n') {
    ev.preventDefault();
    newSceneFile();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'd' && !typing) {
    ev.preventDefault();
    duplicateSelected();
    return;
  }
  if (ev.key === 'Escape') {
    closePopovers();
    closeModal();
    document.body.classList.remove('palette-open', 'inspector-open');
    if (state.selectedId && !typing) clearSelection();
    return;
  }
  if (typing) return;
  if (ev.key === '?') {
    ev.preventDefault();
    showHelp();
    return;
  }
  if (ev.key === '/') {
    ev.preventDefault();
    document.body.classList.add('palette-open');
    setTimeout(() => $('#tool-search').focus(), 30);
    return;
  }
  if (ev.key === 'Delete' || ev.key === 'Backspace') {
    if (state.selectedId) { ev.preventDefault(); deleteSelected(); }
    return;
  }
  const k = ev.key.toLowerCase();
  if (k === 'w') {
    viewport.setTransformMode('translate');
    $$('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === 'translate'));
  } else if (k === 'e') {
    viewport.setTransformMode('rotate');
    $$('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === 'rotate'));
  } else if (k === 'f' && state.selectedId) {
    viewport.focusObject(state.selectedId);
  } else if (k === 'g') {
    state.options.grid = !state.options.grid;
    viewport.setOptions(state.options);
    $$('[data-toggle="grid"]').forEach(b => b.classList.toggle('active', state.options.grid));
    saveSettings();
  } else if (k === 'l') {
    state.options.labels = !state.options.labels;
    viewport.setOptions(state.options);
    $$('[data-toggle="labels"]').forEach(b => b.classList.toggle('active', state.options.labels));
    saveSettings();
  } else if (k === 'v') {
    viewport.resetCamera();
    $$('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === 'perspective'));
  }
}

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */

function onStats({ fps }) {
  state.fps = fps;
  const stat = $('#stat-fps');
  if (stat) stat.textContent = fps;
  updateSceneStats();
}

const AI_TYPE_ALIASES = {
  beam: 'source-beam', wide: 'source-broadband', source: 'source-point',
  mirror: 'mirror-plane', spherical: 'mirror-spherical', parabola: 'mirror-parabolic',
  'ideal-mirror': 'mirror-ideal', lens: 'lens-spherical', asphere: 'lens-aspheric',
  'ideal-lens': 'lens-ideal', 'cyl-lens': 'lens-cylindrical', grin: 'glass-grin',
  bs: 'splitter', screen: 'detector', surface: 'custom-mirror',
  stop: 'aperture', iris: 'aperture', disk: 'blocker-disk',
};

const AI_PARAM_ALIASES = {
  w: 'width', h: 'height', d: 'diameter', f: 'focalLength', wl: 'wavelength',
  div: 'divergence', bright: 'brightness', spec: 'spectrum', trans: 'transmission',
  refl: 'reflectivity', thick: 'thickness', len: 'length', lines: 'lineDensity',
  orders: 'orderCount', eff: 'efficiency', disp: 'dispersion', apex: 'apexAngle',
  delta: 'deltaN', hole: 'holeDiameter', holew: 'holeWidth', holeh: 'holeHeight',
  grid: 'showGrid', heat: 'showHeatmap', ticks: 'showTicks',
  start: 'wlStart', end: 'wlEnd',
};

function aiNormalizeParams(params) {
  if (!params || typeof params !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(params)) {
    out[AI_PARAM_ALIASES[key] || key] = value;
  }
  return out;
}

function aiDirEuler(direction) {
  const len = Math.hypot(direction[0], direction[1], direction[2]);
  if (!(len > 1e-9)) return null;
  const x = direction[0] / len;
  const y = direction[1] / len;
  const z = direction[2] / len;
  let qx = -y, qy = x, qz = 0, qw = 1 + z;
  const ql = Math.hypot(qx, qy, qz, qw) || 1;
  qx /= ql; qy /= ql; qz /= ql; qw /= ql;
  const rx = Math.atan2(2 * (qw * qx - qy * qz), 1 - 2 * (qx * qx + qy * qy));
  const ry = Math.asin(Math.max(-1, Math.min(1, 2 * (qx * qz + qw * qy))));
  const rz = Math.atan2(2 * (qw * qz - qx * qy), 1 - 2 * (qy * qy + qz * qz));
  return [rx, ry, rz].map(v => Math.round(v * 180000 / Math.PI) / 1000);
}

function aiOrient(raw) {
  if (!Array.isArray(raw.lookAt) || raw.lookAt.length < 3) return raw;
  const origin = [
    Number.isFinite(Number(raw.x)) ? Number(raw.x) : 0,
    Number.isFinite(Number(raw.y)) ? Number(raw.y) : 4.35,
    Number.isFinite(Number(raw.z)) ? Number(raw.z) : 0,
  ];
  const target = raw.lookAt.map(Number);
  const euler = aiDirEuler([
    target[0] - origin[0],
    target[1] - origin[1],
    target[2] - origin[2],
  ]);
  if (!euler) return raw;
  return { ...raw, rx: euler[0], ry: euler[1], rz: euler[2] };
}

function aiCatalogPayload(type) {
  const wanted = type ? resolveType(String(type).trim()) : '';
  const list = wanted ? TOOL_LIST.filter(t => t.id === wanted || t.id === type) : TOOL_LIST;
  return {
    tools: (list.length ? list : TOOL_LIST).map(tool => ({
      id: tool.id,
      name: tool.name,
      en: tool.en,
      desc: tool.desc,
      defaults: tool.defaults,
      params: (tool.params || []).map(p => ({
        key: p.key, label: p.label, type: p.type,
        min: p.min, max: p.max, step: p.step, unit: p.unit,
        options: p.options,
      })),
    })),
  };
}

function aiTraceSummary() {
  const limits = state.options || {};
  const result = traceScene(state.objects, {
    collectSegments: false,
    maxSegments: limits.maxSegments,
    maxRays: limits.maxRays,
    seedBudget: Math.min(
      Math.max(1000, Number(limits.seedBudget) || 200000),
      Math.max(1000, Math.floor((Number(limits.maxRays) || 200000) / 12)),
    ),
    wavelengthCap: limits.wavelengthCap,
    maxDetectorHits: limits.maxDetectorHits,
  });
  const detectors = [...(result.detectorHits || new Map())].map(([id, dh]) => {
    const obj = state.objects.find(o => o.id === id);
    return {
      id,
      name: obj?.name || id,
      hits: dh?.count || 0,
      displayHits: dh?.displayCount || 0,
      power: dh?.power || 0,
    };
  });
  return { objects: state.objects.length, detectors };
}

function aiAddObject(raw, focus = false) {
  const input = aiOrient({
    ...raw,
    type: AI_TYPE_ALIASES[raw.type] || raw.type,
    params: aiNormalizeParams(raw.params),
  });
  const [obj] = sanitizeObjects([{ ...input, id: undefined }]);
  if (!obj) throw new Error('元件类型或参数无效');
  pushUndo();
  state.objects.push(obj);
  state.selectedId = obj.id;
  state.selectedIds = [obj.id];
  state.selectedGroupId = null;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  if (focus) viewport.focusObject(obj.id);
  return obj;
}

function aiUpdateObject(id, patch) {
  const obj = state.objects.find(o => o.id === id);
  if (!obj) throw new Error(`找不到元件 ${id}`);
  const next = { ...obj, params: { ...obj.params, ...aiNormalizeParams(patch.params) } };
  for (const key of ['name', 'x', 'y', 'z', 'rx', 'ry', 'rz']) {
    if (patch[key] !== undefined) next[key] = patch[key];
  }
  const [clean] = sanitizeObjects([aiOrient(next)]);
  if (!clean) throw new Error('修改后的元件参数无效');
  pushUndo();
  Object.assign(obj, clean);
  state.selectedId = obj.id;
  state.selectedIds = [obj.id];
  state.selectedGroupId = null;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  return obj;
}

function aiRemoveObject(id) {
  const index = state.objects.findIndex(o => o.id === id);
  if (index < 0) throw new Error(`找不到元件 ${id}`);
  pushUndo();
  const [removed] = state.objects.splice(index, 1);
  if (state.selectedId === id) state.selectedId = null;
  state.selectedIds = [];
  syncScene();
  renderInspector();
  scheduleTrace(0);
  return { id, name: removed.name };
}

function aiClearScene() {
  pushUndo();
  state.objects = [];
  state.selectedId = null;
  state.selectedIds = [];
  state.selectedGroupId = null;
  syncScene();
  renderInspector();
  scheduleTrace(0);
  return { objects: 0 };
}

function startAICopilot() {
  if (!$('#ai-dock')) return;
  initAIPanel({
    getSceneName: () => state.name,
    getObjects: () => state.objects,
    getCatalog: aiCatalogPayload,
    addObject: aiAddObject,
    updateObject: aiUpdateObject,
    removeObject: aiRemoveObject,
    clearScene: aiClearScene,
    traceSummary: aiTraceSummary,
    focusObject: id => viewport.focusObject(id),
  });
}

function boot() {
  loadSettings();
  applyPaletteState();
  viewport = new Viewport($('#viewport'), {
    onSelectionChange(id) {
      if (id) {
        const obj = state.objects.find(o => o.id === id);
        if (obj?.groupId) {
          selectGroup(obj.groupId);
          return;
        }
      }
      state.selectedId = id;
      state.selectedIds = id ? [id] : [];
      state.selectedGroupId = null;
      document.body.classList.toggle('has-selection', !!id);
      renderInspector();
      detectorDock?.followSelection(id);
    },
    onTransformStart() {
      beginEdit();
    },
    onTransform(data, live) {
      if (!live) return;
      scheduleTrace(35);
      syncTransformFields();
      if (state.selectedId === data.id) {
        const title = $('#obj-name-edit');
        void title;
      }
    },
    onGroupTransform(updates, live) {
      if (!live) return;
      for (const update of updates) {
        const obj = state.objects.find(o => o.id === update.id);
        if (!obj) continue;
        obj.x = update.x;
        obj.y = update.y;
        obj.z = update.z;
        obj.rx = update.rx;
        obj.ry = update.ry;
        obj.rz = update.rz;
      }
      scheduleTrace(35);
    },
    onTransformEnd(wasGroup) {
      endEdit();
      scheduleTrace(0);
      if (wasGroup && state.selectedGroupId) applyMultiOrGroupSelection();
    },
    onSelectOnly() {
      // A simple click should not start an edit.
    },
    onStats,
  });

  viewport.setOptions(state.options);
  $$('[data-toggle]').forEach(btn => {
    btn.classList.toggle('active', !!state.options[btn.dataset.toggle]);
  });
  renderPresetMenu();
  renderPalette('');
  bindGlobalUI();

  // Restore local autosave, otherwise open the lens demo.
  let restored = false;
  let usedSavedCamera = false;
  let bootView = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (data && Array.isArray(data.objects) && data.app === 'Lumen3D') {
        state.objects = sanitizeObjects(data.objects);
        state.name = typeof data.name === 'string' ? data.name : '恢复的场景';
        $('#scene-name').value = state.name;
        state.selectedId = null;
        viewport.setObjects(state.objects, null);
        if (data.camera?.pos && data.camera?.target) {
          viewport.setCameraState(data.camera.pos, data.camera.target, true);
          usedSavedCamera = true;
        } else {
          viewport.frameAll();
        }
        restored = true;
      }
    }
  } catch (_) { restored = false; }

  if (!restored) {
    const scene = presetScene('lens');
    state.objects = scene.objects;
    state.name = '球面透镜聚焦';
    state.presetId = 'lens';
    $('#scene-name').value = state.name;
    viewport.setObjects(state.objects, null);
    bootView = scene.camera || null;
    if (bootView?.pos && bootView?.target) {
      viewport.frameAllFrom(bootView.pos, bootView.target);
    } else {
      viewport.frameAll();
    }
  }

  renderInspector();
  updateHistoryButtons();
  document.body.classList.toggle('is-empty', state.objects.length === 0);
  scheduleTrace(80);
  window.__LUMEN3D__ = {
    state, viewport, traceScene, loadPreset,
    newSceneFile, openSceneFile, saveScene, updateFileStatus,
    elementPlane, normalMetrics,
  };
  startAICopilot();
  detectorDock = initDetectorDock({
    getObjects: () => state.objects,
    getSelectedId: () => state.selectedId,
    wavelengthCss,
  });

  // A skill-generated preview URL carries the whole scene in #scene=<base64url>.
  try {
    const hashScene = sceneFromLocationHash();
    if (hashScene) {
      loadSceneData(hashScene, { pushHistory: false, autosave: false });
      state.fileHandle = null;
      updateFileStatus();
      // The hash scene owns the view: if it has a camera, loadSceneData used
      // it; otherwise it already called frameAll(). Do not let the boot path
      // re-apply a camera from the previously autosaved scene.
      usedSavedCamera = true;
      document.body.classList.toggle('is-empty', state.objects.length === 0);
      toast(`已从链接载入「${state.name}」`, 'info', 2600);
    }
  } catch (err) {
    toast(`场景链接无效：${err.message}`, 'warn');
  }

  if (!usedSavedCamera) {
    // Layout/aspect is only reliable after the first frame; frame the scene
    // once more so narrow (portrait) viewports do not crop the optical bench.
    setTimeout(() => {
      if (state.selectedId) return;
      if (bootView?.pos && bootView?.target) viewport.frameAllFrom(bootView.pos, bootView.target);
      else viewport.frameAll();
    }, 220);
  }
  setTimeout(() => {
    toast('拖入元件开始实验，或按 ? 查看快捷键', 'info', 3200);
  }, 700);
}

try {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2') || probe.getContext('webgl') || probe.getContext('experimental-webgl');
  if (!gl) throw new Error('当前浏览器或显卡驱动未启用 WebGL。');
  boot();
} catch (err) {
  console.error(err);
  const app = $('#app');
  if (app) {
    app.innerHTML = `
      <div style="height:100%;display:grid;place-items:center;padding:28px;background:radial-gradient(circle at 50% 25%,#0c2530,#04090d 70%);color:#e4f7fb;font-family:Segoe UI,Microsoft YaHei,sans-serif">
        <div style="max-width:520px;border:1px solid rgba(119,224,246,.22);border-radius:18px;padding:26px 28px;background:rgba(6,18,24,.9);box-shadow:0 30px 90px rgba(0,0,0,.55)">
          <div style="font-size:10px;letter-spacing:.24em;color:#ffbd73;margin-bottom:10px">LUMEN3D · WEBGL</div>
          <h1 style="font-size:24px;font-weight:500;margin:0 0 10px">无法启动三维视口</h1>
          <p style="font-size:12px;line-height:1.8;color:#93b1bb;margin:0 0 16px">${escapeHtml(err.message || String(err))}<br>请尝试使用最新版 Chrome / Edge，并在浏览器设置中启用硬件加速。</p>
          <button onclick="location.reload()" style="height:34px;padding:0 16px;border:1px solid rgba(153,242,255,.4);border-radius:8px;background:linear-gradient(180deg,#8bedff,#57cbe2);color:#041a21;font-weight:600;cursor:pointer">重新加载</button>
        </div>
      </div>`;
  }
}
