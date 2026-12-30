(function () {
  'use strict';

  const BOOT = window.__ASKNS_CONFIG__ || { apiUrl: '/api', workbenchUrl: '/workbench', mode: 'workbench', context: {}, lang: 'zh_CN', user: {} };
  const root = document.getElementById('askns-root');
  if (BOOT.mode === 'drawer') document.body.classList.add('mode-drawer');

  function loadSavedWidth(key, fallback, min, max) {
    try {
      const raw = window.localStorage && window.localStorage.getItem(key);
      const n = Number(raw);
      if (raw !== null && raw !== '' && !isNaN(n) && n >= min && n <= max) return Math.round(n);
    } catch (_) {}
    return fallback;
  }

  function saveWidth(key, val) {
    try { if (window.localStorage) window.localStorage.setItem(key, String(Math.round(val))); } catch (_) {}
  }

  function clearSavedWidth(key) {
    try { if (window.localStorage) window.localStorage.removeItem(key); } catch (_) {}
  }

  let lastHostCanvasOpen = null;

  const state = {
    booted: false,
    accessDenied: false,
    accessError: '',
    user: BOOT.user || {},
    rolePolicy: {},
    settings: {},
    envType: BOOT.envType || 'SANDBOX',
    isLocalSimulator: Boolean(BOOT.isLocalSimulator),
    lang: BOOT.lang || 'zh_CN',
    userPref: { custom_instructions: '', language_override: 'AUTO', default_effort: 'AUTO' },
    skills: [],
    sessions: [],
    providers: [],
    presets: [],
    quota: {},
    context: Object.assign({}, BOOT.context || {}),
    activeSessionId: null,
    activeSession: null,
    messages: [],
    sessionSearch: '',
    sending: false,
    sidebarOpen: false,
    sidebarTab: 'history', // 'history' | 'skills' (used in drawer mode)
    skillCatFilter: 'ALL',
    // Canvas state
    canvasOpen: false,
    activeCanvasMsgId: null,
    canvasSort: { key: null, dir: 'asc' },
    canvasWidth: loadSavedWidth('askns_canvas_width_wb', 520, 340, 1200),
    drawerChatWidth: loadSavedWidth('askns_drawer_chat_width', 400, 320, 680),
    // Composer state
    draftText: BOOT.initialPrompt || '',
    selectedSkillCode: '',
    selectedProviderId: '',
    selectedEffort: 'AUTO',
    attachment: null,
    // SDF card active tab map: { [msgId]: tabIdx }
    sdfTabs: {},
    sdfPatchOpen: {},
    sdfPatchXml: {},
    sdfPatchResult: {},
    // Modals
    modal: null, // 'prefs' | 'admin' | null
    adminTab: 'providers', // 'providers' | 'policies' | 'kb' | 'skills' | 'audit'
    adminData: null,
    adminAuditLogs: [],
    adminAuditFilter: '',
    editingProvider: null,
    providerTestResult: null,
    editingPolicy: null,
    editingKb: null,
    editingSkill: null,
    confirmingActionId: null,
    toast: null,
    toastTimer: null
  };

  function isZh() { return state.lang !== 'en_US'; }
  function t(zh, en) { return isZh() ? zh : en; }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHref(url) {
    const u = String(url || '').trim();
    if (u.startsWith('/') || u.startsWith('#') || /^https:\/\//i.test(u) || /^http:\/\/localhost[:/]/i.test(u)) return u;
    return '#';
  }

  function showToast(msg, isError) {
    state.toast = { msg: String(msg), isError: Boolean(isError) };
    clearTimeout(state.toastTimer);
    renderToast();
    state.toastTimer = setTimeout(() => { state.toast = null; renderToast(); }, 3200);
  }

  function renderToast() {
    let el = document.getElementById('ns-toast-el');
    if (!state.toast) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'ns-toast-el'; document.body.appendChild(el); }
    el.className = 'ns-toast' + (state.toast.isError ? ' error' : '');
    el.textContent = state.toast.msg;
  }

  async function apiCall(action, payload, contextOverride) {
    const resp = await fetch(BOOT.apiUrl || '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        payload: payload || {},
        context: contextOverride || state.context || {}
      })
    });
    const data = await resp.json();
    return data;
  }

  // --- Safe Markdown Renderer (strictly escapes HTML first, no raw HTML injection) ---
  function renderInlineMd(raw) {
    let s = esc(raw);
    // Inline code
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    // Bold
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    // Links [label](url)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, lbl, url) => {
      const safe = safeHref(url);
      return `<a href="${esc(safe)}" target="_blank" rel="noopener">${lbl}</a>`;
    });
    return s;
  }

  function renderMarkdown(text) {
    const src = String(text || '').replace(/\r\n/g, '\n');
    const codeBlocks = [];
    let stripped = src.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push({ lang: lang || 'text', code });
      return `\u0000CODE_${idx}\u0000`;
    });

    const lines = stripped.split('\n');
    let out = '';
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const codeMatch = line.match(/^\u0000CODE_(\d+)\u0000$/);
      if (codeMatch) {
        const cb = codeBlocks[Number(codeMatch[1])];
        out += `<div class="ns-code-wrap"><div class="ns-code-head"><span>${esc(cb.lang)}</span><button type="button" class="ns-code-copy" data-action="copy-code" data-code="${esc(cb.code)}">${t('复制', 'Copy')}</button></div><pre>${esc(cb.code)}</pre></div>`;
        i++;
        continue;
      }
      if (!line.trim()) { i++; continue; }

      // Markdown table
      if (line.includes('|') && i + 1 < lines.length && /^\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1].trim())) {
        const parseRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const headers = parseRow(line);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          bodyRows.push(parseRow(lines[i]));
          i++;
        }
        out += '<div class="ns-table-wrap"><table class="ns-table"><thead><tr>' +
          headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('') +
          '</tr></thead><tbody>' +
          bodyRows.map((r) => '<tr>' + headers.map((_, ci) => `<td>${renderInlineMd(r[ci] || '')}</td>`).join('') + '</tr>').join('') +
          '</tbody></table></div>';
        continue;
      }

      // Headings
      const hm = line.match(/^(#{1,3})\s+(.*)$/);
      if (hm) {
        const lvl = hm[1].length;
        out += `<h${lvl}>${renderInlineMd(hm[2])}</h${lvl}>`;
        i++;
        continue;
      }

      // Bullet / numbered lists
      if (/^\s*[-*]\s+/.test(line)) {
        out += '<ul>';
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          out += `<li>${renderInlineMd(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`;
          i++;
        }
        out += '</ul>';
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        out += '<ol>';
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          out += `<li>${renderInlineMd(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`;
          i++;
        }
        out += '</ol>';
        continue;
      }

      out += `<p>${renderInlineMd(line)}</p>`;
      i++;
    }
    return `<div class="ns-md">${out}</div>`;
  }

  function getProviderShortLabel(p) {
    if (!p) return 'N/llm';
    if (p.provider_type === 'NS_LLM') {
      const id = String(p.model_id || '').toLowerCase();
      if (id.includes('vision')) return 'Command A Vision';
      if (id.includes('gpt-oss')) return 'GPT-OSS 120B';
      if (id.includes('gemini') && id.includes('lite')) return 'Gemini 3.1 Lite';
      if (id.includes('gemini')) return 'Gemini 3.8 Flash';
      if (id.includes('cohere.command')) return 'Command A';
      return p.model_id || p.name || 'N/llm';
    }
    return p.name || p.model_id || p.provider_type;
  }

  // --- Bootstrap ---
  async function loadBootstrap(preserveSession) {
    try {
      const res = await apiCall('bootstrap');
      if (!res.ok) {
        state.accessDenied = true;
        state.accessError = (res.error && res.error.message) || 'Access denied';
        state.booted = true;
        render();
        return;
      }
      const d = res.data;
      state.user = d.user || {};
      state.rolePolicy = d.rolePolicy || {};
      state.settings = d.settings || {};
      state.envType = d.envType || 'SANDBOX';
      state.isLocalSimulator = Boolean(d.isLocalSimulator);
      state.lang = d.lang || state.lang;
      state.userPref = d.userPref || state.userPref;
      state.selectedEffort = state.userPref.default_effort || 'AUTO';
      state.skills = d.skills || [];
      state.sessions = d.sessions || [];
      state.providers = d.providers || [];
      state.presets = d.presets || [];
      state.quota = d.quota || {};
      state.accessDenied = !state.rolePolicy.can_access;
      if (!state.selectedProviderId) {
        let savedProvId = '';
        try { savedProvId = (window.localStorage && window.localStorage.getItem('askns_selected_provider_id')) || ''; } catch (_) {}
        if (savedProvId && state.providers.some((p) => String(p.id) === String(savedProvId))) {
          state.selectedProviderId = savedProvId;
        } else {
          state.selectedProviderId = state.settings.default_provider || (state.providers[0] && state.providers[0].id) || '';
        }
      } else if (!state.providers.some((p) => String(p.id) === String(state.selectedProviderId))) {
        state.selectedProviderId = state.settings.default_provider || (state.providers[0] && state.providers[0].id) || '';
      }
      if (!preserveSession) {
        state.activeSessionId = null;
        state.activeSession = null;
        state.messages = [];
        state.canvasOpen = false;
        state.activeCanvasMsgId = null;
      }
      state.booted = true;
      render();
      if (BOOT.initialPrompt && !state.sending && state.messages.length === 0 && !state.accessDenied) {
        const initial = BOOT.initialPrompt;
        BOOT.initialPrompt = '';
        state.draftText = initial;
        sendMessage();
      }
    } catch (e) {
      state.accessDenied = true;
      state.accessError = e.message || 'Network error';
      state.booted = true;
      render();
    }
  }

  function getCanvasMessages() {
    return state.messages.filter((m) => m.canvas);
  }

  function getActiveCanvas() {
    const list = getCanvasMessages();
    if (!list.length) return null;
    if (state.activeCanvasMsgId) {
      const match = list.find((m) => String(m.id) === String(state.activeCanvasMsgId));
      if (match) return { msg: match, canvas: match.canvas };
    }
    const last = list[list.length - 1];
    return { msg: last, canvas: last.canvas };
  }

  // --- Actions ---
  async function sendMessage(overrideText, skillCodeOverride) {
    if (state.sending) return;
    const text = (overrideText !== undefined ? String(overrideText) : state.draftText).trim();
    if (!text && !state.attachment) return;

    state.sending = true;
    if (overrideText === undefined) state.draftText = '';
    const skillCode = skillCodeOverride || state.selectedSkillCode || '';
    const att = state.attachment;
    state.attachment = null;
    state.selectedSkillCode = '';

    const tempUserMsg = { id: 'tmp_' + Date.now(), role: 'USER', content: text || `[附件] ${att ? att.name : ''}` };
    state.messages.push(tempUserMsg);
    render();
    scrollChatBottom();

    try {
      const res = await apiCall('chat_send', {
        sessionId: state.activeSessionId || undefined,
        message: text,
        skillCode: skillCode || undefined,
        providerId: state.selectedProviderId || undefined,
        effort: state.selectedEffort || 'AUTO',
        attachment: att || undefined
      });
      state.sending = false;
      if (!res.ok) {
        state.messages = state.messages.filter((m) => m.id !== tempUserMsg.id);
        if (overrideText === undefined) state.draftText = text;
        showToast((res.error && res.error.message) || t('发送失败', 'Failed to send'), true);
        render();
        return;
      }
      const d = res.data;
      state.activeSession = d.session;
      state.activeSessionId = d.session.id;
      // Replace temp user message with persisted one & append assistant message
      state.messages = state.messages.filter((m) => m.id !== tempUserMsg.id);
      if (d.userMessage) state.messages.push(d.userMessage);
      if (d.assistantMessage) {
        const asst = Object.assign({}, d.assistantMessage);
        if (d.canvas && !asst.canvas) asst.canvas = d.canvas;
        if (d.pendingAction && !asst.pendingAction) asst.pendingAction = d.pendingAction;
        if (d.sdfPack && !asst.sdfPack) asst.sdfPack = d.sdfPack;
        if (d.explanation && !asst.explanation) asst.explanation = d.explanation;
        if (d.suggestedOptions && !asst.suggestedOptions) asst.suggestedOptions = d.suggestedOptions;
        state.messages.push(asst);
        if (asst.canvas) {
          state.activeCanvasMsgId = asst.id;
          if (BOOT.mode !== 'drawer') state.canvasOpen = true;
          state.canvasSort = { key: null, dir: 'asc' };
        }
      }
      if (d.telemetry && d.telemetry.aiUnitsRemaining !== undefined) {
        state.quota.aiUnitsRemaining = d.telemetry.aiUnitsRemaining;
        state.quota.governanceRemaining = d.telemetry.govRemaining;
      }
      // Refresh session list quietly
      const sl = await apiCall('session_list', { search: state.sessionSearch });
      if (sl.ok) state.sessions = sl.data.sessions || [];
      render();
      scrollChatBottom();
    } catch (e) {
      state.sending = false;
      state.messages = state.messages.filter((m) => m.id !== tempUserMsg.id);
      if (overrideText === undefined) state.draftText = text;
      showToast(e.message || 'Network error', true);
      render();
    }
  }

  async function openSession(id) {
    const res = await apiCall('session_get', { sessionId: id });
    if (!res.ok) return showToast((res.error && res.error.message) || t('加载失败', 'Failed to load'), true);
    state.activeSession = res.data.session;
    state.activeSessionId = res.data.session.id;
    state.messages = res.data.messages || [];
    const cm = getCanvasMessages();
    if (cm.length) {
      state.activeCanvasMsgId = cm[cm.length - 1].id;
      if (BOOT.mode !== 'drawer') state.canvasOpen = true;
    } else {
      state.canvasOpen = false;
      state.activeCanvasMsgId = null;
    }
    state.sidebarOpen = false;
    render();
    scrollChatBottom();
  }

  async function confirmPending(actionId) {
    if (state.confirmingActionId && String(state.confirmingActionId) === String(actionId)) return;
    state.confirmingActionId = String(actionId);
    render();
    try {
      const res = await apiCall('action_confirm', { actionId });
      state.confirmingActionId = null;
      if (!res.ok) {
        const err = res.error || {};
        for (const m of state.messages) {
          if (m.pendingAction && String(m.pendingAction.id) === String(actionId)) {
            if (err.actionStatus) m.pendingAction.status = err.actionStatus;
            m.pendingAction.result = err.actionResult || { error: err.message || t('执行失败', 'Execution failed'), code: err.code };
          }
        }
        showToast(err.message || t('执行失败', 'Execution failed'), true);
        render();
        return;
      }
      for (const m of state.messages) {
        if (m.pendingAction && String(m.pendingAction.id) === String(actionId)) {
          m.pendingAction.status = res.data.status || 'EXECUTED';
          m.pendingAction.result = res.data.result || null;
        }
      }
      showToast(t('已确认并执行成功', 'Action executed successfully'));
      render();
    } catch (e) {
      state.confirmingActionId = null;
      for (const m of state.messages) {
        if (m.pendingAction && String(m.pendingAction.id) === String(actionId)) {
          m.pendingAction.result = { error: e.message || 'Network error' };
        }
      }
      showToast(e.message || t('执行失败', 'Execution failed'), true);
      render();
    }
  }

  async function rejectPending(actionId) {
    const res = await apiCall('action_reject', { actionId, reason: 'User cancelled' });
    if (!res.ok) return showToast((res.error && res.error.message) || t('取消失败', 'Reject failed'), true);
    for (const m of state.messages) {
      if (m.pendingAction && String(m.pendingAction.id) === String(actionId)) {
        m.pendingAction.status = 'REJECTED';
      }
    }
    showToast(t('已取消该操作草稿', 'Action draft rejected'));
    render();
  }

  async function exportActiveCanvasCsv() {
    const active = getActiveCanvas();
    if (!active || !active.canvas || !active.canvas.table) return;
    const tbl = active.canvas.table;
    const fileName = (active.canvas.title || 'ask-netsuite-export').replace(/[^\w\u4e00-\u9fa5\-]/g, '_') + '.csv';
    const res = await apiCall('export_csv', { columns: tbl.columns, rows: tbl.rows, fileName });
    if (!res.ok) return showToast(t('导出失败', 'Export failed'), true);
    const blob = new Blob([res.data.csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.data.fileName || fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 400);
    showToast(t('CSV 已导出（含 UTF-8 BOM）', 'CSV exported'));
  }

  async function openAdminModal(tab) {
    state.modal = 'admin';
    state.adminTab = tab || state.adminTab || 'providers';
    render();
    await refreshAdminData();
    if (state.adminTab === 'audit') await refreshAuditLogs();
  }

  async function refreshAdminData() {
    const res = await apiCall('admin_config_get');
    if (!res.ok) return showToast((res.error && res.error.message) || t('无管理员权限', 'Admin required'), true);
    state.adminData = res.data;
    state.presets = res.data.presets || state.presets;
    state.settings = Object.assign({}, state.settings, res.data.settings || {});
    render();
  }

  async function refreshAuditLogs() {
    const res = await apiCall('admin_audit_list', { limit: 80, actionType: state.adminAuditFilter || undefined });
    if (res.ok) state.adminAuditLogs = res.data.logs || [];
    render();
  }

  function resetNewProvider(presetId) {
    const preset = state.presets.find((p) => p.preset_id === presetId);
    state.providerTestResult = null;
    state.editingProvider = preset ? {
      id: '',
      name: preset.name,
      provider_type: preset.provider_type,
      base_url: preset.base_url,
      model_id: preset.model_id,
      vision_model_id: preset.vision_model_id || '',
      secret_script_id: '',
      api_key: '',
      custom_headers: '{}',
      temperature: 0.2,
      max_tokens: 2000,
      timeout_ms: 30000,
      supports_tools: Boolean(preset.supports_tools),
      supports_vision: Boolean(preset.supports_vision),
      supports_json_schema: Boolean(preset.supports_json_schema),
      supports_rag: false,
      is_active: true,
      notes: preset.notes || ''
    } : {
      id: '', name: '', provider_type: 'OPENAI_COMPATIBLE', base_url: 'https://api.deepseek.com/v1',
      model_id: 'deepseek-chat', vision_model_id: '', secret_script_id: '', api_key: '',
      custom_headers: '{}', temperature: 0.2, max_tokens: 2000, timeout_ms: 30000,
      supports_tools: true, supports_vision: false, supports_json_schema: true, supports_rag: false, is_active: true, notes: ''
    };
    render();
  }

  function scrollChatBottom() {
    requestAnimationFrame(() => {
      const el = document.getElementById('ns-messages-scroll');
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  // --- Rendering ---
  function renderSidebar() {
    const isDrawer = BOOT.mode === 'drawer';
    const pinned = state.sessions.filter((s) => s.is_pinned);
    const others = state.sessions.filter((s) => !s.is_pinned);
    const renderSess = (s) => {
      const active = String(s.id) === String(state.activeSessionId) ? ' active' : '';
      return `<div class="ns-session-item${active}" data-action="open-session" data-id="${esc(s.id)}">
        <span class="ns-session-title">${s.is_pinned ? '📌 ' : ''}${esc(s.title || t('新对话', 'New Chat'))}</span>
        <span class="ns-session-ops">
          <button type="button" class="ns-icon-btn" title="${t('置顶/取消', 'Pin')}" data-action="pin-session" data-id="${esc(s.id)}" data-pin="${s.is_pinned ? '0' : '1'}">★</button>
          <button type="button" class="ns-icon-btn" title="${t('删除', 'Delete')}" data-action="del-session" data-id="${esc(s.id)}">×</button>
        </span>
      </div>`;
    };

    const categories = ['ALL'];
    for (const sk of state.skills) {
      const cat = String(sk.category || 'CUSTOM').toUpperCase();
      if (!categories.includes(cat)) categories.push(cat);
    }
    const activeCat = categories.includes(state.skillCatFilter) ? state.skillCatFilter : 'ALL';
    const filteredSkills = isDrawer && activeCat !== 'ALL'
      ? state.skills.filter((sk) => String(sk.category || 'CUSTOM').toUpperCase() === activeCat)
      : state.skills;

    const skillsHtml = filteredSkills.map((sk) => `
      <div class="ns-skill-item" data-action="use-skill" data-code="${esc(sk.skill_code)}" data-hint="${esc(sk.prompt_hint || sk.name)}">
        <div class="ns-skill-item-top">
          <span>${esc(sk.name)}</span>
          <span class="ns-skill-cat">${esc(sk.category)}</span>
        </div>
        <div class="ns-skill-desc">${esc(sk.description)}</div>
      </div>`).join('');

    const activeProv = state.providers.find((p) => p.id === state.selectedProviderId) || state.providers[0];
    const aiRem = state.quota.aiUnitsRemaining !== undefined && state.quota.aiUnitsRemaining !== null ? state.quota.aiUnitsRemaining : '—';

    const showHistory = !isDrawer || state.sidebarTab !== 'skills';
    const showSkills = !isDrawer || state.sidebarTab === 'skills';

    const drawerTabsHtml = isDrawer
      ? `<div class="ns-sidebar-tabs">
          <button type="button" class="ns-sidebar-tab${showHistory ? ' active' : ''}" data-action="set-sidebar-tab" data-tab="history">💬 ${t('历史对话', 'History')}</button>
          <button type="button" class="ns-sidebar-tab${showSkills ? ' active' : ''}" data-action="set-sidebar-tab" data-tab="skills">✦ ${t('技能库', 'Skills')} (${state.skills.length})</button>
        </div>`
      : '';

    const skillFiltersHtml = isDrawer && showSkills
      ? `<div class="ns-skill-filters">${categories.map((cat) => `<button type="button" class="ns-skill-filter${activeCat === cat ? ' active' : ''}" data-action="set-skill-cat" data-cat="${esc(cat)}">${esc(cat === 'ALL' ? t('全部', 'All') : cat)}</button>`).join('')}</div>`
      : '';

    return `<aside class="ns-sidebar${state.sidebarOpen ? ' open' : ''}">
      <div class="ns-brand">
        <div class="ns-brand-left">
          <span class="ns-logo">A</span>
          <span class="ns-brand-name">Ask NetSuite</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="ns-env-pill">${esc(state.isLocalSimulator ? 'SIM' : state.envType)}</span>
          ${isDrawer ? `<button type="button" class="ns-icon-btn" data-action="close-sidebar" title="${t('关闭侧栏', 'Close')}">✕</button>` : ''}
        </div>
      </div>
      ${drawerTabsHtml}
      ${showHistory ? `<div class="ns-sidebar-actions">
        <button type="button" class="ns-btn-new" data-action="new-chat">+ ${t('新建对话', 'New Chat')}</button>
        <input type="text" class="ns-search" id="ns-sess-search" placeholder="${t('搜索历史对话…', 'Search chats…')}" value="${esc(state.sessionSearch)}" />
      </div>` : skillFiltersHtml}
      <div class="ns-sidebar-scroll">
        ${showHistory ? `${pinned.length ? `<div class="ns-nav-section">${t('置顶会话', 'Pinned')}</div>${pinned.map(renderSess).join('')}` : ''}
        <div class="ns-nav-section">${t('最近对话', 'Conversations')}</div>
        ${others.length ? others.map(renderSess).join('') : `<div style="font-size:11.5px;color:var(--muted);padding:4px 8px;">${t('暂无历史记录', 'No conversations yet')}</div>`}` : ''}
        ${showSkills ? `<div class="ns-nav-section">${t('角色预设 Skills', 'Role Skills')} (${filteredSkills.length})</div>
        ${skillsHtml || `<div style="font-size:11.5px;color:var(--muted);padding:4px 8px;">${t('暂无匹配技能', 'No skills')}</div>`}` : ''}
      </div>
      <div class="ns-sidebar-foot">
        <div class="ns-foot-btns">
          <button type="button" class="ns-btn-ghost" data-action="open-prefs">⚙ ${t('自定义指令', 'Instructions')}</button>
          ${state.user.isAdmin ? `<button type="button" class="ns-btn-ghost" data-action="open-admin">🛠 ${t('管理配置', 'Admin')}</button>` : ''}
        </div>
        <div class="ns-status-chip">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><span class="ns-dot${state.quota.isLow ? ' warn' : ''}"></span>${esc(getProviderShortLabel(activeProv))}</span>
          <span>AI Units: <strong>${esc(aiRem)}</strong></span>
        </div>
      </div>
    </aside>`;
  }

  function renderPendingAction(pa) {
    if (!pa) return '';
    const status = String(pa.status || 'PENDING').toUpperCase();
    const isConfirming = Boolean(state.confirmingActionId && String(state.confirmingActionId) === String(pa.id));
    const cls = status === 'EXECUTED'
      ? ' executed'
      : (status === 'FAILED' ? ' failed' : (status === 'REJECTED' || status === 'EXPIRED' ? ' rejected' : ''));
    const badgeCls = status === 'EXECUTED'
      ? ' ok'
      : (status === 'FAILED' ? ' err' : (status === 'REJECTED' || status === 'EXPIRED' ? ' muted' : ''));
    const prev = pa.preview || {};
    const changes = Array.isArray(prev.changes) ? prev.changes : (Array.isArray(prev.diffs) ? prev.diffs : []);
    const sublists = prev.sublists && typeof prev.sublists === 'object' ? prev.sublists : {};
    const dryRows = Array.isArray(prev.dryRunRows) ? prev.dryRunRows : (Array.isArray(prev.sampleRows) ? prev.sampleRows : []);

    let diffHtml = '';
    if (changes.length) {
      diffHtml = `<div class="ns-table-wrap"><table class="ns-table"><thead><tr><th>${t('字段', 'Field')}</th><th>${t('原值', 'Before')}</th><th>${t('新值', 'After')}</th></tr></thead><tbody>` +
        changes.map((c) => `<tr><td><code>${esc(c.field || c.key)}</code></td><td>${esc(c.before === null || c.before === undefined ? '—' : c.before)}</td><td><strong>${esc(typeof c.after === 'object' ? JSON.stringify(c.after) : c.after)}</strong></td></tr>`).join('') +
        '</tbody></table></div>';
    }

    let sublistHtml = '';
    for (const [slName, slLines] of Object.entries(sublists)) {
      if (!Array.isArray(slLines) || !slLines.length) continue;
      const flatLines = slLines.map((l) => (l && typeof l === 'object' && l.values ? Object.assign({}, l.values, l.op ? { op: l.op } : {}) : l));
      const colSet = [];
      for (const fl of flatLines) {
        if (fl && typeof fl === 'object') {
          for (const k of Object.keys(fl)) {
            if (!colSet.includes(k)) colSet.push(k);
          }
        }
      }
      if (!colSet.length) continue;
      sublistHtml += `<div class="ns-action-sub-title">${t('明细行', 'Lines')} · <code>${esc(slName)}</code> (${flatLines.length})</div>` +
        `<div class="ns-table-wrap"><table class="ns-table"><thead><tr>${colSet.map((k) => `<th>${esc(k)}</th>`).join('')}</tr></thead><tbody>` +
        flatLines.map((r) => `<tr>${colSet.map((k) => `<td>${esc(r && r[k] !== undefined && r[k] !== null ? (typeof r[k] === 'object' ? JSON.stringify(r[k]) : r[k]) : '—')}</td>`).join('')}</tr>`).join('') +
        '</tbody></table></div>';
    }

    let sampleHtml = '';
    if (dryRows.length) {
      const cols = Object.keys(dryRows[0]);
      sampleHtml = `<div class="ns-action-sub-title">${t('预演样本结果', 'Dry-Run Sample Rows')} (${dryRows.length})</div>` +
        `<div class="ns-table-wrap"><table class="ns-table"><thead><tr>${cols.map((k) => `<th>${esc(k)}</th>`).join('')}</tr></thead><tbody>` +
        dryRows.map((r) => `<tr>${cols.map((k) => `<td>${esc(r[k] == null ? '' : r[k])}</td>`).join('')}</tr>`).join('') +
        '</tbody></table></div>';
    }

    let resultHtml = '';
    if (status === 'EXECUTED' && pa.result) {
      const r = pa.result;
      const link = r.url ? `<a href="${esc(safeHref(r.url))}" target="_blank" rel="noopener" class="ns-action-link">${t('查看记录 ↗', 'Open Record ↗')}</a>` : '';
      resultHtml = `<div class="ns-action-ok">✓ ${t('执行结果', 'Result')}: ${esc(r.recordType ? `${r.recordType} #${r.recordId}` : (r.searchId ? `Search ${r.searchId}` : (r.fileName || JSON.stringify(r))))}${link}</div>`;
    } else if (status === 'FAILED') {
      const errText = (pa.result && (pa.result.error || pa.result.message)) || t('执行失败，请检查必填字段或 NetSuite 权限。', 'Execution failed. Please check required fields or permissions.');
      const retryPrompt = pa.action_type === 'CREATE_SAVED_SEARCH'
        ? t(
          `刚才执行「${prev.title || pa.action_type}」失败，报错：${errText}。请检查 Saved Search 的 type、columns（如 tranid/entity/trandate/statusref/total/amountremaining/memo）和 filters（使用标准表达式 [["mainline","is","T"],"AND",["status","anyof",...]]，待开票用 SalesOrd:E/F）并帮我重新生成修正后的草稿。`,
          `Executing "${prev.title || pa.action_type}" failed with error: ${errText}. Please check the Saved Search type, columns (tranid/entity/trandate/statusref/total/amountremaining/memo), and filters ([["mainline","is","T"],"AND",["status","anyof",...]], SalesOrd:E/F for Pending Billing) and propose a corrected draft.`
        )
        : t(
          `刚才执行「${prev.title || pa.action_type}」失败，报错：${errText}。请检查字段（如 header fields 与 item sublists、location、subsidiary、price/rate 等）并帮我重新生成修正后的草稿。`,
          `Executing "${prev.title || pa.action_type}" failed with error: ${errText}. Please inspect the fields (header fields vs item sublists, location, subsidiary, price/rate) and propose a corrected draft.`
        );
      resultHtml = `<div class="ns-action-err"><div>✕ ${t('执行失败', 'Failed')}: ${esc(errText)}</div>` +
        `<div class="ns-action-btns" style="margin-top:8px;"><button type="button" class="ns-btn-ghost" style="flex:0;" data-action="quick-opt" data-text="${esc(retryPrompt)}">↻ ${t('让 AI 根据报错修正草稿', 'Ask AI to fix draft')}</button></div></div>`;
    }

    return `<div class="ns-action-card${cls}">
      <div class="ns-action-hd">
        <span class="ns-action-title">🛡 ${esc(prev.title || pa.action_type)}</span>
        <span class="ns-status-badge${badgeCls}">${esc(status)}</span>
      </div>
      <div class="ns-action-summary">${esc(prev.summary || `${pa.action_type} · ${pa.target_type}`)}</div>
      ${resultHtml}
      ${diffHtml}
      ${sublistHtml}
      ${sampleHtml}
      ${status === 'PENDING' ? `<div class="ns-action-btns">
        <button type="button" class="ns-btn-forest" data-action="confirm-pa" data-id="${esc(pa.id)}"${isConfirming ? ' disabled' : ''}>${isConfirming ? t('执行中…', 'Executing…') : `✓ ${t('确认执行', 'Approve & Execute')}`}</button>
        <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="reject-pa" data-id="${esc(pa.id)}"${isConfirming ? ' disabled' : ''}>${t('取消', 'Reject')}</button>
        <span class="ns-action-hint">${t('两阶段人工确认保护，不绕过 NetSuite 权限', 'Two-stage human approval required')}</span>
      </div>` : ''}
    </div>`;
  }

  function renderSdfPack(msgId, pack) {
    if (!pack) return '';
    const files = Array.isArray(pack.files) ? pack.files : [];
    const activeTab = Math.min(state.sdfTabs[msgId] || 0, Math.max(0, files.length - 1));
    const activeFile = files[activeTab];
    const auto = pack.isAutoDeployable !== false;
    const patchOpen = Boolean(state.sdfPatchOpen[msgId]);
    const patchRes = state.sdfPatchResult[msgId];

    return `<div class="ns-sdf-card">
      <div class="ns-action-hd">
        <span class="ns-action-title">📦 ${esc(pack.title || 'SDF Change-Pack')}</span>
        <span class="ns-status-badge ${auto ? 'ok' : 'err'}">${auto ? t('可直接部署', 'Auto-Deployable') : t('需人工合并/打补丁', 'Manual Merge / Patch')}</span>
      </div>
      ${!auto ? `<div class="ns-sdf-warn">⚠ ${t('NetSuite 自定义表单不支持残缺 XML 直接覆盖，已生成安全合并指引；您也可以粘贴原表单完整 XML 在下方安全打补丁。', 'Partial custom form XMLs cannot safely overwrite existing forms. Paste the exported full form XML below to patch safely.')}</div>` : ''}
      ${pack.guide ? `<div class="ns-sdf-pre">${esc(pack.guide)}</div>` : ''}
      ${files.length ? `<div class="ns-tabs">${files.map((f, idx) => `<button type="button" class="ns-tab${idx === activeTab ? ' active' : ''}" data-action="sdf-tab" data-msg="${esc(msgId)}" data-idx="${idx}">${esc(f.path)}</button>`).join('')}</div>
      <div class="ns-sdf-pre">${esc(activeFile ? activeFile.content : '')}</div>` : ''}
      <div class="ns-action-btns">
        ${files.length ? `<button type="button" class="ns-btn-primary" data-action="download-sdf-zip" data-msg="${esc(msgId)}">⬇ ${t('下载 SDF ZIP', 'Download ZIP')}</button>` : ''}
        ${!auto ? `<button type="button" class="ns-btn-ghost" style="flex:0;" data-action="toggle-sdf-patch" data-msg="${esc(msgId)}">${t('粘贴原 XML 打补丁', 'Patch Original XML')}</button>` : ''}
        ${auto && state.settings.sidecar_configured ? `<button type="button" class="ns-btn-ghost" style="flex:0;" data-action="sidecar-deploy" data-msg="${esc(msgId)}">🚀 ${t('推送 Sandbox Sidecar', 'Push to Sandbox Sidecar')}</button>` : ''}
      </div>
      ${patchOpen ? `<div style="margin-top:10px;border-top:1px solid var(--border);padding-top:10px;">
        <div style="font-size:12px;font-weight:600;margin-bottom:4px;">${t('粘贴导出的原 SDF XML（仅修改目标字段标签/必填，保留其余结构）', 'Paste full exported SDF XML')}</div>
        <textarea id="sdf-patch-in-${esc(msgId)}" style="width:100%;height:96px;font-family:var(--mono);font-size:11.5px;border:1px solid var(--border-strong);border-radius:8px;padding:8px;">${esc(state.sdfPatchXml[msgId] || '')}</textarea>
        <div class="ns-action-btns"><button type="button" class="ns-btn-forest" data-action="run-sdf-patch" data-msg="${esc(msgId)}">${t('执行安全补丁', 'Apply Safe Patch')}</button></div>
        ${patchRes ? `<div style="margin-top:6px;font-size:11.5px;color:var(--forest);">${esc((patchRes.diff || []).join(' | ') || 'OK')}</div><div class="ns-sdf-pre">${esc(patchRes.patchedXml || '')}</div>` : ''}
      </div>` : ''}
    </div>`;
  }

  const ICONS = {
    ring: '<svg width="18" height="14" viewBox="0 0 24 18" fill="none" aria-hidden="true"><rect x="2" y="2" width="20" height="14" rx="7" stroke="#E04E39" stroke-width="2.6"/></svg>',
    history: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    newChat: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/><path d="M12 8v8M8 12h8"/></svg>',
    menu: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="7" r="1"/><line x1="9" y1="7" x2="20" y2="7"/><circle cx="5" cy="12" r="1"/><line x1="9" y1="12" x2="20" y2="12"/><circle cx="5" cy="17" r="1"/><line x1="9" y1="17" x2="20" y2="17"/></svg>',
    expand: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
    collapse: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h10M11 8l4 4-4 4M19 5v14"/></svg>',
    docSearch: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h6"/><polyline points="14 2 14 8 20 8"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M20 20l1.5 1.5"/></svg>',
    pulse: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
    trend: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>',
    help: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z"/></svg>',
    bulb: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg>',
    chevron: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    gear: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    arrowUp: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>'
  };

  function getGreetingName(user) {
    const raw = String((user && user.name) || '').trim();
    if (!raw) return isZh() ? '您' : 'there';
    const noParen = raw.replace(/\s*[\(（].*[\)）]\s*$/, '').trim();
    if (/[\u4e00-\u9fa5]/.test(noParen)) return noParen;
    return noParen.split(/\s+/)[0] || raw;
  }

  function renderExplanation(exp) {
    if (!exp) return '';
    const sqls = Array.isArray(exp.sqlQueries) ? exp.sqlQueries : [];
    const kbs = Array.isArray(exp.kbDocsUsed) ? exp.kbDocsUsed : [];
    const trace = Array.isArray(exp.toolTrace) ? exp.toolTrace : [];
    const offered = Array.isArray(exp.toolsOffered) ? exp.toolsOffered : [];
    const errs = Array.isArray(exp.errors) ? exp.errors : [];
    return `<details class="ns-trace">
      <summary>${t('查看依据 / Show Explanation', 'Show Explanation')} · ${esc(exp.api || 'N/llm')} · ${esc(exp.model || '')} · ${exp.govUsed || 0} gov</summary>
      <div class="ns-trace-body">
        <div class="ns-trace-grid">
          <span><strong>Provider:</strong> ${esc(exp.provider || '—')}</span>
          <span><strong>Model:</strong> ${esc(exp.model || '—')}</span>
          <span><strong>Tool Rounds:</strong> ${exp.toolRounds || 0}</span>
          ${offered.length ? `<span><strong>Tools Offered:</strong> ${offered.length}</span>` : ''}
          <span><strong>Tokens:</strong> ${exp.promptTokens || 0} / ${exp.completionTokens || 0}</span>
          <span><strong>Gov Left:</strong> ${exp.govRemaining ?? '—'}</span>
          ${exp.fallbackUsed ? `<span class="ns-status-badge">Fallback</span>` : ''}
          ${exp.circuitBroken ? `<span class="ns-status-badge err">Circuit Break</span>` : ''}
          ${exp.visionUsed ? `<span class="ns-status-badge ok">2-Step Vision</span>` : ''}
        </div>
        ${exp.fallbackReason ? `<div class="ns-trace-err"><strong>Fallback Reason:</strong> ${esc(exp.fallbackReason)}</div>` : ''}
        ${errs.length ? `<div class="ns-trace-err"><strong>LLM Errors:</strong> ${errs.map((e) => esc(`${e.stage}: [${e.code}] ${e.message}`)).join(' | ')}</div>` : ''}
        ${trace.length ? `<div class="ns-trace-tools"><strong>${t('工具调用明细', 'Tool Trace')}:</strong><ul>${trace.map((tr) => `<li>${tr.ok ? '✓' : '✕'} <code>${esc(tr.name)}</code> (${esc(JSON.stringify(tr.parameters || {})).slice(0, 140)})${tr.rowCount !== undefined ? ` → ${tr.rowCount} rows` : ''}${tr.error ? ` · <span style="color:#E06C75;">${esc(tr.error)}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
        ${kbs.length ? `<div><strong>${t('检索知识库', 'KB Docs')}:</strong> ${kbs.map((d) => esc(d.title)).join('、')}</div>` : ''}
        ${sqls.map((q) => `<div><strong>SuiteQL:</strong><pre>${esc(q)}</pre></div>`).join('')}
      </div>
    </details>`;
  }

  function renderDrawerWelcome() {
    const firstName = getGreetingName(state.user);
    const ctx = state.context || {};
    const hasCtx = Boolean(ctx.recordType && ctx.recordId);
    const ctxType = String(ctx.recordType || '').toLowerCase();
    let findPrompt;
    if (hasCtx && ctxType === 'customer') {
      const namePart = ctx.entityName ? `「${ctx.entityName}」` : '';
      findPrompt = t(
        `请查询当前客户${namePart}（ID: ${ctx.recordId}）的客户 360 信息（订单、发票、信用额度和逾期情况）`,
        `Fetch Customer 360 details (orders, invoices, credit limit, and overdue balance) for customer${ctx.entityName ? ` "${ctx.entityName}"` : ''} (ID: ${ctx.recordId})`
      );
    } else if (hasCtx && ctxType === 'salesorder') {
      const orderRef = ctx.tranId || `#${ctx.recordId}`;
      const custPart = ctx.entityName ? `（客户：${ctx.entityName}）` : '';
      findPrompt = t(
        `请查询当前销售订单 ${orderRef}${custPart} 的详细信息、行明细和发货/开票状态`,
        `Inspect sales order ${orderRef}${ctx.entityName ? ` (customer: ${ctx.entityName})` : ''} details, line items, and fulfillment/billing status`
      );
    } else if (hasCtx) {
      const label = [ctx.tranId, ctx.entityName].filter(Boolean).join(' · ');
      findPrompt = t(
        `请查询当前 ${ctx.recordType} #${ctx.recordId}${label ? `（${label}）` : ''} 的详细信息和关联记录`,
        `Inspect details and related records for ${ctx.recordType} #${ctx.recordId}${label ? ` (${label})` : ''}`
      );
    } else {
      findPrompt = t(
        '请帮我查找最近的客户和销售订单列表，并说明我可以如何按名称查询详细信息',
        'List recent customers and sales orders and explain how to look up details by name'
      );
    }

    const rows = [
      { icon: ICONS.docSearch, label: t('查找记录和详细信息', 'Find records and details'), prompt: findPrompt },
      { icon: ICONS.pulse, label: t('跟踪状态和后续步骤', 'Track status and next steps'), prompt: t('请查询当前待发货销售订单和未结发票状态，并给出下一步跟进建议', 'Check pending fulfillment sales orders and open invoices, and suggest next steps') },
      { icon: ICONS.trend, label: t('查看业务绩效', 'Review business performance'), prompt: t('请分析当前未结应收账款与客户余额排行，并生成 AI Canvas 图表', 'Analyze overdue AR and top customer balances in an AI Canvas') },
      { icon: ICONS.help, label: t('获取 NetSuite 帮助', 'Get NetSuite help'), prompt: t('请介绍一下 Ask NetSuite 支持哪些功能，并检索企业知识库中的 SOP 规范', 'Summarize Ask NetSuite capabilities and search internal SOPs in the knowledge base') }
    ];
    const isCustCtx = ctx.recordType === 'customer';
    const discoverPrompt = isCustCtx
      ? t('查询当前客户的 360 信息与未结发票排行并生成 AI Canvas', 'Create a canvas tracking this customer 360 profile and open invoices')
      : t('分析当前未结应收账款账龄与客户余额排行，并生成 AI Canvas 图表', 'Analyze overdue AR aging and top customer balances in an AI Canvas');
    const discoverEx = isCustCtx
      ? t('试着问：“查询当前客户的 360 信息与未结发票排行并生成 AI Canvas”', 'Try “Create a canvas tracking this customer 360 profile and open invoices” to get started.')
      : t('试着问：“分析当前未结应收账款账龄与客户余额排行，并生成 AI Canvas 图表”', 'Try “Analyze overdue AR aging and top customer balances in an AI Canvas” to get started.');

    return `<div class="ns-oracle-welcome">
      <h1 class="ns-oracle-hello">${isZh() ? `${esc(firstName)} 您好！` : `Hello, ${esc(firstName)}!`}</h1>
      <p class="ns-oracle-sub">${t('欢迎使用 NetSuite AI 驱动的助手 Ask NetSuite chat。', 'Welcome to Ask NetSuite chat, your AI-powered NetSuite assistant.')}</p>
      <div class="ns-oracle-rows">
        ${rows.map((r) => `<button type="button" class="ns-oracle-row" data-action="quick-opt" data-text="${esc(r.prompt)}">
          <span class="ns-oracle-row-ico">${r.icon}</span>
          <span class="ns-oracle-row-lbl">${esc(r.label)}</span>
          <span class="ns-oracle-row-chev">${ICONS.chevron}</span>
        </button>`).join('')}
      </div>
      <div class="ns-discover-wrap">
        <div class="ns-discover-eyebrow">Discover Ask NetSuite</div>
        <button type="button" class="ns-discover-card" data-action="quick-opt" data-text="${esc(discoverPrompt)}">
          <div class="ns-discover-ico">${ICONS.bulb}</div>
          <div class="ns-discover-copy">
            <div class="ns-discover-title">${t('用 AI Canvas 构建深度分析', 'Build richer analyses with canvases')}</div>
            <div class="ns-discover-desc">${t('将图表、KPI 指标与可导出明细表汇聚在同一画布中。', 'Bring together charts, KPIs, and visual insights in a canvas.')}</div>
            <div class="ns-discover-ex">${discoverEx}</div>
          </div>
        </button>
      </div>
    </div>`;
  }

  function renderMessagesArea() {
    if (!state.messages.length) {
      if (BOOT.mode === 'drawer') return renderDrawerWelcome();
      const firstName = getGreetingName(state.user);
      const cards = state.skills.slice(0, 6);
      return `<div class="ns-welcome">
        <div class="ns-welcome-badge">✦ Ask Oracle 体验 · 经典版 NetSuite 专属 AI</div>
        <h1>${isZh() ? `${esc(firstName)} 您好！今天想让 Ask NetSuite 帮你完成什么？` : `Hello, ${esc(firstName)}! What can Ask NetSuite help you with today?`}</h1>
        <p>${t('支持自然语言 SuiteQL 分析与 AI Canvas 可视化、知识库 RAG 引用、两阶段安全单据创建/转换、Saved Search 预演以及 SDF 变更包生成。', 'Ask in natural language for SuiteQL analytics, AI Canvas charts, KB citations, protected record writes/transforms, Saved Searches, and SDF change packs.')}</p>
        <div class="ns-starter-grid">
          ${cards.map((sk) => `<div class="ns-starter-card" data-action="use-skill" data-code="${esc(sk.skill_code)}" data-hint="${esc(sk.prompt_hint || sk.name)}">
            <div class="ns-starter-cat">${esc(sk.category)}</div>
            <div class="ns-starter-title">${esc(sk.name)}</div>
            <div class="ns-starter-desc">${esc(sk.description)}</div>
          </div>`).join('')}
        </div>
      </div>`;
    }

    return state.messages.map((m) => {
      if (m.role === 'USER') {
        return `<div class="ns-msg user"><div class="ns-bubble-user">${esc(m.content)}</div></div>`;
      }
      const cites = Array.isArray(m.citations) ? m.citations : [];
      const opts = Array.isArray(m.suggestedOptions) ? m.suggestedOptions : [];
      return `<div class="ns-msg assistant">
        <div class="ns-msg-asst-head"><span class="ns-asst-avatar">A</span><span>Ask NetSuite</span></div>
        <div class="ns-bubble-asst">
          ${renderMarkdown(m.content)}
          ${cites.length ? `<div class="ns-citations">${cites.map((c) => `<span class="ns-cite-pill">📄 ${esc(c.text || (c.documentIds || []).join(','))}</span>`).join('')}</div>` : ''}
          ${m.canvas ? `<button type="button" class="ns-canvas-pill" data-action="open-canvas" data-msg="${esc(m.id)}">📊 ${t('打开 AI Canvas', 'Open AI Canvas')} · v${esc(m.canvas.version || 1)} · ${esc(m.canvas.title || '')}</button>` : ''}
        </div>
        ${renderPendingAction(m.pendingAction)}
        ${renderSdfPack(m.id, m.sdfPack)}
        ${renderExplanation(m.explanation)}
        ${opts.length ? `<div class="ns-quick-opts">${opts.map((o) => `<button type="button" class="ns-opt-chip" data-action="quick-opt" data-text="${esc(o)}">${esc(o)}</button>`).join('')}</div>` : ''}
      </div>`;
    }).join('') + (state.sending ? `<div class="ns-msg assistant"><div class="ns-typing"><span class="ns-spinner"></span><span>${t('正在调用 ERP 工具与大模型分析…', 'Running ERP tools and analyzing…')}</span></div></div>` : '');
  }

  function renderCanvasPane() {
    if (!state.canvasOpen) return '';
    const canvasMsgs = getCanvasMessages();
    const active = getActiveCanvas();
    if (!active) return '';
    const c = active.canvas;
    const kpis = Array.isArray(c.kpis) ? c.kpis : [];
    const charts = Array.isArray(c.charts) ? c.charts : [];
    const tbl = c.table;

    function resolveCanvasRowLink(row, colKey) {
      if (!row || typeof row !== 'object') return '';
      const k = String(colKey || '').toLowerCase();
      if (!['tranid', 'companyname', 'customer', 'vendor', 'itemid', 'itemname', 'scriptid'].includes(k)) return '';
      const isPosInt = (v) => v !== undefined && v !== null && /^\d+$/.test(String(v).trim()) && Number(v) > 0;
      const itemId = isPosInt(row.item_id) ? String(row.item_id).trim() : (isPosInt(row.id) ? String(row.id).trim() : '');
      const rowId = isPosInt(row.id) ? String(row.id).trim() : '';
      const rt = String(row.type || row.recordtype || '').toLowerCase();
      const txnMap = {
        salesord: '/app/accounting/transactions/salesord.nl',
        salesorder: '/app/accounting/transactions/salesord.nl',
        custinvc: '/app/accounting/transactions/custinvc.nl',
        invoice: '/app/accounting/transactions/custinvc.nl',
        vendbill: '/app/accounting/transactions/vendbill.nl',
        vendorbill: '/app/accounting/transactions/vendbill.nl',
        purchord: '/app/accounting/transactions/purchord.nl',
        purchaseorder: '/app/accounting/transactions/purchord.nl',
        itemship: '/app/accounting/transactions/itemship.nl',
        itemfulfillment: '/app/accounting/transactions/itemship.nl',
        journal: '/app/accounting/transactions/journal.nl',
        journalentry: '/app/accounting/transactions/journal.nl',
        custcred: '/app/accounting/transactions/credmemo.nl',
        creditmemo: '/app/accounting/transactions/credmemo.nl',
        custpymt: '/app/accounting/transactions/custpymt.nl',
        customerpayment: '/app/accounting/transactions/custpymt.nl'
      };
      if (k === 'tranid' && rowId) {
        if (txnMap[rt]) return `${txnMap[rt]}?id=${encodeURIComponent(rowId)}`;
        const tv = String(row.tranid || '').toUpperCase();
        if (tv.startsWith('SO') || tv.includes('SALESORD')) return `/app/accounting/transactions/salesord.nl?id=${encodeURIComponent(rowId)}`;
        if (tv.startsWith('INV') || (row.aging_bucket !== undefined && row.customer !== undefined)) return `/app/accounting/transactions/custinvc.nl?id=${encodeURIComponent(rowId)}`;
        if (tv.startsWith('BILL') || (row.aging_bucket !== undefined && row.vendor !== undefined)) return `/app/accounting/transactions/vendbill.nl?id=${encodeURIComponent(rowId)}`;
        if (tv.startsWith('PO')) return `/app/accounting/transactions/purchord.nl?id=${encodeURIComponent(rowId)}`;
        if (tv.startsWith('IF')) return `/app/accounting/transactions/itemship.nl?id=${encodeURIComponent(rowId)}`;
        if (tv.startsWith('JE')) return `/app/accounting/transactions/journal.nl?id=${encodeURIComponent(rowId)}`;
      }
      if ((k === 'companyname' || k === 'customer') && rowId) {
        if (rt === 'vendor') return `/app/common/entity/vendor.nl?id=${encodeURIComponent(rowId)}`;
        if (rt === 'customer' || k === 'customer' || row.creditlimit !== undefined || row.total_exposure !== undefined) {
          if (rt === 'custinvc' || rt === 'salesord' || row.aging_bucket !== undefined) return '';
          return `/app/common/entity/custjob.nl?id=${encodeURIComponent(rowId)}`;
        }
      }
      if (k === 'vendor' && rowId && rt === 'vendor') {
        return `/app/common/entity/vendor.nl?id=${encodeURIComponent(rowId)}`;
      }
      if ((k === 'itemid' || k === 'itemname') && itemId && (rt === 'item' || row.item_id !== undefined || row.quantityonhand !== undefined)) {
        return `/app/common/item/item.nl?id=${encodeURIComponent(itemId)}`;
      }
      if (k === 'scriptid' && rowId && (rt === 'script' || row.apiversion !== undefined)) {
        return `/app/common/scripting/script.nl?id=${encodeURIComponent(rowId)}`;
      }
      return '';
    }

    let tableHtml = '';
    if (tbl && Array.isArray(tbl.columns) && Array.isArray(tbl.rows)) {
      const rows = tbl.rows.slice();
      if (state.canvasSort.key) {
        const k = state.canvasSort.key;
        const mul = state.canvasSort.dir === 'desc' ? -1 : 1;
        rows.sort((a, b) => {
          const va = a[k], vb = b[k];
          if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mul;
          return String(va ?? '').localeCompare(String(vb ?? '')) * mul;
        });
      }
      tableHtml = `<div class="ns-table-wrap"><table class="ns-table"><thead><tr>` +
        tbl.columns.map((col) => {
          const arrow = state.canvasSort.key === col.key ? (state.canvasSort.dir === 'desc' ? ' ↓' : ' ↑') : '';
          return `<th class="sortable" data-action="sort-canvas" data-key="${esc(col.key)}">${esc(col.label || col.key)}${arrow}</th>`;
        }).join('') +
        `</tr></thead><tbody>` +
        rows.map((r) => `<tr>${tbl.columns.map((col) => {
          const rawVal = r[col.key] == null ? '' : r[col.key];
          const text = String(rawVal);
          const href = text ? resolveCanvasRowLink(r, col.key) : '';
          return href
            ? `<td><a class="ns-row-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a></td>`
            : `<td>${esc(text)}</td>`;
        }).join('')}</tr>`).join('') +
        `</tbody></table></div>`;
    }

    const isDrawer = BOOT.mode === 'drawer';
    const chartsHtml = charts.map((ch) => `<div class="ns-chart-card">${window.AskNsCharts ? window.AskNsCharts.renderChart(ch, { theme: 'dark' }) : ''}</div>`).join('');

    const headerHtml = isDrawer
      ? `<div class="ns-canvas-hd">
          <button type="button" class="ns-canvas-back" data-action="close-canvas">${t('← 返回对话', '← Back')}</button>
          <div class="ns-canvas-hd-title">📊 ${esc(c.title || 'AI Canvas')}</div>
          <button type="button" class="ns-oracle-icon-btn" data-action="expand-workbench" title="${t('展开完整工作台', 'Expand to Workbench')}">${ICONS.expand}</button>
          <button type="button" class="ns-oracle-icon-btn" data-action="close-canvas" title="${t('关闭', 'Close')}">✕</button>
        </div>`
      : `<div class="ns-canvas-hd">
          <div class="ns-canvas-hd-title">📊 ${esc(c.title || 'AI Canvas')}</div>
          <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
            <button type="button" class="ns-icon-btn" data-action="toggle-canvas-wide" title="${t('宽屏/还原画布', 'Toggle Wide Canvas')}">⇄</button>
            <button type="button" class="ns-icon-btn" data-action="close-canvas" title="${t('关闭', 'Close')}">✕</button>
          </div>
        </div>`;

    return `<aside class="ns-canvas-pane">
      ${headerHtml}
      <div class="ns-canvas-tools">
        <select class="ns-select-sm" id="ns-canvas-ver">
          ${canvasMsgs.map((m) => `<option value="${esc(m.id)}"${String(m.id) === String(active.msg.id) ? ' selected' : ''}>v${esc(m.canvas.version || 1)} · ${esc(m.canvas.title || '')}</option>`).join('')}
        </select>
        <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="export-csv">CSV</button>
        <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="print-canvas" title="PDF / ${t('打印', 'Print')}">${isDrawer ? 'PDF' : `PDF / ${t('打印', 'Print')}`}</button>
      </div>
      <div class="ns-canvas-body">
        ${c.summary ? `<div class="ns-canvas-summary">${esc(c.summary)}</div>` : ''}
        ${kpis.length ? `<div class="ns-kpi-grid">${kpis.map((k) => `<div class="ns-kpi-card ${esc(k.tone || 'neutral')}"><div class="ns-kpi-label">${esc(k.label)}</div><div class="ns-kpi-value">${esc(k.value)}</div><div class="ns-kpi-sub">${esc(k.sub || '')}</div></div>`).join('')}</div>` : ''}
        ${chartsHtml}
        ${tableHtml}
        ${c.sourceSql ? `<details class="ns-trace"><summary>SuiteQL</summary><div class="ns-trace-body"><pre>${esc(c.sourceSql)}</pre></div></details>` : ''}
      </div>
    </aside>`;
  }

  function renderPrefsModal() {
    const p = state.userPref || {};
    return `<div class="ns-modal-backdrop" data-action="close-modal-bg">
      <div class="ns-modal sm">
        <div class="ns-modal-hd">
          <h2>⚙ ${t('个人偏好与自定义指令', 'Preferences & Custom Instructions')}</h2>
          <button type="button" class="ns-icon-btn" data-action="close-modal">✕</button>
        </div>
        <div class="ns-modal-body">
          <div class="ns-form-grid">
            <div class="ns-field">
              <label>${t('界面语言', 'Language')}</label>
              <select id="pref-lang">
                <option value="AUTO"${p.language_override === 'AUTO' ? ' selected' : ''}>AUTO</option>
                <option value="zh_CN"${p.language_override === 'zh_CN' ? ' selected' : ''}>简体中文</option>
                <option value="en_US"${p.language_override === 'en_US' ? ' selected' : ''}>English</option>
              </select>
            </div>
            <div class="ns-field">
              <label>${t('默认推理强度', 'Default Effort')}</label>
              <select id="pref-effort">
                ${['AUTO', 'LOW', 'MEDIUM', 'HIGH'].map((e) => `<option value="${e}"${p.default_effort === e ? ' selected' : ''}>${e}</option>`).join('')}
              </select>
            </div>
            <div class="ns-field full">
              <label>${t('自定义指令（最多 4000 字）', 'Custom Instructions (max 4000 chars)')}</label>
              <textarea id="pref-inst" rows="7" placeholder="${t('例如：所有金额统一用 CNY 万元显示，分析 AR 时默认引用催收 SOP…', 'e.g., Format amounts in CNY and reference AR SOP by default…')}">${esc(p.custom_instructions || '')}</textarea>
            </div>
          </div>
          <div class="ns-action-btns" style="justify-content:flex-end;margin-top:14px;">
            <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="close-modal">${t('取消', 'Cancel')}</button>
            <button type="button" class="ns-btn-primary" data-action="save-prefs">${t('保存', 'Save')}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderAdminModal() {
    const ad = state.adminData;
    const tab = state.adminTab;
    let body = `<div style="padding:20px;color:var(--muted);">${t('正在加载配置…', 'Loading…')}</div>`;
    if (ad) {
      if (tab === 'providers') body = renderAdminProviders(ad);
      else if (tab === 'policies') body = renderAdminPolicies(ad);
      else if (tab === 'kb') body = renderAdminKb(ad);
      else if (tab === 'skills') body = renderAdminSkills(ad);
      else if (tab === 'audit') body = renderAdminAudit();
    }

    return `<div class="ns-modal-backdrop" data-action="close-modal-bg">
      <div class="ns-modal">
        <div class="ns-modal-hd">
          <h2>🛠 ${t('Ask NetSuite 管理配置中心', 'Ask NetSuite Admin Console')}</h2>
          <button type="button" class="ns-icon-btn" data-action="close-modal">✕</button>
        </div>
        <div class="ns-tabs" style="padding:0 18px;margin:0;background:rgba(14,35,48,0.45);">
          <button type="button" class="ns-tab${tab === 'providers' ? ' active' : ''}" data-action="admin-tab" data-tab="providers">${t('1. 模型与外部 API 配置', '1. LLM & External APIs')}</button>
          <button type="button" class="ns-tab${tab === 'policies' ? ' active' : ''}" data-action="admin-tab" data-tab="policies">${t('2. 角色权限策略', '2. Role Policies')}</button>
          <button type="button" class="ns-tab${tab === 'kb' ? ' active' : ''}" data-action="admin-tab" data-tab="kb">${t('3. 知识库管理', '3. Knowledge Base')}</button>
          <button type="button" class="ns-tab${tab === 'skills' ? ' active' : ''}" data-action="admin-tab" data-tab="skills">${t('4. Skills 与扩展设置', '4. Skills & Extensions')}</button>
          <button type="button" class="ns-tab${tab === 'audit' ? ' active' : ''}" data-action="admin-tab" data-tab="audit">${t('5. 审计日志', '5. Audit Log')}</button>
        </div>
        <div class="ns-modal-body">${body}</div>
      </div>
    </div>`;
  }

  function renderAdminProviders(ad) {
    const provs = ad.providers || [];
    const s = ad.settings || {};
    const ep = state.editingProvider;
    const isSim = Boolean(ad.isLocalSimulator);
    const provOpts = (selected) => `<option value="">— ${t('自动', 'Auto')} —</option>` + provs.map((p) => `<option value="${esc(p.id)}"${String(selected) === String(p.id) ? ' selected' : ''}>${esc(p.name)}</option>`).join('');

    return `<div class="ns-card-box">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
        <strong>${t('已配置模型通道', 'Configured LLM Providers')}</strong>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <select id="adm-preset-sel" class="ns-select-sm">
            <option value="">${t('选择预设模板…', 'Select preset…')}</option>
            ${(ad.presets || []).map((p) => `<option value="${esc(p.preset_id)}">${esc(p.name)}</option>`).join('')}
          </select>
          <button type="button" class="ns-btn-primary" data-action="adm-new-provider">+ ${t('新增外部 API / 模型', 'Add Provider')}</button>
        </div>
      </div>
      <div class="ns-table-wrap"><table class="ns-table"><thead><tr><th>${t('名称', 'Name')}</th><th>${t('类型', 'Type')}</th><th>Model</th><th>${t('能力', 'Caps')}</th><th>${t('状态', 'Status')}</th><th></th></tr></thead><tbody>
        ${provs.map((p) => `<tr>
          <td><strong>${esc(p.name)}</strong>${p.id === s.default_provider ? ' <span class="ns-status-badge ok">默认</span>' : ''}</td>
          <td><code>${esc(p.provider_type)}</code></td>
          <td><code>${esc(p.model_id)}</code></td>
          <td>${[p.supports_tools ? 'Tools' : '', p.supports_vision ? 'Vision' : '', p.supports_rag ? 'RAG' : '', (p.provider_type === 'NS_LLM' && /gpt-oss/i.test(p.model_id)) ? 'Reasoning' : ''].filter(Boolean).join(' · ') || '—'}</td>
          <td>${p.is_active ? '✓' : '✕'}</td>
          <td>
            <button type="button" class="ns-icon-btn" data-action="adm-edit-provider" data-id="${esc(p.id)}">${t('编辑', 'Edit')}</button>
            ${p.provider_type !== 'NS_LLM' ? `<button type="button" class="ns-icon-btn" data-action="adm-del-provider" data-id="${esc(p.id)}">${t('删除', 'Del')}</button>` : ''}
          </td>
        </tr>`).join('')}
      </tbody></table></div>
    </div>

    ${ep ? `<div class="ns-card-box" style="background:rgba(12,26,35,0.9);border-color:rgba(224,90,71,0.55);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong>${ep.id ? t('编辑模型配置', 'Edit Provider') : t('新增模型配置', 'New Provider')}</strong>
        <button type="button" class="ns-icon-btn" data-action="adm-cancel-provider">✕</button>
      </div>
      ${isSim ? `<div class="ns-sec-note">🔒 ${t('本地仿真器模式：支持填入临时 API Key 直接联调；生产环境强制要求使用 NetSuite custsecret_* API Secret ID。', 'Local simulator mode allows raw API keys. Production enforces NetSuite custsecret_* API Secret IDs.')}</div>` : ''}
      <div class="ns-form-grid">
        <div class="ns-field"><label>${t('显示名称', 'Name')}</label><input id="ep-name" type="text" value="${esc(ep.name)}" /></div>
        <div class="ns-field"><label>${t('协议类型', 'Type')}</label><select id="ep-type">${['NS_LLM', 'OPENAI_COMPATIBLE', 'ANTHROPIC', 'GEMINI'].map((x) => `<option value="${x}"${ep.provider_type === x ? ' selected' : ''}>${x}</option>`).join('')}</select></div>
        <div class="ns-field full"><label>Base URL</label><input id="ep-url" type="text" value="${esc(ep.base_url || '')}" placeholder="https://api.deepseek.com/v1" /></div>
        <div class="ns-field"><label>Model ID</label><input id="ep-model" type="text" value="${esc(ep.model_id || '')}" /></div>
        <div class="ns-field"><label>Vision Model ID</label><input id="ep-vmodel" type="text" value="${esc(ep.vision_model_id || '')}" /></div>
        <div class="ns-field"><label>NetSuite Secret ID (<code>custsecret_*</code>)</label><input id="ep-secret" type="text" value="${esc(ep.secret_script_id || '')}" placeholder="custsecret_deepseek_key" /></div>
        ${isSim ? `<div class="ns-field"><label>${t('仿真器 API Key（不会回显）', 'Simulator API Key (masked)')}</label><input id="ep-key" type="password" value="" placeholder="${ep.has_key ? '•••••••• (saved)' : 'sk-...'}" /></div>` : ''}
        <div class="ns-field"><label>Temperature</label><input id="ep-temp" type="number" step="0.1" value="${esc(ep.temperature ?? 0.2)}" /></div>
        <div class="ns-field"><label>Max Tokens</label><input id="ep-maxtok" type="number" value="${esc(ep.max_tokens || 2000)}" /></div>
        <div class="ns-field full"><label>${t('备注', 'Notes')}</label><input id="ep-notes" type="text" value="${esc(ep.notes || '')}" /></div>
      </div>
      <div class="ns-checks">
        <label><input id="ep-tools" type="checkbox"${ep.supports_tools ? ' checked' : ''} /> Tool Calling</label>
        <label><input id="ep-vision" type="checkbox"${ep.supports_vision ? ' checked' : ''} /> Vision</label>
        <label><input id="ep-json" type="checkbox"${ep.supports_json_schema ? ' checked' : ''} /> JSON Schema</label>
        <label><input id="ep-rag" type="checkbox"${ep.supports_rag ? ' checked' : ''} /> RAG</label>
        <label><input id="ep-active" type="checkbox"${ep.is_active !== false ? ' checked' : ''} /> ${t('启用', 'Active')}</label>
      </div>
      ${state.providerTestResult ? `<div class="ns-sec-note" style="background:${state.providerTestResult.ok ? 'var(--forest-soft)' : 'var(--danger-soft)'};color:${state.providerTestResult.ok ? 'var(--forest)' : 'var(--danger)'};">${esc(JSON.stringify(state.providerTestResult))}</div>` : ''}
      <div class="ns-action-btns">
        <button type="button" class="ns-btn-forest" data-action="adm-save-provider">${t('保存通道', 'Save Provider')}</button>
        <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="adm-test-provider">${t('测试连接', 'Test Connection')}</button>
      </div>
    </div>` : ''}

    <div class="ns-card-box">
      <strong style="display:block;margin-bottom:8px;">${t('全局路由与配额保护', 'Global Routing & Governance')}</strong>
      <div class="ns-form-grid">
        <div class="ns-field"><label>${t('默认主模型', 'Default Provider')}</label><select id="set-def">${provOpts(s.default_provider)}</select></div>
        <div class="ns-field"><label>${t('视觉识图模型', 'Vision Provider')}</label><select id="set-vis">${provOpts(s.vision_provider)}</select></div>
        <div class="ns-field"><label>${t('并发/故障回退模型', 'Fallback Provider')}</label><select id="set-fb">${provOpts(s.fallback_provider)}</select></div>
        <div class="ns-field"><label>${t('AI Units 预警阈值', 'AI Units Warn Threshold')}</label><input id="set-warn" type="number" value="${esc(s.ai_unit_warn_threshold || 2000)}" /></div>
        <div class="ns-field"><label>${t('Governance 熔断下限', 'Governance Floor')}</label><input id="set-gov" type="number" value="${esc(s.gov_floor || 200)}" /></div>
        <div class="ns-field"><label>${t('最大工具轮次', 'Max Tool Rounds')}</label><input id="set-rounds" type="number" value="${esc(s.max_tool_rounds || 3)}" /></div>
      </div>
      <div class="ns-action-btns"><button type="button" class="ns-btn-primary" data-action="adm-save-routing">${t('保存路由设置', 'Save Routing')}</button></div>
    </div>`;
  }

  function renderAdminPolicies(ad) {
    const policies = ad.policies || [];
    const s = ad.settings || {};
    const ep = state.editingPolicy;
    return `<div class="ns-card-box">
      <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer;">
        <input type="checkbox" id="set-trial-ro"${s.allow_readonly_trial_all_roles ? ' checked' : ''} data-action="adm-toggle-trial" />
        ${t('允许未配置的自定义角色进行只读试用（默认关闭 / Fail-Closed）', 'Allow read-only trial for unconfigured roles (default OFF / fail-closed)')}
      </label>
    </div>
    <div class="ns-table-wrap"><table class="ns-table"><thead><tr><th>Role ID</th><th>${t('名称', 'Name')}</th><th>Access</th><th>Write</th><th>Search</th><th>Admin</th><th>Rate/h</th><th></th></tr></thead><tbody>
      ${policies.map((p) => `<tr>
        <td><code>${esc(p.role_id)}</code></td><td>${esc(p.role_name)}</td>
        <td>${p.can_access ? '✓' : '—'}</td><td>${p.can_write_records ? '✓' : '—'}</td><td>${p.can_save_search ? '✓' : '—'}</td><td>${p.can_admin_studio ? '✓' : '—'}</td>
        <td>${esc(p.hourly_rate_limit)}</td>
        <td><button type="button" class="ns-icon-btn" data-action="adm-edit-policy" data-id="${esc(p.id)}">${t('编辑', 'Edit')}</button></td>
      </tr>`).join('')}
    </tbody></table></div>
    ${ep ? `<div class="ns-card-box" style="margin-top:12px;background:rgba(12,26,35,0.9);">
      <strong>${t('编辑角色策略', 'Edit Role Policy')}: ${esc(ep.role_id)}</strong>
      <div class="ns-form-grid" style="margin-top:8px;">
        <div class="ns-field"><label>${t('显示名称', 'Role Name')}</label><input id="pol-name" type="text" value="${esc(ep.role_name)}" /></div>
        <div class="ns-field"><label>${t('每小时限流', 'Hourly Limit')}</label><input id="pol-rate" type="number" value="${esc(ep.hourly_rate_limit || 60)}" /></div>
        <div class="ns-field full"><label>${t('允许 Skill 类别（逗号分隔）', 'Skill Categories (comma-separated)')}</label><input id="pol-cats" type="text" value="${esc((ep.skill_categories || []).join(','))}" /></div>
      </div>
      <div class="ns-checks">
        <label><input id="pol-access" type="checkbox"${ep.can_access ? ' checked' : ''} /> Access</label>
        <label><input id="pol-write" type="checkbox"${ep.can_write_records ? ' checked' : ''} /> Write</label>
        <label><input id="pol-search" type="checkbox"${ep.can_save_search ? ' checked' : ''} /> Saved Search</label>
        <label><input id="pol-admin" type="checkbox"${ep.can_admin_studio ? ' checked' : ''} /> Admin Studio</label>
        <label><input id="pol-upload" type="checkbox"${ep.can_upload_files ? ' checked' : ''} /> Upload</label>
      </div>
      <div class="ns-action-btns"><button type="button" class="ns-btn-forest" data-action="adm-save-policy">${t('保存策略', 'Save Policy')}</button></div>
    </div>` : ''}`;
  }

  function renderAdminKb(ad) {
    const docs = ad.kbDocs || [];
    const ek = state.editingKb;
    return `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <strong>${t('企业知识库文档（角色可见性隔离）', 'Knowledge Base Documents (role-scoped)')}</strong>
      <button type="button" class="ns-btn-primary" data-action="adm-new-kb">+ ${t('新增文档', 'Add KB Doc')}</button>
    </div>
    <div class="ns-table-wrap"><table class="ns-table"><thead><tr><th>${t('标题', 'Title')}</th><th>${t('分类', 'Category')}</th><th>File ID / Path</th><th>${t('可见角色', 'Role Scope')}</th><th></th></tr></thead><tbody>
      ${docs.map((d) => `<tr>
        <td>${esc(d.title)}</td><td>${esc(d.category)}</td><td><code>${esc(d.file_id)}</code></td><td>${esc((d.role_scope || []).join(', ') || 'ALL')}</td>
        <td><button type="button" class="ns-icon-btn" data-action="adm-del-kb" data-id="${esc(d.id)}">${t('删除', 'Del')}</button></td>
      </tr>`).join('')}
    </tbody></table></div>
    ${ek ? `<div class="ns-card-box" style="margin-top:12px;background:rgba(12,26,35,0.9);">
      <div class="ns-form-grid">
        <div class="ns-field"><label>${t('标题', 'Title')}</label><input id="kb-title" type="text" value="${esc(ek.title || '')}" /></div>
        <div class="ns-field"><label>${t('分类', 'Category')}</label><input id="kb-cat" type="text" value="${esc(ek.category || 'SOP')}" /></div>
        <div class="ns-field full"><label>File Cabinet ID / Path</label><input id="kb-file" type="text" value="${esc(ek.file_id || '')}" placeholder="/SuiteScripts/AskNetSuite/kb/ar_collection_sop.md" /></div>
        <div class="ns-field full"><label>${t('摘要', 'Summary')}</label><textarea id="kb-sum" rows="2">${esc(ek.summary || '')}</textarea></div>
        <div class="ns-field full"><label>${t('可见角色 ID（逗号分隔，空=全部）', 'Allowed Roles (comma-separated, blank=all)')}</label><input id="kb-roles" type="text" value="${esc((ek.role_scope || []).join(','))}" /></div>
      </div>
      <div class="ns-action-btns"><button type="button" class="ns-btn-forest" data-action="adm-save-kb">${t('保存文档', 'Save Doc')}</button></div>
    </div>` : ''}`;
  }

  function renderAdminSkills(ad) {
    const s = ad.settings || {};
    return `<div class="ns-card-box">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <div><strong>${t('ACP 默认初始化', 'ACP Default Seed')}</strong><div style="font-size:11.5px;color:var(--muted);">${t('幂等写入全部可用 N/llm 原生模型、预设 Skills、默认角色策略与示例 KB。', 'Idempotently seeds all available N/llm native models, preset skills, policies, and sample KB.')}</div></div>
        <button type="button" class="ns-btn-forest" data-action="adm-init-defaults">${t('一键初始化默认配置', 'Initialize Defaults')}</button>
      </div>
    </div>
    <div class="ns-card-box">
      <strong style="display:block;margin-bottom:8px;">${t('Classic UI 侧滑抽屉 & 方案 C Sandbox Sidecar 扩展口', 'Classic UI Drawer & Scheme C Sidecar Seam')}</strong>
      <div class="ns-checks"><label><input id="ext-drawer" type="checkbox"${s.drawer_enabled !== false ? ' checked' : ''} /> ${t('启用记录页右下角 Ask NetSuite 悬浮抽屉', 'Enable floating drawer on classic record pages')}</label></div>
      <div class="ns-form-grid">
        <div class="ns-field full"><label>${t('允许挂载抽屉的记录类型（逗号分隔）', 'Drawer Record Types')}</label><input id="ext-recs" type="text" value="${esc((s.drawer_record_types || []).join(','))}" /></div>
        <div class="ns-field"><label>Sidecar Webhook URL (SANDBOX only)</label><input id="ext-sc-url" type="text" value="${esc(s.sidecar_url || '')}" placeholder="https://sidecar.example.com/deploy" /></div>
        <div class="ns-field"><label>Sidecar Secret ID (<code>custsecret_*</code>)</label><input id="ext-sc-sec" type="text" value="${esc(s.sidecar_secret_id || '')}" /></div>
      </div>
      <div class="ns-action-btns"><button type="button" class="ns-btn-primary" data-action="adm-save-ext">${t('保存扩展设置', 'Save Extension Settings')}</button></div>
    </div>
    <div class="ns-card-box">
      <strong style="display:block;margin-bottom:8px;">${t('新增自定义 Skill', 'Create Custom Skill')}</strong>
      <div class="ns-form-grid">
        <div class="ns-field"><label>${t('名称', 'Name')}</label><input id="sk-name" type="text" placeholder="月度毛利分析" /></div>
        <div class="ns-field"><label>${t('分类', 'Category')}</label><select id="sk-cat"><option>FINANCE</option><option>SALES</option><option>WAREHOUSE</option><option>ADMIN</option><option selected>CUSTOM</option></select></div>
        <div class="ns-field full"><label>${t('提示语示例', 'Prompt Hint')}</label><input id="sk-hint" type="text" /></div>
        <div class="ns-field full"><label>${t('指令内容', 'Instructions')}</label><textarea id="sk-inst" rows="2"></textarea></div>
      </div>
      <div class="ns-action-btns"><button type="button" class="ns-btn-forest" data-action="adm-save-skill">${t('保存 Skill', 'Save Skill')}</button></div>
    </div>`;
  }

  function renderAdminAudit() {
    return `<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">
      <select id="adm-audit-filter" class="ns-select-sm">
        <option value="">${t('全部动作', 'All Actions')}</option>
        ${['CHAT_TURN', 'CREATE_RECORD', 'TRANSFORM_RECORD', 'UPDATE_RECORD', 'CREATE_SAVED_SEARCH', 'SAVE_SCRIPT_FILE'].map((a) => `<option value="${a}"${state.adminAuditFilter === a ? ' selected' : ''}>${a}</option>`).join('')}
      </select>
      <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="adm-refresh-audit">${t('刷新', 'Refresh')}</button>
    </div>
    <div class="ns-table-wrap"><table class="ns-table"><thead><tr><th>${t('时间', 'Time')}</th><th>User/Role</th><th>Action</th><th>Provider/Model</th><th>Tokens</th><th>Gov</th><th>Status</th><th>${t('摘要', 'Summary')}</th></tr></thead><tbody>
      ${state.adminAuditLogs.map((l) => `<tr>
        <td>${esc(String(l.timestamp || '').slice(11, 19))}</td>
        <td>${esc(l.user_id)} / <code>${esc(l.role_id)}</code></td>
        <td><code>${esc(l.action_type)}</code></td>
        <td>${esc(l.provider_name || '')} ${esc(l.model_id || '')}</td>
        <td>${l.prompt_tokens || 0}/${l.completion_tokens || 0}</td>
        <td>${l.gov_used || 0}</td>
        <td><span class="ns-status-badge ${l.status === 'OK' || l.status === 'EXECUTED' ? 'ok' : ''}">${esc(l.status)}</span></td>
        <td>${esc(String(l.summary || '').slice(0, 60))}</td>
      </tr>`).join('') || `<tr><td colspan="8" style="text-align:center;color:var(--muted);">${t('暂无日志', 'No audit logs')}</td></tr>`}
    </tbody></table></div>`;
  }

  function syncHostDrawerCanvas() {
    if (BOOT.mode !== 'drawer') return;
    const isOpen = Boolean(state.canvasOpen && getActiveCanvas());
    if (isOpen === lastHostCanvasOpen) return;
    lastHostCanvasOpen = isOpen;
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'ASKNS_DRAWER_RESIZE', canvasOpen: isOpen }, window.location.origin);
      }
    } catch (_) {}
  }

  function render() {
    if (!state.booted) {
      root.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--muted);gap:8px;"><span class="ns-spinner"></span><span>Loading Ask NetSuite…</span></div>`;
      return;
    }

    if (state.accessDenied) {
      root.innerHTML = `<div class="ns-access-denied">
        <h2 style="margin-top:0;color:var(--accent);">🔒 ${t('未授权访问 Ask NetSuite', 'Ask NetSuite Access Restricted')}</h2>
        <p>${esc(state.accessError || t('当前角色未在 Ask NetSuite 角色权限策略中授权（Fail-Closed 安全默认）。', 'Your role is not authorized in Ask NetSuite Role Policy (fail-closed default).'))}</p>
        <p style="font-size:12px;color:var(--muted);">User: ${esc(state.user.name || '')} · Role: <code>${esc(state.user.roleId || '')}</code></p>
        ${state.user.isAdmin ? `<button type="button" class="ns-btn-primary" data-action="adm-init-defaults">${t('初始化默认管理员配置', 'Initialize Admin Defaults')}</button>` : ''}
      </div>`;
      return;
    }

    const ctxLabel = state.context && state.context.recordType
      ? `${state.context.recordType}${state.context.tranId ? ' ' + state.context.tranId : (state.context.recordId ? ' #' + state.context.recordId : '')}`
      : '';
    const activeSkill = state.skills.find((s) => s.skill_code === state.selectedSkillCode);

    const hasCanvas = Boolean(state.canvasOpen && getActiveCanvas());
    const shellClass = 'ns-shell' + (hasCanvas ? ' canvas-open' : '');
    const modalHtml = state.modal === 'prefs' ? renderPrefsModal() : (state.modal === 'admin' ? renderAdminModal() : '');

    const isDrawer = BOOT.mode === 'drawer';
    const shellStyle = hasCanvas
      ? (isDrawer ? `--drawer-chat-width:${state.drawerChatWidth}px;` : `--canvas-width:${state.canvasWidth}px;`)
      : '';
    const topbarHtml = isDrawer
      ? `<header class="ns-topbar">
          <div class="ns-topbar-left">
            <button type="button" class="ns-oracle-icon-btn${state.sidebarOpen && state.sidebarTab === 'history' ? ' active' : ''}" data-action="toggle-sidebar-tab" data-tab="history" title="${t('历史对话', 'Chat History')}">${ICONS.history}</button>
            <button type="button" class="ns-oracle-icon-btn" data-action="new-chat" title="${t('新聊天', 'New Chat')}">${ICONS.newChat}</button>
            <span class="ns-topbar-title">${esc(state.activeSession ? state.activeSession.title : t('新聊天', 'New Chat'))}</span>
          </div>
          <div class="ns-topbar-right">
            ${getActiveCanvas() ? `<button type="button" class="ns-btn-ghost${hasCanvas ? ' active' : ''}" style="flex:0;" data-action="toggle-canvas" title="${t('展开/收起画布', 'Toggle Canvas')}">📊</button>` : ''}
            <button type="button" class="ns-oracle-icon-btn${state.sidebarOpen && state.sidebarTab === 'skills' ? ' active' : ''}" data-action="toggle-sidebar-tab" data-tab="skills" title="${t('预设技能库', 'Role Skills')}">${ICONS.menu}</button>
            <button type="button" class="ns-oracle-icon-btn" data-action="expand-workbench" title="${t('展开完整工作台', 'Expand to Workbench')}">${ICONS.expand}</button>
            <button type="button" class="ns-oracle-icon-btn" data-action="close-drawer" title="${t('收起抽屉', 'Close Drawer')}">${ICONS.collapse}</button>
          </div>
        </header>${ctxLabel ? `<div class="ns-drawer-ctx-strip"><span class="ns-ctx-badge">📍 ${esc(ctxLabel)}</span></div>` : ''}`
      : `<header class="ns-topbar">
          <div class="ns-topbar-left">
            <button type="button" class="ns-menu-toggle" data-action="toggle-sidebar">☰</button>
            <span class="ns-topbar-title">${esc(state.activeSession ? state.activeSession.title : 'Ask NetSuite')}</span>
            ${ctxLabel ? `<span class="ns-ctx-badge">📍 ${esc(ctxLabel)}</span>` : ''}
          </div>
          <div class="ns-topbar-right">
            <span class="ns-user-pill">${esc(state.user.name || '')}</span>
            <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="toggle-lang">${isZh() ? 'EN' : '中文'}</button>
            ${getActiveCanvas() ? `<button type="button" class="ns-btn-ghost${hasCanvas ? ' active' : ''}" style="flex:0;" data-action="toggle-canvas">📊 Canvas</button>` : ''}
          </div>
        </header>`;

    const composerHtml = isDrawer
      ? `<div class="ns-composer-wrap">
          <div class="ns-composer">
            ${(activeSkill || state.attachment) ? `<div class="ns-composer-chips">
              ${activeSkill ? `<span class="ns-chip-active">✦ ${esc(activeSkill.name)} <button type="button" class="ns-icon-btn" data-action="clear-skill">×</button></span>` : ''}
              ${state.attachment ? `<span class="ns-chip-active">📎 ${esc(state.attachment.name)} <button type="button" class="ns-icon-btn" data-action="clear-att">×</button></span>` : ''}
            </div>` : ''}
            <div class="ns-oracle-input-row">
              <span class="ns-oracle-input-ring">${ICONS.ring}</span>
              <textarea id="ns-input" placeholder="${t('咨询问题', 'Ask a question')}">${esc(state.draftText)}</textarea>
            </div>
            <div class="ns-composer-bar">
              <div class="ns-composer-left">
                <input type="file" id="ns-file-input" style="display:none;" accept=".png,.jpg,.jpeg,.webp,.txt,.md,.csv,.json,.xml,.js,.pdf" />
                <button type="button" class="ns-oracle-icon-btn" data-action="pick-file" title="${t('上传图片/文本/PDF', 'Attach file or image')}">${ICONS.plus}</button>
                <button type="button" class="ns-oracle-icon-btn" data-action="open-prefs" title="${t('偏好设置', 'Preferences')}">${ICONS.gear}</button>
                ${state.user.isAdmin ? `<button type="button" class="ns-oracle-icon-btn" data-action="open-admin" title="${t('管理配置', 'Admin Console')}">🛠</button>` : ''}
              </div>
              <div class="ns-composer-right">
                <select id="ns-provider-sel" class="ns-select-sm" title="${t('切换大模型', 'Switch LLM Provider')}">
                  ${state.providers.map((p) => `<option value="${esc(p.id)}"${String(state.selectedProviderId) === String(p.id) ? ' selected' : ''}>${esc(getProviderShortLabel(p))}</option>`).join('')}
                </select>
                <select id="ns-effort-sel" class="ns-select-sm" title="Effort">
                  ${[['AUTO', t('自动', 'Auto')], ['LOW', 'Low'], ['MEDIUM', 'Med'], ['HIGH', 'High']].map(([val, lbl]) => `<option value="${val}"${state.selectedEffort === val ? ' selected' : ''}>${lbl}</option>`).join('')}
                </select>
                <button type="button" class="ns-oracle-send" data-action="send" title="${t('发送', 'Send')}"${state.sending ? ' disabled' : ''}>${ICONS.arrowUp}</button>
              </div>
            </div>
          </div>
        </div>`
      : `<div class="ns-composer-wrap">
          <div class="ns-composer">
            ${(activeSkill || state.attachment) ? `<div class="ns-composer-chips">
              ${activeSkill ? `<span class="ns-chip-active">✦ ${esc(activeSkill.name)} <button type="button" class="ns-icon-btn" data-action="clear-skill">×</button></span>` : ''}
              ${state.attachment ? `<span class="ns-chip-active">📎 ${esc(state.attachment.name)} <button type="button" class="ns-icon-btn" data-action="clear-att">×</button></span>` : ''}
            </div>` : ''}
            <textarea id="ns-input" placeholder="${t('输入问题，如：查所有逾期超过 30 天的未结发票并画图分析…（Enter 发送）', 'Ask anything about your NetSuite ERP data… (Enter to send)')}">${esc(state.draftText)}</textarea>
            <div class="ns-composer-bar">
              <div class="ns-composer-left">
                <input type="file" id="ns-file-input" style="display:none;" accept=".png,.jpg,.jpeg,.webp,.txt,.md,.csv,.json,.xml,.js,.pdf" />
                <button type="button" class="ns-btn-ghost" style="flex:0;" data-action="pick-file" title="${t('上传图片/文本/PDF', 'Attach file or image')}">+ ${t('附件', 'Attach')}</button>
                <select id="ns-provider-sel" class="ns-select-sm" title="${t('切换大模型', 'Switch LLM Provider')}">
                  ${state.providers.map((p) => `<option value="${esc(p.id)}"${String(state.selectedProviderId) === String(p.id) ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}
                </select>
                <select id="ns-effort-sel" class="ns-select-sm" title="Effort">
                  ${['AUTO', 'LOW', 'MEDIUM', 'HIGH'].map((e) => `<option value="${e}"${state.selectedEffort === e ? ' selected' : ''}>${e}</option>`).join('')}
                </select>
              </div>
              <div class="ns-composer-right">
                <button type="button" class="ns-btn-send" data-action="send"${state.sending ? ' disabled' : ''}>${t('发送', 'Send')} ↑</button>
              </div>
            </div>
          </div>
        </div>`;

    root.innerHTML = `<div class="${shellClass}"${shellStyle ? ` style="${shellStyle}"` : ''}>
      ${renderSidebar()}
      ${isDrawer && state.sidebarOpen ? '<div class="ns-sidebar-backdrop" data-action="close-sidebar"></div>' : ''}
      <main class="ns-main">
        ${topbarHtml}
        <div class="ns-messages" id="ns-messages-scroll">
          <div class="ns-stream-inner">${renderMessagesArea()}</div>
        </div>
        ${composerHtml}
      </main>
      ${hasCanvas ? `<div class="ns-splitter" id="ns-canvas-splitter" role="separator" aria-orientation="vertical" tabindex="0" title="${t('左右拖动调整画布宽度（双击重置）', 'Drag to resize canvas (double-click to reset)')}"><span class="ns-splitter-grip"></span></div>` : ''}
      ${renderCanvasPane()}
    </div>${modalHtml}`;
    syncHostDrawerCanvas();
  }

  // --- Event Delegation ---
  root.addEventListener('click', async (ev) => {
    const target = ev.target.closest('[data-action]');
    if (!target) return;
    const act = target.dataset.action;

    if (act === 'close-modal-bg') {
      if (ev.target === target) { state.modal = null; render(); }
      return;
    }
    if (act === 'close-modal') { state.modal = null; render(); return; }
    if (act === 'toggle-sidebar') { state.sidebarOpen = !state.sidebarOpen; render(); return; }
    if (act === 'toggle-sidebar-tab') {
      const tab = target.dataset.tab === 'skills' ? 'skills' : 'history';
      if (state.sidebarOpen && state.sidebarTab === tab) {
        state.sidebarOpen = false;
      } else {
        state.sidebarTab = tab;
        state.sidebarOpen = true;
      }
      render(); return;
    }
    if (act === 'set-sidebar-tab') {
      state.sidebarTab = target.dataset.tab === 'skills' ? 'skills' : 'history';
      render(); return;
    }
    if (act === 'close-sidebar') { state.sidebarOpen = false; render(); return; }
    if (act === 'set-skill-cat') { state.skillCatFilter = target.dataset.cat || 'ALL'; render(); return; }
    if (act === 'close-drawer') {
      try { if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'ASKNS_CLOSE_DRAWER' }, window.location.origin); } catch (_) {}
      return;
    }
    if (act === 'expand-workbench') {
      const targetUrl = BOOT.workbenchUrl || '/workbench';
      try { window.open(targetUrl, '_blank', 'noopener'); } catch (_) {}
      return;
    }
    if (act === 'new-chat') {
      state.activeSessionId = null; state.activeSession = null; state.messages = [];
      state.canvasOpen = false; state.activeCanvasMsgId = null; state.sidebarOpen = false;
      render(); return;
    }
    if (act === 'open-session') {
      if (ev.target.closest('[data-action="pin-session"],[data-action="del-session"]')) return;
      await openSession(target.dataset.id); return;
    }
    if (act === 'pin-session') {
      ev.stopPropagation();
      const id = target.dataset.id;
      const pin = target.dataset.pin === '1';
      await apiCall('session_update', { sessionId: id, is_pinned: pin });
      const sl = await apiCall('session_list', { search: state.sessionSearch });
      if (sl.ok) state.sessions = sl.data.sessions || [];
      render(); return;
    }
    if (act === 'del-session') {
      ev.stopPropagation();
      const id = target.dataset.id;
      await apiCall('session_delete', { sessionId: id });
      if (String(state.activeSessionId) === String(id)) {
        state.activeSessionId = null; state.activeSession = null; state.messages = []; state.canvasOpen = false;
      }
      state.sessions = state.sessions.filter((s) => String(s.id) !== String(id));
      render(); return;
    }
    if (act === 'use-skill') {
      state.selectedSkillCode = target.dataset.code || '';
      const hint = target.dataset.hint || '';
      state.sidebarOpen = false;
      if (hint) await sendMessage(hint, state.selectedSkillCode);
      else render();
      return;
    }
    if (act === 'clear-skill') { state.selectedSkillCode = ''; render(); return; }
    if (act === 'clear-att') { state.attachment = null; render(); return; }
    if (act === 'pick-file') { const fi = document.getElementById('ns-file-input'); if (fi) fi.click(); return; }
    if (act === 'send') { await sendMessage(); return; }
    if (act === 'quick-opt') { await sendMessage(target.dataset.text || ''); return; }
    if (act === 'copy-code') {
      try { await navigator.clipboard.writeText(target.dataset.code || ''); showToast(t('已复制代码', 'Copied')); } catch (_) {}
      return;
    }
    if (act === 'toggle-lang') {
      const next = isZh() ? 'en_US' : 'zh_CN';
      state.lang = next;
      state.userPref.language_override = next;
      await apiCall('user_pref_save', Object.assign({}, state.userPref, { language_override: next }));
      render(); return;
    }
    if (act === 'open-canvas') { state.activeCanvasMsgId = target.dataset.msg; state.canvasOpen = true; render(); return; }
    if (act === 'close-canvas') { state.canvasOpen = false; render(); return; }
    if (act === 'toggle-canvas') { state.canvasOpen = !state.canvasOpen; render(); return; }
    if (act === 'toggle-canvas-wide') {
      const shell = root.querySelector('.ns-shell');
      const wideW = Math.max(680, Math.round((window.innerWidth - 252) * 0.62));
      const nextW = state.canvasWidth >= wideW - 30 ? 520 : Math.min(1200, wideW);
      state.canvasWidth = nextW;
      saveWidth('askns_canvas_width_wb', nextW);
      if (shell) shell.style.setProperty('--canvas-width', `${nextW}px`);
      else render();
      return;
    }
    if (act === 'sort-canvas') {
      const k = target.dataset.key;
      if (state.canvasSort.key === k) state.canvasSort.dir = state.canvasSort.dir === 'asc' ? 'desc' : 'asc';
      else state.canvasSort = { key: k, dir: 'asc' };
      render(); return;
    }
    if (act === 'export-csv') { await exportActiveCanvasCsv(); return; }
    if (act === 'print-canvas') { window.print(); return; }
    if (act === 'confirm-pa') { await confirmPending(target.dataset.id); return; }
    if (act === 'reject-pa') { await rejectPending(target.dataset.id); return; }
    if (act === 'sdf-tab') { state.sdfTabs[target.dataset.msg] = Number(target.dataset.idx); render(); return; }
    if (act === 'download-sdf-zip') {
      const m = state.messages.find((x) => String(x.id) === String(target.dataset.msg));
      if (m && m.sdfPack && window.AskNsZip) {
        const fn = (m.sdfPack.title || 'ask-netsuite-sdf').replace(/[^\w\-]/g, '_') + '.zip';
        window.AskNsZip.downloadZip(fn, m.sdfPack.files || []);
        showToast(t('已生成并下载 ZIP', 'ZIP downloaded'));
      }
      return;
    }
    if (act === 'toggle-sdf-patch') {
      const mid = target.dataset.msg;
      state.sdfPatchOpen[mid] = !state.sdfPatchOpen[mid];
      render(); return;
    }
    if (act === 'run-sdf-patch') {
      const mid = target.dataset.msg;
      const xmlEl = document.getElementById(`sdf-patch-in-${mid}`);
      const xml = xmlEl ? xmlEl.value : '';
      state.sdfPatchXml[mid] = xml;
      const m = state.messages.find((x) => String(x.id) === String(mid));
      const patchSpec = (m && m.sdfPack && m.sdfPack.patchSpec) || { fieldUpdates: [] };
      const res = await apiCall('sdf_patch', { originalXml: xml, patchSpec });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Patch failed', true);
      state.sdfPatchResult[mid] = res.data;
      showToast(t('XML 安全补丁已生成', 'XML patch applied'));
      render(); return;
    }
    if (act === 'sidecar-deploy') {
      const m = state.messages.find((x) => String(x.id) === String(target.dataset.msg));
      if (!m || !m.sdfPack) return;
      const res = await apiCall('sidecar_trigger', { pack: m.sdfPack, mode: 'validate', sessionId: state.activeSessionId });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Sidecar blocked', true);
      if (res.data && res.data.pendingAction) {
        state.messages.push({ id: 'sc_' + Date.now(), role: 'ASSISTANT', content: t('已生成 Sandbox Sidecar 部署审批卡。', 'Sidecar deploy approval card created.'), pendingAction: res.data.pendingAction });
        render(); scrollChatBottom();
      }
      return;
    }
    if (act === 'open-prefs') { state.modal = 'prefs'; render(); return; }
    if (act === 'save-prefs') {
      const payload = {
        language_override: document.getElementById('pref-lang').value,
        default_effort: document.getElementById('pref-effort').value,
        custom_instructions: document.getElementById('pref-inst').value
      };
      const res = await apiCall('user_pref_save', payload);
      if (!res.ok) return showToast((res.error && res.error.message) || 'Save failed', true);
      state.userPref = res.data.userPref;
      state.selectedEffort = state.userPref.default_effort || 'AUTO';
      if (payload.language_override !== 'AUTO') state.lang = payload.language_override;
      state.modal = null;
      showToast(t('偏好设置已保存', 'Preferences saved'));
      render(); return;
    }
    if (act === 'open-admin') { await openAdminModal('providers'); return; }
    if (act === 'admin-tab') {
      state.adminTab = target.dataset.tab;
      render();
      if (state.adminTab === 'audit') await refreshAuditLogs();
      return;
    }
    if (act === 'adm-new-provider') {
      const sel = document.getElementById('adm-preset-sel');
      resetNewProvider(sel ? sel.value : 'deepseek'); return;
    }
    if (act === 'adm-edit-provider') {
      const p = ((state.adminData && state.adminData.providers) || []).find((x) => String(x.id) === String(target.dataset.id));
      state.editingProvider = p ? Object.assign({}, p, { api_key: '' }) : null;
      state.providerTestResult = null;
      render(); return;
    }
    if (act === 'adm-cancel-provider') { state.editingProvider = null; state.providerTestResult = null; render(); return; }
    if (act === 'adm-save-provider') {
      const payload = {
        id: state.editingProvider.id || undefined,
        name: document.getElementById('ep-name').value.trim(),
        provider_type: document.getElementById('ep-type').value,
        base_url: document.getElementById('ep-url').value.trim(),
        model_id: document.getElementById('ep-model').value.trim(),
        vision_model_id: document.getElementById('ep-vmodel').value.trim(),
        secret_script_id: document.getElementById('ep-secret').value.trim(),
        api_key: document.getElementById('ep-key') ? document.getElementById('ep-key').value.trim() : undefined,
        temperature: Number(document.getElementById('ep-temp').value || 0.2),
        max_tokens: Number(document.getElementById('ep-maxtok').value || 2000),
        notes: document.getElementById('ep-notes').value.trim(),
        supports_tools: document.getElementById('ep-tools').checked,
        supports_vision: document.getElementById('ep-vision').checked,
        supports_json_schema: document.getElementById('ep-json').checked,
        supports_rag: Boolean(document.getElementById('ep-rag') && document.getElementById('ep-rag').checked),
        is_active: document.getElementById('ep-active').checked
      };
      const res = await apiCall('admin_provider_save', payload);
      if (!res.ok) return showToast((res.error && res.error.message) || 'Save failed', true);
      state.editingProvider = null;
      showToast(t('模型配置已保存', 'Provider saved'));
      await refreshAdminData();
      await loadBootstrap(true);
      return;
    }
    if (act === 'adm-test-provider') {
      const payload = {
        id: state.editingProvider.id || undefined,
        provider_type: document.getElementById('ep-type').value,
        base_url: document.getElementById('ep-url').value.trim(),
        model_id: document.getElementById('ep-model').value.trim(),
        secret_script_id: document.getElementById('ep-secret').value.trim(),
        api_key: document.getElementById('ep-key') ? document.getElementById('ep-key').value.trim() : undefined
      };
      const res = await apiCall('admin_provider_test', payload);
      state.providerTestResult = res.ok ? res.data : { ok: false, error: res.error && res.error.message };
      render(); return;
    }
    if (act === 'adm-del-provider') {
      const res = await apiCall('admin_provider_delete', { id: target.dataset.id });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Delete failed', true);
      showToast(t('已删除模型配置', 'Provider deleted'));
      await refreshAdminData();
      await loadBootstrap(true);
      return;
    }
    if (act === 'adm-save-routing') {
      const res = await apiCall('admin_settings_save', {
        default_provider: document.getElementById('set-def').value,
        vision_provider: document.getElementById('set-vis').value,
        fallback_provider: document.getElementById('set-fb').value,
        ai_unit_warn_threshold: Number(document.getElementById('set-warn').value || 2000),
        gov_floor: Number(document.getElementById('set-gov').value || 200),
        max_tool_rounds: Number(document.getElementById('set-rounds').value || 3)
      });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Save failed', true);
      showToast(t('路由设置已保存', 'Routing saved'));
      await refreshAdminData(); return;
    }
    if (act === 'adm-toggle-trial') {
      const res = await apiCall('admin_settings_save', { allow_readonly_trial_all_roles: target.checked });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Failed', true);
      showToast(t('已更新未配置角色策略', 'Trial setting updated'));
      await refreshAdminData(); return;
    }
    if (act === 'adm-edit-policy') {
      state.editingPolicy = ((state.adminData && state.adminData.policies) || []).find((p) => String(p.id) === String(target.dataset.id)) || null;
      render(); return;
    }
    if (act === 'adm-save-policy') {
      const ep = state.editingPolicy;
      if (!ep) return;
      const res = await apiCall('admin_policy_save', {
        id: ep.id,
        role_id: ep.role_id,
        role_name: document.getElementById('pol-name').value.trim(),
        hourly_rate_limit: Number(document.getElementById('pol-rate').value || 60),
        skill_categories: document.getElementById('pol-cats').value.split(',').map((s) => s.trim()).filter(Boolean),
        can_access: document.getElementById('pol-access').checked,
        can_write_records: document.getElementById('pol-write').checked,
        can_save_search: document.getElementById('pol-search').checked,
        can_admin_studio: document.getElementById('pol-admin').checked,
        can_upload_files: document.getElementById('pol-upload').checked
      });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Save failed', true);
      state.editingPolicy = null;
      showToast(t('角色策略已保存', 'Role policy saved'));
      await refreshAdminData(); return;
    }
    if (act === 'adm-new-kb') { state.editingKb = { title: '', category: 'SOP', file_id: '', summary: '', role_scope: [] }; render(); return; }
    if (act === 'adm-save-kb') {
      const res = await apiCall('kb_save', {
        title: document.getElementById('kb-title').value.trim(),
        category: document.getElementById('kb-cat').value.trim(),
        file_id: document.getElementById('kb-file').value.trim(),
        summary: document.getElementById('kb-sum').value.trim(),
        role_scope: document.getElementById('kb-roles').value.split(',').map((s) => s.trim()).filter(Boolean),
        is_active: true
      });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Save failed', true);
      state.editingKb = null;
      showToast(t('知识库文档已保存', 'KB doc saved'));
      await refreshAdminData(); return;
    }
    if (act === 'adm-del-kb') {
      await apiCall('kb_delete', { id: target.dataset.id });
      showToast(t('已删除知识库文档', 'KB doc deleted'));
      await refreshAdminData(); return;
    }
    if (act === 'adm-init-defaults') {
      const res = await apiCall('admin_init');
      if (!res.ok) return showToast((res.error && res.error.message) || 'Init failed', true);
      showToast(t('默认配置初始化完成', 'Defaults initialized'));
      await loadBootstrap(true);
      if (state.modal === 'admin') await refreshAdminData();
      return;
    }
    if (act === 'adm-save-ext') {
      const res = await apiCall('admin_settings_save', {
        drawer_enabled: document.getElementById('ext-drawer').checked,
        drawer_record_types: document.getElementById('ext-recs').value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
        sidecar_url: document.getElementById('ext-sc-url').value.trim(),
        sidecar_secret_id: document.getElementById('ext-sc-sec').value.trim()
      });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Save failed', true);
      showToast(t('扩展设置已保存', 'Extension settings saved'));
      await refreshAdminData(); return;
    }
    if (act === 'adm-save-skill') {
      const res = await apiCall('skill_save', {
        name: document.getElementById('sk-name').value.trim(),
        category: document.getElementById('sk-cat').value,
        prompt_hint: document.getElementById('sk-hint').value.trim(),
        instructions: document.getElementById('sk-inst').value.trim()
      });
      if (!res.ok) return showToast((res.error && res.error.message) || 'Save failed', true);
      showToast(t('自定义 Skill 已保存', 'Skill saved'));
      await loadBootstrap(true); return;
    }
    if (act === 'adm-refresh-audit') {
      state.adminAuditFilter = document.getElementById('adm-audit-filter').value;
      await refreshAuditLogs(); return;
    }
  });

  root.addEventListener('input', (ev) => {
    if (ev.target.id === 'ns-input') state.draftText = ev.target.value;
    if (ev.target.id === 'ns-sess-search') {
      state.sessionSearch = ev.target.value;
      clearTimeout(root._searchTimer);
      root._searchTimer = setTimeout(async () => {
        const sl = await apiCall('session_list', { search: state.sessionSearch });
        if (sl.ok) { state.sessions = sl.data.sessions || []; render(); const el = document.getElementById('ns-sess-search'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
      }, 220);
    }
  });

  root.addEventListener('change', (ev) => {
    if (ev.target.id === 'ns-provider-sel') {
      state.selectedProviderId = ev.target.value;
      try { if (window.localStorage) window.localStorage.setItem('askns_selected_provider_id', String(ev.target.value || '')); } catch (_) {}
      render();
      return;
    }
    if (ev.target.id === 'ns-effort-sel') { state.selectedEffort = ev.target.value; return; }
    if (ev.target.id === 'ns-canvas-ver') { state.activeCanvasMsgId = ev.target.value; state.canvasSort = { key: null, dir: 'asc' }; render(); return; }
    if (ev.target.id === 'adm-preset-sel' && ev.target.value) { resetNewProvider(ev.target.value); return; }
    if (ev.target.id === 'ns-file-input' && ev.target.files && ev.target.files[0]) {
      const f = ev.target.files[0];
      const isImg = /^image\//.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name);
      if (isImg && f.size > 2 * 1024 * 1024) { showToast(t('图片超过 2MB 上限', 'Image exceeds 2MB limit'), true); return; }
      if (!isImg && !/\.pdf$/i.test(f.name) && f.size > 200 * 1024) { showToast(t('文本文件超过 200KB 上限', 'Text file exceeds 200KB limit'), true); return; }
      const reader = new FileReader();
      reader.onload = () => {
        if (isImg) state.attachment = { name: f.name, mimeType: f.type || 'image/png', base64: String(reader.result || '') };
        else if (/\.pdf$/i.test(f.name)) state.attachment = { name: f.name, mimeType: 'application/pdf' };
        else state.attachment = { name: f.name, mimeType: f.type || 'text/plain', content: String(reader.result || '') };
        render();
      };
      if (isImg) reader.readAsDataURL(f);
      else reader.readAsText(f);
    }
  });

  root.addEventListener('keydown', (ev) => {
    if (ev.target.id === 'ns-input' && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      sendMessage();
    }
  });

  // --- Draggable Chat / Canvas Splitter (pointer drag + double-click reset) ---
  root.addEventListener('pointerdown', (ev) => {
    const splitter = ev.target.closest('#ns-canvas-splitter');
    if (!splitter) return;
    ev.preventDefault();
    const shell = root.querySelector('.ns-shell');
    if (!shell) return;
    const isDrawer = BOOT.mode === 'drawer';
    const rightEl = isDrawer ? root.querySelector('.ns-main') : root.querySelector('.ns-canvas-pane');
    if (!rightEl) return;
    const shellW = shell.getBoundingClientRect().width;
    const startX = ev.clientX;
    const startRightW = rightEl.getBoundingClientRect().width;
    document.body.classList.add('ns-resizing');
    splitter.classList.add('dragging');

    const onMove = (e) => {
      const dx = e.clientX - startX;
      if (isDrawer) {
        const minW = 320;
        const maxW = Math.max(360, Math.floor(shellW - 340));
        const nextW = Math.max(minW, Math.min(maxW, Math.round(startRightW - dx)));
        state.drawerChatWidth = nextW;
        shell.style.setProperty('--drawer-chat-width', `${nextW}px`);
      } else {
        const minW = 340;
        const maxW = Math.max(420, Math.floor(shellW - 252 - 300));
        const nextW = Math.max(minW, Math.min(maxW, Math.round(startRightW - dx)));
        state.canvasWidth = nextW;
        shell.style.setProperty('--canvas-width', `${nextW}px`);
      }
    };

    const onUp = () => {
      document.body.classList.remove('ns-resizing');
      splitter.classList.remove('dragging');
      if (isDrawer) saveWidth('askns_drawer_chat_width', state.drawerChatWidth);
      else saveWidth('askns_canvas_width_wb', state.canvasWidth);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  root.addEventListener('dblclick', (ev) => {
    const splitter = ev.target.closest('#ns-canvas-splitter');
    if (!splitter) return;
    const shell = root.querySelector('.ns-shell');
    if (BOOT.mode === 'drawer') {
      state.drawerChatWidth = 400;
      clearSavedWidth('askns_drawer_chat_width');
      if (shell) shell.style.setProperty('--drawer-chat-width', '400px');
    } else {
      state.canvasWidth = 520;
      clearSavedWidth('askns_canvas_width_wb');
      if (shell) shell.style.setProperty('--canvas-width', '520px');
    }
    showToast(t('已重置画布宽度', 'Canvas width reset'));
  });

  // --- Iframe postMessage Bridge (Scheme A Drawer & Scheme B Chrome Extension) ---
  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin) return;
    const d = ev.data || {};
    if (d.type === 'ASKNS_SET_CONTEXT' && d.context) {
      state.context = Object.assign({}, state.context, d.context);
      render();
    } else if (d.type === 'ASKNS_OPEN_PROMPT') {
      if (d.context) state.context = Object.assign({}, state.context, d.context);
      if (d.prompt) sendMessage(d.prompt);
    }
  });

  if (window.parent && window.parent !== window) {
    try { window.parent.postMessage({ type: 'ASKNS_READY' }, window.location.origin); } catch (_) {}
  }

  window.AskNsApp = { state, reload: () => loadBootstrap(false) };
  render();
  loadBootstrap(false);
})();
