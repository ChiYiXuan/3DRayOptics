/* Floating detector viewer: an always-available spot image independent of the
 * current 3D camera view. Supports pan/zoom, resizing and dimension marks. */

const DOCK_KEY = 'lumen3d.detectorDock.v1';
const MARKS_KEY = 'lumen3d.detectorMarks.v1';

function loadJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch (_) { return {}; }
}

function saveJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function initDetectorDock(api) {
  const dock = document.getElementById('detector-dock');
  if (!dock) return null;
  const canvas = document.getElementById('detector-canvas');
  const wrap = document.getElementById('detector-canvas-wrap');
  const ctx = canvas.getContext('2d');
  const select = document.getElementById('detector-select');
  const meta = document.getElementById('detector-meta');
  const scale = document.getElementById('detector-scale');
  const collapse = document.getElementById('detector-collapse');
  const handle = document.getElementById('detector-drag-handle');
  const resizer = document.getElementById('detector-resizer');
  const zoomOut = document.getElementById('detector-zoom-out');
  const zoomIn = document.getElementById('detector-zoom-in');
  const zoomInput = document.getElementById('detector-zoom-input');
  const viewReset = document.getElementById('detector-view-reset');
  const toolsHint = document.getElementById('detector-tools-hint');
  const markDelete = document.getElementById('detector-mark-delete');
  const markClear = document.getElementById('detector-mark-clear');
  const toolButtons = [...document.querySelectorAll('[data-detector-tool]')];

  const saved = loadJson(DOCK_KEY);
  const dockState = { ...saved };
  const allMarks = loadJson(MARKS_KEY);
  let currentId = saved.id || '';
  let collapsed = !!saved.collapsed;
  let zoom = clamp(Number(saved.zoom) || 1, 1, 50);
  let panX = Number(saved.panX) || 0;
  let panY = Number(saved.panY) || 0;
  let tool = 'pan';
  let selectedMark = null;
  let lastTrace = null;
  let lastView = null;
  let drag = null;

  const persist = (patch = {}) => {
    Object.assign(dockState, patch);
    saveJson(DOCK_KEY, dockState);
  };

  const marks = () => {
    if (!currentId) return [];
    if (!Array.isArray(allMarks[currentId])) allMarks[currentId] = [];
    return allMarks[currentId];
  };

  const persistMarks = () => saveJson(MARKS_KEY, allMarks);

  function setCollapsed(value) {
    collapsed = !!value;
    dock.classList.toggle('is-collapsed', collapsed);
    persist({ collapsed, id: currentId });
    if (!collapsed) resizeCanvas();
  }

  function updateZoomUi() {
    zoomInput.value = zoom < 10 ? zoom.toFixed(1) : String(Math.round(zoom * 10) / 10);
    zoomOut.disabled = zoom <= 1;
    zoomIn.disabled = zoom >= 50;
  }

  function setZoom(value) {
    zoom = clamp(Number(value) || 1, 1, 50);
    updateZoomUi();
    persist({ zoom });
    draw();
  }

  function resetView() {
    zoom = 1;
    panX = 0;
    panY = 0;
    updateZoomUi();
    persist({ zoom, panX, panY });
    draw();
  }

  function setTool(next) {
    tool = next;
    toolButtons.forEach(button => button.classList.toggle('active', button.dataset.detectorTool === tool));
    wrap.classList.toggle('tool-pan', tool === 'pan');
    wrap.classList.toggle('tool-circle', tool === 'circle');
    wrap.classList.toggle('tool-rect', tool === 'rect');
    toolsHint.textContent = tool === 'pan'
      ? '拖动平移 · 拖标注移动 · 点击选中'
      : tool === 'circle' ? '拖动绘制圆 · 显示直径' : '拖动绘制框 · 显示宽高';
    draw();
  }

  if (Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
    dock.style.left = `${saved.left}px`;
    dock.style.top = `${saved.top}px`;
    dock.style.right = 'auto';
  }
  if (Number.isFinite(saved.width)) dock.style.width = `${clamp(saved.width, 280, window.innerWidth - 12)}px`;

  function detectors() {
    return api.getObjects().filter(obj => obj.type === 'detector' && obj.visible !== false);
  }

  function chooseDetector() {
    const list = detectors();
    if (!list.length) { currentId = ''; return null; }
    if (!list.some(obj => obj.id === currentId)) {
      const selected = api.getSelectedId();
      currentId = list.some(obj => obj.id === selected) ? selected : list[0].id;
    }
    return list.find(obj => obj.id === currentId) || list[0];
  }

  function syncSelect(list) {
    const signature = list.map(obj => `${obj.id}:${obj.name}`).join('|');
    if (select.dataset.signature === signature) {
      select.value = currentId;
      return;
    }
    select.dataset.signature = signature;
    select.innerHTML = '';
    if (!list.length) {
      select.appendChild(el('option', '', '场景中无检测屏'));
      select.disabled = true;
      return;
    }
    select.disabled = false;
    for (const obj of list) {
      const option = el('option', '', obj.name || '检测屏');
      option.value = obj.id;
      select.appendChild(option);
    }
    select.value = currentId;
  }

  function makeView(obj) {
    const W = canvas.width;
    const H = canvas.height;
    const p = obj.params || {};
    const dw = Math.max(0.01, Number(p.width) || 12);
    const dh = Math.max(0.01, Number(p.height) || 9);
    const viewW = dw / zoom;
    const viewH = dh / zoom;
    const halfW = viewW / 2;
    const halfH = viewH / 2;
    panX = clamp(panX, -dw / 2 + halfW, dw / 2 - halfW);
    panY = clamp(panY, -dh / 2 + halfH, dh / 2 - halfH);
    const pad = 16;
    const fit = Math.min((W - pad * 2) / viewW, (H - pad * 2) / viewH);
    const rw = viewW * fit;
    const rh = viewH * fit;
    const rx = (W - rw) / 2;
    const ry = (H - rh) / 2;
    return {
      W, H, dw, dh, viewW, viewH, fit, rx, ry, rw, rh,
      centerX: panX, centerY: panY,
      toX: x => rx + ((Number(x) - panX) / viewW + 0.5) * rw,
      toY: y => ry + (0.5 - (Number(y) - panY) / viewH) * rh,
      fromPx: (px, py) => ({
        x: panX + ((px - rx) / rw - 0.5) * viewW,
        y: panY + (0.5 - (py - ry) / rh) * viewH,
      }),
    };
  }

  function label(text, x, y) {
    ctx.font = '9px "Segoe UI", sans-serif';
    const w = ctx.measureText(text).width + 8;
    ctx.fillStyle = 'rgba(3,10,13,.82)';
    ctx.fillRect(x, y - 11, w, 14);
    ctx.fillStyle = 'rgba(255,218,150,.95)';
    ctx.fillText(text, x + 4, y);
  }

  function drawMarks(view) {
    const list = marks();
    for (const mark of list) {
      const isSelected = selectedMark === mark.id;
      const color = isSelected ? 'rgba(215,255,82,.95)' : 'rgba(255,190,115,.82)';
      ctx.strokeStyle = color;
      ctx.lineWidth = isSelected ? 2 : 1.2;
      ctx.setLineDash(mark.type === 'rect' ? [5, 3] : []);
      if (mark.type === 'rect') {
        const x1 = view.toX(mark.x1), y1 = view.toY(mark.y1);
        const x2 = view.toX(mark.x2), y2 = view.toY(mark.y2);
        ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        ctx.setLineDash([]);
        const w = Math.abs(mark.x2 - mark.x1);
        const h = Math.abs(mark.y2 - mark.y1);
        label(`${w.toFixed(2)} × ${h.toFixed(2)} cm`, Math.min(x1, x2) + 3, Math.min(y1, y2) - 3);
      } else {
        const cx = view.toX(mark.cx), cy = view.toY(mark.cy);
        const r = mark.r * view.fit;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(cx - 4, cy); ctx.lineTo(cx + 4, cy);
        ctx.moveTo(cx, cy - 4); ctx.lineTo(cx, cy + 4);
        ctx.stroke();
        label(`Ø ${(mark.r * 2).toFixed(2)} cm`, cx + r + 3, cy - 3);
      }
    }
    if (drag && (drag.type === 'circle' || drag.type === 'rect')) {
      ctx.strokeStyle = 'rgba(215,255,82,.75)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      if (drag.type === 'rect') {
        const x1 = view.toX(drag.start.x), y1 = view.toY(drag.start.y);
        const x2 = view.toX(drag.current.x), y2 = view.toY(drag.current.y);
        ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        label(`${Math.abs(drag.current.x - drag.start.x).toFixed(2)} × ${Math.abs(drag.current.y - drag.start.y).toFixed(2)} cm`, Math.min(x1, x2) + 3, Math.min(y1, y2) - 3);
      } else {
        const cx = view.toX(drag.start.x), cy = view.toY(drag.start.y);
        const r = Math.hypot(drag.current.x - drag.start.x, drag.current.y - drag.start.y) * view.fit;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
        label(`Ø ${(r / view.fit * 2).toFixed(2)} cm`, cx + r + 3, cy - 3);
      }
      ctx.setLineDash([]);
    }
  }

  function draw() {
    const W = canvas.width;
    const H = canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#040c10';
    ctx.fillRect(0, 0, W, H);
    const obj = chooseDetector();
    if (!obj) {
      lastView = null;
      wrap.style.aspectRatio = '4 / 3';
      ctx.fillStyle = 'rgba(180,200,190,.6)';
      ctx.font = '12px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('添加检测屏后在这里观察光斑', W / 2, H / 2);
      ctx.textAlign = 'left';
      return;
    }

    const view = makeView(obj);
    lastView = view;
    wrap.style.aspectRatio = `${view.dw} / ${view.dh}`;
    const p = obj.params || {};
    const dh = lastTrace?.detectorHits?.get(obj.id);
    const bg = ctx.createRadialGradient(W / 2, H / 2, 8, W / 2, H / 2, Math.max(W, H) * 0.65);
    bg.addColorStop(0, 'rgba(22,60,68,.92)');
    bg.addColorStop(1, 'rgba(3,12,15,.96)');
    ctx.fillStyle = bg;
    ctx.fillRect(view.rx, view.ry, view.rw, view.rh);

    if (p.showGrid !== false) {
      ctx.strokeStyle = 'rgba(100,220,240,.14)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 8; i++) {
        const x = view.rx + view.rw * i / 8;
        const y = view.ry + view.rh * i / 8;
        ctx.beginPath(); ctx.moveTo(x, view.ry); ctx.lineTo(x, view.ry + view.rh); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(view.rx, y); ctx.lineTo(view.rx + view.rw, y); ctx.stroke();
      }
    }

    const axisX = view.toX(0);
    const axisY = view.toY(0);
    ctx.strokeStyle = 'rgba(120,240,255,.28)';
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    if (axisX >= view.rx && axisX <= view.rx + view.rw) {
      ctx.moveTo(axisX, view.ry); ctx.lineTo(axisX, view.ry + view.rh);
    }
    if (axisY >= view.ry && axisY <= view.ry + view.rh) {
      ctx.moveTo(view.rx, axisY); ctx.lineTo(view.rx + view.rw, axisY);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    const hits = dh?.hits || [];
    if (hits.length && p.showHeatmap !== false) {
      const step = Math.max(1, Math.ceil(hits.length / 6000));
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < hits.length; i += step) {
        const hit = hits[i];
        const hx = Number(hit.x || 0);
        const hy = Number(hit.y || 0);
        if (hx < panX - view.viewW / 2 || hx > panX + view.viewW / 2 ||
            hy < panY - view.viewH / 2 || hy > panY + view.viewH / 2) continue;
        const base = hit.baseIntensity ?? hit.intensity ?? 0;
        const rel = base > 0 ? Math.min(1, (hit.intensity || 0) / base) : 0;
        const px = view.toX(hx);
        const py = view.toY(hy);
        const radius = 1.2 + rel * 2.4;
        ctx.globalAlpha = Math.min(0.75, 0.16 + rel * 0.55);
        ctx.fillStyle = api.wavelengthCss(hit.wl || 550);
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }

    if (dh && Number.isFinite(dh.meanX) && Number.isFinite(dh.meanY)) {
      const cx = view.toX(dh.meanX);
      const cy = view.toY(dh.meanY);
      if (cx >= view.rx && cx <= view.rx + view.rw && cy >= view.ry && cy <= view.ry + view.rh) {
        ctx.strokeStyle = 'rgba(215,255,82,.9)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(cx - 7, cy); ctx.lineTo(cx + 7, cy);
        ctx.moveTo(cx, cy - 7); ctx.lineTo(cx, cy + 7);
        ctx.stroke();
      }
    }

    drawMarks(view);

    ctx.strokeStyle = 'rgba(140,245,255,.7)';
    ctx.lineWidth = 2;
    ctx.strokeRect(view.rx + 0.5, view.ry + 0.5, view.rw - 1, view.rh - 1);
    ctx.fillStyle = 'rgba(190,255,255,.72)';
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.fillText(`${view.viewW.toFixed(zoom > 4 ? 2 : 1)} × ${view.viewH.toFixed(zoom > 4 ? 2 : 1)} cm`, view.rx + 5, view.ry + view.rh - 6);
  }

  function renderMeta(obj, dh) {
    if (!obj) {
      meta.innerHTML = '<span>等待检测屏</span>';
      scale.textContent = '';
      return;
    }
    const p = obj.params || {};
    scale.textContent = `${Number(p.width) || 12} × ${Number(p.height) || 9} cm`;
    if (!dh) {
      meta.innerHTML = '<span>暂无落点</span>';
      return;
    }
    const rms = Math.hypot(dh.rmsX || 0, dh.rmsY || 0);
    meta.innerHTML = `
      <div><b>${dh.count}</b><span>命中</span></div>
      <div><b>${(dh.meanX || 0).toFixed(2)}, ${(dh.meanY || 0).toFixed(2)}</b><span>质心 cm</span></div>
      <div><b>${rms.toFixed(3)}</b><span>RMS cm</span></div>
      <div><b>${(dh.power || 0).toExponential(2)}</b><span>功率</span></div>
    `;
  }

  function refresh() {
    const list = detectors();
    const obj = chooseDetector();
    syncSelect(list);
    const dh = obj && lastTrace ? lastTrace.detectorHits?.get(obj.id) : null;
    draw();
    renderMeta(obj, dh);
  }

  function setTrace(trace) {
    lastTrace = trace;
    refresh();
  }

  function followSelection(id) {
    const obj = api.getObjects().find(o => o.id === id);
    if (!obj || obj.type !== 'detector') return;
    if (currentId !== id) {
      currentId = id;
      selectedMark = null;
      persist({ id: currentId, collapsed });
    }
    refresh();
  }

  function resizeCanvas() {
    if (collapsed) return;
    const rect = wrap.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const width = Math.max(240, Math.round(rect.width));
    const height = Math.max(140, Math.round(rect.height));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    draw();
  }

  function pointerPoint(event) {
    const rect = canvas.getBoundingClientRect();
    const px = (event.clientX - rect.left) * canvas.width / rect.width;
    const py = (event.clientY - rect.top) * canvas.height / rect.height;
    return { px, py, ...(lastView ? lastView.fromPx(px, py) : { x: 0, y: 0 }) };
  }

  function hitMark(point) {
    if (!lastView) return null;
    const list = marks();
    for (let i = list.length - 1; i >= 0; i--) {
      const mark = list[i];
      if (mark.type === 'rect') {
        if (point.x >= Math.min(mark.x1, mark.x2) && point.x <= Math.max(mark.x1, mark.x2) &&
            point.y >= Math.min(mark.y1, mark.y2) && point.y <= Math.max(mark.y1, mark.y2)) return mark;
      } else if (Math.hypot(point.x - mark.cx, point.y - mark.cy) <= mark.r) {
        return mark;
      }
    }
    return null;
  }

  function addRoundId() {
    return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  select.addEventListener('change', () => {
    currentId = select.value;
    selectedMark = null;
    persist({ id: currentId, collapsed });
    refresh();
  });

  collapse.addEventListener('click', () => setCollapsed(!collapsed));
  zoomOut.addEventListener('click', () => setZoom(zoom / 1.5));
  zoomIn.addEventListener('click', () => setZoom(zoom * 1.5));
  zoomInput.addEventListener('change', () => setZoom(zoomInput.value));
  zoomInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); zoomInput.blur(); }
  });
  viewReset.addEventListener('click', resetView);

  toolButtons.forEach(button => {
    button.addEventListener('click', () => setTool(button.dataset.detectorTool));
  });
  markDelete.addEventListener('click', () => {
    if (!selectedMark) return;
    const list = marks();
    const index = list.findIndex(mark => mark.id === selectedMark);
    if (index >= 0) list.splice(index, 1);
    selectedMark = null;
    persistMarks();
    draw();
  });
  markClear.addEventListener('click', () => {
    if (!marks().length) return;
    if (!confirm('清空当前检测屏的所有尺寸标注？')) return;
    allMarks[currentId] = [];
    selectedMark = null;
    persistMarks();
    draw();
  });

  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    setZoom(zoom * (event.deltaY < 0 ? 1.25 : 0.8));
  }, { passive: false });

  function moveMark(mark, original, dx, dy, view) {
    if (mark.type === 'rect') {
      const minX = Math.min(original.x1, original.x2);
      const maxX = Math.max(original.x1, original.x2);
      const minY = Math.min(original.y1, original.y2);
      const maxY = Math.max(original.y1, original.y2);
      let sx = dx;
      let sy = dy;
      if (minX + sx < -view.dw / 2) sx = -view.dw / 2 - minX;
      if (maxX + sx > view.dw / 2) sx = view.dw / 2 - maxX;
      if (minY + sy < -view.dh / 2) sy = -view.dh / 2 - minY;
      if (maxY + sy > view.dh / 2) sy = view.dh / 2 - maxY;
      mark.x1 = original.x1 + sx;
      mark.x2 = original.x2 + sx;
      mark.y1 = original.y1 + sy;
      mark.y2 = original.y2 + sy;
    } else {
      const r = original.r;
      mark.cx = clamp(original.cx + dx, -view.dw / 2 + r, view.dw / 2 - r);
      mark.cy = clamp(original.cy + dy, -view.dh / 2 + r, view.dh / 2 - r);
    }
  }

  canvas.addEventListener('pointerdown', event => {
    if (!lastView) return;
    const point = pointerPoint(event);
    try { canvas.setPointerCapture(event.pointerId); } catch (_) {}
    if (tool === 'pan') {
      const hit = hitMark(point);
      if (hit) {
        selectedMark = hit.id;
        drag = { type: 'mark', mark: hit, original: { ...hit }, start: point, moved: false };
      } else {
        drag = { type: 'pan', startX: event.clientX, startY: event.clientY, panX, panY, moved: false };
      }
    } else {
      drag = { type: tool, start: point, current: point, moved: false };
    }
    draw();
  });

  canvas.addEventListener('pointermove', event => {
    if (!drag || !lastView) return;
    if (drag.type === 'pan') {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      panX = drag.panX - dx * lastView.viewW / lastView.rw;
      panY = drag.panY + dy * lastView.viewH / lastView.rh;
      wrap.classList.toggle('is-panning', true);
      draw();
    } else if (drag.type === 'mark') {
      const point = pointerPoint(event);
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      if (Math.hypot(dx, dy) > 0.02) drag.moved = true;
      moveMark(drag.mark, drag.original, dx, dy, lastView);
      draw();
    } else {
      drag.current = pointerPoint(event);
      drag.moved = Math.hypot(drag.current.x - drag.start.x, drag.current.y - drag.start.y) > 0.03;
      draw();
    }
  });

  function finishPointer(event) {
    if (!drag) return;
    if (drag.type === 'pan') {
      wrap.classList.remove('is-panning');
      if (!drag.moved) {
        const hit = hitMark(pointerPoint(event));
        selectedMark = hit?.id || null;
      }
      persist({ panX, panY });
    } else if (drag.type === 'mark') {
      if (drag.moved) persistMarks();
    } else if (drag.moved) {
      const list = marks();
      if (drag.type === 'rect') {
        list.push({
          id: addRoundId(), type: 'rect',
          x1: drag.start.x, y1: drag.start.y,
          x2: drag.current.x, y2: drag.current.y,
        });
      } else {
        const r = Math.hypot(drag.current.x - drag.start.x, drag.current.y - drag.start.y);
        if (r > 0.02) list.push({ id: addRoundId(), type: 'circle', cx: drag.start.x, cy: drag.start.y, r });
      }
      selectedMark = list[list.length - 1]?.id || null;
      persistMarks();
    }
    drag = null;
    draw();
  }
  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', () => {
    if (drag?.type === 'mark') Object.assign(drag.mark, drag.original);
    drag = null;
    wrap.classList.remove('is-panning');
    draw();
  });
  canvas.addEventListener('dblclick', () => { if (tool === 'pan') resetView(); });

  resizer.addEventListener('pointerdown', event => {
    event.preventDefault();
    const rect = dock.getBoundingClientRect();
    drag = { type: 'resize', startX: event.clientX, width: rect.width };
    dock.classList.add('is-resizing');
    try { resizer.setPointerCapture(event.pointerId); } catch (_) {}
  });
  resizer.addEventListener('pointermove', event => {
    if (!drag || drag.type !== 'resize') return;
    const width = clamp(drag.width + event.clientX - drag.startX, 280, window.innerWidth - 12);
    dock.style.width = `${width}px`;
    persist({ width });
    resizeCanvas();
  });
  function endResize() {
    if (!drag || drag.type !== 'resize') return;
    drag = null;
    dock.classList.remove('is-resizing');
    resizeCanvas();
  }
  resizer.addEventListener('pointerup', endResize);
  resizer.addEventListener('pointercancel', endResize);

  let dragWindow = null;
  handle.addEventListener('pointerdown', event => {
    if (event.target.closest('button, select')) return;
    const rect = dock.getBoundingClientRect();
    dragWindow = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    dock.classList.add('is-dragging');
    dock.style.left = `${rect.left}px`;
    dock.style.top = `${rect.top}px`;
    dock.style.right = 'auto';
    try { handle.setPointerCapture(event.pointerId); } catch (_) {}
  });
  handle.addEventListener('pointermove', event => {
    if (!dragWindow) return;
    const rect = dock.getBoundingClientRect();
    const left = clamp(event.clientX - dragWindow.dx, 4, window.innerWidth - rect.width - 4);
    const top = clamp(event.clientY - dragWindow.dy, 58, window.innerHeight - 40);
    dock.style.left = `${left}px`;
    dock.style.top = `${top}px`;
    persist({ left, top, id: currentId, collapsed });
  });
  const endWindowDrag = () => {
    if (!dragWindow) return;
    dragWindow = null;
    dock.classList.remove('is-dragging');
  };
  handle.addEventListener('pointerup', endWindowDrag);
  handle.addEventListener('pointercancel', endWindowDrag);

  window.addEventListener('resize', () => {
    const rect = dock.getBoundingClientRect();
    if (rect.left > window.innerWidth - 60) dock.style.left = `${window.innerWidth - rect.width - 8}px`;
    if (rect.top > window.innerHeight - 60) dock.style.top = `${window.innerHeight - 60}px`;
    resizeCanvas();
  });

  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => resizeCanvas());
    observer.observe(wrap);
  }

  setCollapsed(collapsed);
  updateZoomUi();
  setTool(tool);
  resizeCanvas();
  refresh();
  return { refresh, setTrace, followSelection };
}
