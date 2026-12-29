/* In-page optical copilot. The model talks to the scene only through tools, so
 * every edit is applied by the local app and is visible immediately. */

const AI_KEY = 'lumen3d.ai.v1';
// Reasoning models (deepseek-flash et al.) spend the output budget on hidden
// reasoning first. A small cap is used up before the first tool call, which
// makes the copilot look like it "refuses to edit" — keep this generous.
const MAX_OUTPUT_TOKENS = 32000;
const DEFAULT_CONFIG = {
  endpoint: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-chat',
  apiKey: '',
  autoFocus: false,
  collapsed: false,
};

const SYSTEM_PROMPT = `你是 Lumen3D 的三维光路助手。你的任务是通过工具直接修改画布中的光路，而不是只给建议或只读取场景。

最关键的规则：
- 用户提出“加、删、改、移动、旋转、对准、替换、搭建”等修改请求时，禁止只回复计划、确认或解释；必须立即调用修改工具完成下一步。
- 如果已经调用过 get_scene 或 get_catalog，下一步必须继续调用 add_object / update_object / remove_object / clear_scene，不能停下来。
- 每次只做一件事；做完一步可以继续下一步，但每一步都必须是一个实际工具调用。
- 坐标单位 cm；光学平台在 y=0，常规元件放在 y≈4.35。光源沿局部 +Z 发射，检测屏只接收局部 +Z 正面来光。
- 平面镜局部 +Z 是法线；45° 镜常用 ry=45。正焦距会聚。常规光阑 type=aperture，矩形光阑 type=aperture-rect。
- 常用 type：source-ray、source-beam、source-broadband、source-point、source-cone、mirror-plane、mirror-spherical、mirror-parabolic、mirror-ideal、splitter、dichroic、lens-spherical、lens-aspheric、lens-ideal、lens-cylindrical、glass-plane、glass-ball、glass-grin、prism、grating、aperture、aperture-rect、blocker-plane、blocker-disk、detector、ruler、protractor、label、arrow、custom-mirror、custom-glass。
- 添加元件时优先复用场景中同类元件的参数；例如“和现有光阑一样规格”就读取现有光阑的 params，而不是猜。
- “不要放太远”“对准光束中心”要结合当前场景坐标和新元件相对位置来判断，不要随机放。
- 新增元件后，如需确认光是否到达检测屏，调用 trace_scene 并简要报告 hits。
- 只有用户明确要求一次完成时才批量操作；否则一步一步来。
- 不要编造工具结果。工具报错时，根据错误修正一次；仍失败就说明原因。

如果当前接口不支持工具调用，不要只输出自然语言；必须只输出一个严格 JSON 动作：
{"tool":"add_object","args":{"type":"aperture","x":0,"y":4.35,"z":8,"params":{}}}
允许的 tool 与工具名相同，args 是该工具的 JSON 参数。不要用 Markdown 代码块，不要输出 JSON 以外的文字。`;

const TOOL_LABELS = {
  get_scene: '读取场景',
  get_catalog: '查询元件参数',
  add_object: '添加元件',
  update_object: '调整元件',
  remove_object: '删除元件',
  clear_scene: '清空场景',
  trace_scene: '追迹检查',
};

const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'get_scene',
      description: '读取当前场景中的全部元件、位置、朝向和参数，以及检测屏摘要。需要细节时调用；调用后必须继续完成用户的修改。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_catalog',
      description: '查询可用元件类型与参数范围。可传入 type 只查一种。',
      parameters: {
        type: 'object',
        properties: { type: { type: 'string', description: '可选，例如 lens-ideal、mirror-plane、detector。' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_object',
      description: '向场景添加一个光学元件。一次只添加一个。',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', description: '元件类型 id，例如 source-beam、mirror-plane、lens-ideal、detector。' },
          name: { type: 'string', description: '可选显示名称。' },
          x: { type: 'number', description: '世界 X，cm。' },
          y: { type: 'number', description: '世界 Y，cm；常规光学件约 4.35。' },
          z: { type: 'number', description: '世界 Z，cm。' },
          rx: { type: 'number', description: '绕 X 旋转，度。' },
          ry: { type: 'number', description: '绕 Y 旋转，度。' },
          rz: { type: 'number', description: '绕 Z 旋转，度。' },
          lookAt: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '可选：让局部 +Z 指向这个世界坐标 [x,y,z]，优先于 rx/ry/rz。' },
          params: { type: 'object', description: '该元件的参数，例如 { "focalLength": 12, "diameter": 8 }。' },
        },
        required: ['type'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_object',
      description: '修改一个已有元件的名称、位置、朝向或参数。一次只改一个元件。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '元件 id。' },
          name: { type: 'string' },
          x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
          rx: { type: 'number' }, ry: { type: 'number' }, rz: { type: 'number' },
          lookAt: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '可选：让局部 +Z 指向这个世界坐标。' },
          params: { type: 'object', description: '要合并更新的参数。' },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_object',
      description: '从场景删除一个元件。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_scene',
      description: '清空当前场景中的全部元件。只有用户明确要求清空时才调用。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'trace_scene',
      description: '在后台追迹当前场景，返回检测屏命中数、功率和光斑摘要。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
];

function loadConfig() {
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(AI_KEY) || '{}'); } catch (_) {}
  const merged = { ...DEFAULT_CONFIG, ...stored };
  merged.autoFocus = stored.autoFocus ?? merged.autoFocus ?? false;
  merged.collapsed = stored.collapsed ?? merged.collapsed ?? false;
  return merged;
}

function saveConfig(cfg) {
  try { localStorage.setItem(AI_KEY, JSON.stringify(cfg)); } catch (_) {}
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function endpointFor(url) {
  const clean = String(url || '').trim();
  if (!clean) throw new Error('请先填写 API 地址');
  if (/\/chat\/completions\/?$/.test(clean)) return clean.replace(/\/$/, '');
  return `${clean.replace(/\/$/, '')}/chat/completions`;
}

function formatValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '—';
  return String(value);
}

function summarizeTool(name, result) {
  if (!result || typeof result !== 'object') return '';
  if (name === 'trace_scene') {
    const det = (result.detectors || []).map(d => `${d.name}: hits=${d.hits}`).join(' · ');
    return det || '当前没有检测屏数据';
  }
  if (name === 'get_scene') return `${result.objects?.length ?? 0} 个元件`;
  if (name === 'get_catalog') return `${result.tools?.length ?? 0} 种元件`;
  if (name === 'add_object' || name === 'update_object') {
    return `${result.name || result.id || ''} @ (${formatValue(result.x)}, ${formatValue(result.y)}, ${formatValue(result.z)})`;
  }
  if (name === 'remove_object') return result.name || result.id || '已删除';
  if (name === 'clear_scene') return '场景已清空';
  return '';
}

export function initAIPanel(api) {
  const $ = (sel, root = document) => root.querySelector(sel);
  const dock = $('#ai-dock');
  if (!dock) return;

  let config = loadConfig();
  let history = [{ role: 'system', content: SYSTEM_PROMPT }];
  let running = false;
  let stopRequested = false;
  let controller = null;

  document.body.classList.toggle('ai-collapsed', !!config.collapsed);

  const messages = $('#ai-messages');
  const input = $('#ai-input');
  const form = $('#ai-form');
  const sendBtn = $('#ai-send');
  const stopBtn = $('#ai-stop');
  const status = $('#ai-status');
  const settings = $('#ai-settings');
  const endpointInput = $('#ai-endpoint');
  const modelInput = $('#ai-model');
  const keyInput = $('#ai-key');
  const autoFocusInput = $('#ai-autofocus');
  const modelOptions = $('#ai-model-options');
  const detectBtn = $('#ai-detect-models');
  const modelStatus = $('#ai-model-status');

  function setStatus(text, mode = '') {
    if (!status) return;
    status.textContent = text;
    dock.dataset.state = mode;
  }

  function setRunning(value) {
    running = value;
    sendBtn.disabled = value;
    stopBtn.hidden = !value;
    input.disabled = value;
    dock.classList.toggle('is-running', value);
  }

  function scrollMessages() {
    messages.scrollTop = messages.scrollHeight;
  }

  function addBubble(role, text) {
    const row = el('div', `ai-msg ai-msg-${role}`);
    if (role === 'assistant') {
      const avatar = el('span', 'ai-avatar', 'AI');
      row.appendChild(avatar);
    }
    const body = el('div', 'ai-bubble');
    body.textContent = text;
    row.appendChild(body);
    messages.appendChild(row);
    scrollMessages();
    return row;
  }

  function addNote(text, kind = 'info') {
    const row = el('div', `ai-note ${kind}`);
    row.textContent = text;
    messages.appendChild(row);
    scrollMessages();
  }

  function addStep(name, args, result, error = '') {
    const step = el('div', `ai-step${error ? ' is-error' : ' is-done'}`);
    const dot = el('span', 'ai-step-dot');
    const body = el('div', 'ai-step-body');
    const head = el('div', 'ai-step-head');
    head.appendChild(el('b', '', TOOL_LABELS[name] || name));
    head.appendChild(el('span', 'ai-step-state', error ? '失败' : '已完成'));
    body.appendChild(head);
    const summary = error || summarizeTool(name, result);
    if (summary) body.appendChild(el('div', 'ai-step-result', summary));
    const details = el('details', 'ai-step-details');
    const summaryNode = el('summary', '', '查看操作');
    details.appendChild(summaryNode);
    const pre = el('pre', '', JSON.stringify({ arguments: args, result: error || result }, null, 2));
    details.appendChild(pre);
    body.appendChild(details);
    step.appendChild(dot);
    step.appendChild(body);
    messages.appendChild(step);
    scrollMessages();
  }

  function addError(text) {
    const row = el('div', 'ai-error');
    row.textContent = text;
    messages.appendChild(row);
    scrollMessages();
  }

  function addReasoningBox() {
    const details = el('details', 'ai-reasoning');
    // Keep reasoning folded by default; the summary updates live so the user
    // can open it only when they want to inspect the model's process.
    details.open = false;
    const summary = el('summary', '', '思考中…');
    const pre = el('pre', 'ai-reasoning-text');
    details.appendChild(summary);
    details.appendChild(pre);
    messages.appendChild(details);
    scrollMessages();
    return { details, summary, pre, text: '' };
  }

  function appendReasoning(box, text) {
    if (!box || !text) return;
    box.text += text;
    box.pre.textContent = box.text;
    box.summary.textContent = `思考过程 · ${box.text.length} 字`;
    scrollMessages();
  }

  function addDiagnostic(message) {
    const details = el('details', 'ai-diagnostic');
    const summary = el('summary', '', '为什么没有执行？查看模型原始返回');
    const pre = el('pre');
    pre.textContent = JSON.stringify({
      model: config.model,
      finish_reason: message?.finish_reason || null,
      tool_calls: message?.tool_calls?.length || 0,
      content: message?.content || '',
      reasoning_content: message?.reasoning_content || '',
    }, null, 2);
    details.appendChild(summary);
    details.appendChild(pre);
    messages.appendChild(details);
    scrollMessages();
  }

  function openSettings(force = false) {
    if (force || !config.apiKey) {
      settings.hidden = false;
      endpointInput.value = config.endpoint;
      modelInput.value = config.model;
      keyInput.value = config.apiKey;
      autoFocusInput.checked = !!config.autoFocus;
      keyInput.focus();
    } else {
      settings.hidden = !settings.hidden;
    }
  }

  function modelsUrl(chatUrl) {
    const url = new URL(endpointFor(chatUrl));
    url.pathname = `${url.pathname.replace(/\/chat\/completions\/?$/, '').replace(/\/$/, '')}/models`;
    url.search = '';
    url.hash = '';
    return url.toString();
  }

  async function detectModels(options = {}) {
    const auto = !!options.auto;
    const key = keyInput.value.trim() || config.apiKey;
    if (!key) {
      modelStatus.textContent = '请先填写 API Key';
      modelStatus.dataset.kind = 'error';
      keyInput.focus();
      return;
    }
    detectBtn.disabled = true;
    detectBtn.textContent = '检测中…';
    modelStatus.textContent = '正在请求模型列表…';
    modelStatus.dataset.kind = '';
    try {
      const response = await fetch(modelsUrl(endpointInput.value.trim() || config.endpoint), {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
      });
      const raw = await response.text();
      if (!response.ok) {
        let detail = raw;
        try {
          const parsed = JSON.parse(raw);
          detail = parsed.error?.message || parsed.message || raw;
        } catch (_) {}
        throw new Error(`HTTP ${response.status}: ${String(detail).slice(0, 240)}`);
      }
      let data;
      try { data = JSON.parse(raw); } catch (_) { throw new Error('模型列表不是有效 JSON'); }
      const rows = Array.isArray(data) ? data
        : Array.isArray(data.data) ? data.data
        : Array.isArray(data.models) ? data.models : [];
      const ids = [...new Set(rows
        .map(row => typeof row === 'string' ? row : row?.id || row?.name || row?.model)
        .filter(Boolean)
        .map(String))].sort((a, b) => a.localeCompare(b));
      if (!ids.length) throw new Error('接口返回了空模型列表');
      modelOptions.innerHTML = '';
      for (const id of ids) {
        const option = document.createElement('option');
        option.value = id;
        modelOptions.appendChild(option);
      }
      if (!modelInput.value.trim() || (auto && !ids.includes(modelInput.value.trim()))) {
        modelInput.value = ids[0];
        if (auto) {
          config.model = ids[0];
          saveConfig(config);
        }
      }
      modelStatus.textContent = `检测到 ${ids.length} 个模型，可从下拉列表选择`;
      modelStatus.dataset.kind = 'ok';
      if (auto) setStatus(`已连接 · ${modelInput.value.trim()}`, '');
    } catch (error) {
      modelStatus.textContent = `检测失败：${error.message || error}`;
      modelStatus.dataset.kind = 'error';
    } finally {
      detectBtn.disabled = false;
      detectBtn.textContent = '用 Key 检测可用模型';
    }
  }

  async function callModel(messagesPayload, onEvent = () => {}) {
    const url = endpointFor(config.endpoint);
    controller = new AbortController();
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.model || 'deepseek-chat',
        messages: messagesPayload,
        tools: TOOL_SCHEMAS,
        tool_choice: 'auto',
        temperature: 0.2,
        max_tokens: MAX_OUTPUT_TOKENS,
        stream: true,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const raw = await response.text();
      let detail = raw;
      try {
        const parsed = JSON.parse(raw);
        detail = parsed.error?.message || parsed.message || raw;
      } catch (_) {}
      throw new Error(`API ${response.status}: ${String(detail).slice(0, 500)}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream') || !response.body) {
      const data = await response.json();
      const message = data.choices?.[0]?.message;
      if (!message) throw new Error('模型没有返回消息');
      const reasoning = message.reasoning_content || message.reasoning || '';
      if (reasoning) onEvent({ type: 'reasoning', text: reasoning });
      if (message.content) onEvent({ type: 'content', text: message.content });
      return { ...message, finish_reason: data.choices?.[0]?.finish_reason || null };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason = null;
    let done = false;
    const toolCalls = [];
    const mergeToolCall = (part) => {
      if (!part) return;
      const index = Number.isInteger(part.index) ? part.index : toolCalls.length;
      const current = toolCalls[index] || {
        id: '', type: 'function', function: { name: '', arguments: '' },
      };
      if (part.id) current.id = part.id;
      if (part.type) current.type = part.type;
      if (part.function?.name) current.function.name += part.function.name;
      if (part.function?.arguments) current.function.arguments += part.function.arguments;
      toolCalls[index] = current;
    };

    const consumeLine = (line) => {
      const trimmed = line.replace(/\r$/, '');
      if (!trimmed.startsWith('data:')) return;
      const raw = trimmed.slice(5).trim();
      if (!raw) return;
      if (raw === '[DONE]') { done = true; return; }
      let packet;
      try { packet = JSON.parse(raw); } catch (_) { return; }
      if (packet.error) throw new Error(packet.error.message || '模型流式响应出错');
      const choice = packet.choices?.[0];
      if (!choice) return;
      const delta = choice.delta || {};
      const think = delta.reasoning_content || delta.reasoning || '';
      if (think) {
        reasoning += think;
        onEvent({ type: 'reasoning', text: think });
      }
      if (delta.content) {
        content += delta.content;
        onEvent({ type: 'content', text: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const part of delta.tool_calls) mergeToolCall(part);
      }
      if (delta.function_call) {
        mergeToolCall({ index: 0, function: delta.function_call });
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    };

    while (!done) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try { consumeLine(line); } catch (error) { try { reader.cancel(); } catch (_) {} throw error; }
        if (done) break;
      }
    }
    if (buffer) consumeLine(buffer);
    if (!content && !reasoning && !toolCalls.length) throw new Error('模型返回了空响应');
    return {
      role: 'assistant',
      content,
      reasoning_content: reasoning,
      tool_calls: toolCalls.filter(Boolean).length ? toolCalls.filter(Boolean) : undefined,
      finish_reason: finishReason,
    };
  }

  function toolArgs(call) {
    try {
      const raw = call.function?.arguments;
      if (!raw) return {};
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (error) {
      throw new Error(`工具参数不是有效 JSON：${error.message}`);
    }
  }

  async function executeTool(name, args) {
    if (name === 'get_scene') {
      const objects = api.getObjects().map(obj => ({
        id: obj.id, type: obj.type, name: obj.name,
        x: obj.x, y: obj.y, z: obj.z, rx: obj.rx, ry: obj.ry, rz: obj.rz,
        visible: obj.visible !== false, params: obj.params,
      }));
      const trace = api.traceSummary();
      return { scene: api.getSceneName(), objects, detectors: trace.detectors };
    }
    if (name === 'get_catalog') return api.getCatalog(args.type);
    if (name === 'add_object') return api.addObject(args, !!config.autoFocus);
    if (name === 'update_object') return api.updateObject(args.id, args);
    if (name === 'remove_object') return api.removeObject(args.id);
    if (name === 'clear_scene') return api.clearScene();
    if (name === 'trace_scene') return api.traceSummary();
    throw new Error(`未知工具：${name}`);
  }

  function sceneContext() {
    const objects = api.getObjects();
    const lines = objects.slice(0, 48).map(obj => {
      let params = '';
      try { params = JSON.stringify(obj.params || {}); } catch (_) { params = '{}'; }
      return `${obj.id} | ${obj.type} | ${obj.name || ''} | pos(${obj.x},${obj.y},${obj.z}) | rot(${obj.rx},${obj.ry},${obj.rz}) | ${params}`;
    });
    return `当前场景「${api.getSceneName()}」，共 ${objects.length} 个元件：\n${lines.join('\n') || '(空场景)'}`;
  }

  function messagesWithContext() {
    const context = sceneContext();
    return history.map((message, index) => index === 0 && message.role === 'system'
      ? { ...message, content: `${message.content}\n\n${context}` }
      : message);
  }

  function normalizeAction(value) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = normalizeAction(item);
        if (found) return found;
      }
      return null;
    }
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value.tool_calls) && value.tool_calls.length) {
      const call = value.tool_calls[0];
      const name = call.function?.name || call.name;
      let args = call.function?.arguments || call.arguments || {};
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch (_) { return null; }
      }
      return name ? { name, args } : null;
    }
    const name = value.tool || value.action || value.name || value.function;
    if (typeof name !== 'string') return null;
    let args = value.args || value.arguments || value.parameters || value.input;
    if (!args || typeof args !== 'object') {
      args = {};
      for (const [key, val] of Object.entries(value)) {
        if (!['tool', 'action', 'name', 'function', 'args', 'arguments', 'parameters', 'input'].includes(key)) args[key] = val;
      }
    }
    return { name, args };
  }

  function parseActionText(text) {
    const source = String(text || '');
    const candidates = [];
    const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) candidates.push(fenced[1]);
    const first = source.indexOf('{');
    const last = source.lastIndexOf('}');
    if (first >= 0 && last > first) candidates.push(source.slice(first, last + 1));
    candidates.push(source);
    for (const candidate of candidates) {
      try {
        const action = normalizeAction(JSON.parse(candidate));
        if (action && TOOL_SCHEMAS.some(tool => tool.function.name === action.name)) return action;
      } catch (_) {}
    }
    return null;
  }

  function messageCalls(message) {
    const calls = Array.isArray(message.tool_calls) ? [...message.tool_calls] : [];
    if (message.function_call?.name) {
      calls.push({ id: `legacy_${Date.now()}`, type: 'function', fallback: true, function: message.function_call });
    }
    return calls;
  }

  function rememberAssistant(message) {
    const entry = { role: 'assistant', content: message.content || '' };
    if (message.tool_calls) entry.tool_calls = message.tool_calls;
    if (message.function_call) entry.function_call = message.function_call;
    history.push(entry);
  }

  async function runAgent(userText) {
    if (running) return;
    if (!config.apiKey) {
      openSettings(true);
      addNote('请先填写 API Key，然后再次发送。Key 只保存在当前浏览器。', 'warn');
      return;
    }
    setRunning(true);
    stopRequested = false;
    addBubble('user', userText);
    history.push({ role: 'user', content: userText });
    setStatus('正在思考…', 'thinking');
    let finalText = '';
    let changed = false;
    let forcedContinuation = false;
    let lastResponse = null;
    const wantsChange = /(加|添加|增加|插入|放|删|删除|移除|改|调整|移动|旋转|对准|设置|替换|换成|搭建|搭|建|清空|把|将)/.test(userText);
    const modificationTools = new Set(['add_object', 'update_object', 'remove_object', 'clear_scene']);
    try {
      for (let round = 0; round < 8; round++) {
        if (stopRequested) break;
        let reasoningBox = null;
        let assistantRow = null;
        const message = await callModel(messagesWithContext(), event => {
          if (event.type === 'reasoning') {
            if (!reasoningBox) reasoningBox = addReasoningBox();
            appendReasoning(reasoningBox, event.text);
            setStatus('模型思考中…', 'thinking');
          } else if (event.type === 'content') {
            if (!assistantRow) assistantRow = addBubble('assistant', '');
            const bubble = assistantRow.querySelector('.ai-bubble');
            bubble.textContent += event.text;
            finalText = bubble.textContent;
            scrollMessages();
          }
        });
        lastResponse = message;
        rememberAssistant(message);
        let calls = messageCalls(message);
        let parsedAction = null;
        if (!calls.length && message.content) parsedAction = parseActionText(message.content);
        if (message.content && !parsedAction) {
          const text = String(message.content).trim();
          if (text) {
            if (!assistantRow) assistantRow = addBubble('assistant', '');
            const bubble = assistantRow.querySelector('.ai-bubble');
            if (bubble.textContent !== String(message.content)) bubble.textContent = String(message.content);
            finalText = text;
            scrollMessages();
          }
        }
        if (parsedAction && assistantRow) {
          // A pure JSON action is an implementation detail, not a chat reply.
          assistantRow.remove();
          finalText = '';
        }
        if (!calls.length && parsedAction) {
          calls = [{
            id: `json_${Date.now()}`,
            type: 'function',
            fallback: true,
            function: { name: parsedAction.name, arguments: JSON.stringify(parsedAction.args) },
          }];
        }
        if (!calls.length) {
          if (wantsChange && !changed && !forcedContinuation) {
            forcedContinuation = true;
            history.push({
              role: 'user',
              content: '继续。你已经读取或查询过场景，但还没有真正修改光路。现在必须调用一个修改工具（add_object / update_object / remove_object）完成用户请求的下一步；不要只回复计划、确认或解释。',
            });
            setStatus('模型只读取了场景，正在要求它继续修改…', 'thinking');
            continue;
          }
          break;
        }
        for (const call of calls) {
          if (stopRequested) break;
          const name = call.function?.name;
          let args = {};
          let result = null;
          let errorText = '';
          setStatus(`正在执行：${TOOL_LABELS[name] || name}`, 'acting');
          try {
            args = toolArgs(call);
            result = await executeTool(name, args);
            if (modificationTools.has(name)) changed = true;
          } catch (error) {
            errorText = error.message || String(error);
          }
          const payload = JSON.stringify(errorText ? { error: errorText } : result);
          if (call.fallback) {
            // JSON fallback has no assistant tool_calls entry, so feed the
            // result back as a normal user message instead of an orphan tool.
            history.push({ role: 'user', content: `工具 ${name} 执行结果：${payload}\n请继续下一步，仍然只通过工具操作。` });
          } else {
            history.push({ role: 'tool', tool_call_id: call.id, content: payload });
          }
          addStep(name, args, result, errorText);
          await sleep(260);
        }
        if (stopRequested) break;
        setStatus('正在思考下一步…', 'thinking');
      }
      if (stopRequested) addNote('已停止。已经执行的步骤会保留。', 'warn');
      else if (wantsChange && !changed) {
        const lastText = String(lastResponse?.content || '').trim().replace(/\s+/g, ' ');
        const truncated = lastResponse?.finish_reason === 'length';
        const reason = truncated
          ? `模型输出被 max_tokens（${MAX_OUTPUT_TOKENS}）截断：思考过程用完了整个预算，还没轮到修改工具。请重试一次；若仍被截断，改用 deepseek-chat 或缩短描述。`
          : lastText
            ? `模型只回复了文字，没有调用修改工具。它的最后一句是：“${lastText.slice(0, 180)}${lastText.length > 180 ? '…' : ''}”`
            : '模型返回了空内容，也没有调用修改工具。';
        addNote(reason, 'warn');
        addDiagnostic(lastResponse);
      } else if (!finalText) addNote('本轮已完成。你可以继续描述下一步目标。', 'info');
      setStatus('就绪', '');
    } catch (error) {
      if (error.name === 'AbortError') {
        addNote('已停止。已经执行的步骤会保留。', 'warn');
      } else {
        const message = String(error.message || error);
        addError(message.includes('Failed to fetch') || message.includes('NetworkError')
          ? '无法连接模型 API。若接口不允许浏览器跨域，请填写一个允许 CORS 的 OpenAI 兼容代理地址。'
          : message);
      }
      setStatus('出错', 'error');
    } finally {
      controller = null;
      setRunning(false);
      if (stopRequested) setStatus('已停止', '');
      else if (status?.dataset.state !== 'error') setStatus('就绪', '');
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || running) return;
    input.value = '';
    runAgent(text);
  });

  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  stopBtn.addEventListener('click', () => {
    stopRequested = true;
    controller?.abort();
    setStatus('正在停止…', 'thinking');
  });

  $('#ai-collapse').addEventListener('click', () => {
    config.collapsed = !document.body.classList.contains('ai-collapsed');
    document.body.classList.toggle('ai-collapsed', config.collapsed);
    saveConfig(config);
  });

  $('#ai-settings-toggle').addEventListener('click', () => openSettings(false));
  $('#ai-settings-close').addEventListener('click', () => { settings.hidden = true; });
  $('#ai-clear').addEventListener('click', () => {
    if (running) return;
    history = [{ role: 'system', content: SYSTEM_PROMPT }];
    messages.innerHTML = '';
    addNote('对话已清空。描述你想搭建或调整的光路。', 'info');
    setStatus(config.apiKey ? '就绪' : '需要配置模型', '');
  });

  detectBtn.addEventListener('click', detectModels);

  $('#ai-settings-save').addEventListener('click', () => {
    config.endpoint = endpointInput.value.trim() || DEFAULT_CONFIG.endpoint;
    config.model = modelInput.value.trim() || DEFAULT_CONFIG.model;
    config.apiKey = keyInput.value.trim();
    config.autoFocus = !!autoFocusInput.checked;
    saveConfig(config);
    settings.hidden = true;
    setStatus(config.apiKey ? '就绪' : '需要配置模型', '');
    addNote(config.apiKey ? '模型配置已保存。' : '还没有填写 API Key。', config.apiKey ? 'info' : 'warn');
  });

  document.querySelectorAll('[data-ai-prompt]').forEach(button => {
    button.addEventListener('click', () => {
      input.value = button.dataset.aiPrompt || '';
      input.focus();
    });
  });

  // Keep the opening state honest: no key means the user configures it first.
  if (!config.apiKey) {
    setStatus('需要配置模型', '');
    addNote('还没有填写 API Key。请打开设置手动填写；Key 只保存在当前浏览器 localStorage。公开部署请使用服务端代理。', 'warn');
  } else {
    setStatus('就绪', '');
    addNote('已加载浏览器本地模型配置。描述目标，我会逐步修改光路。', 'info');
  }

  // Expose a small hook for automated UI checks and for future app integrations.
  window.__LUMEN3D_AI__ = {
    executeTool,
    getHistory: () => history,
    isRunning: () => running,
  };
}

