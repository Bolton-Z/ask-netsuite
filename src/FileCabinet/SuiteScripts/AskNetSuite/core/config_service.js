/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', 'N/search', 'N/runtime', 'N/cache', 'N/log'], (record, search, runtime, cache, log) => {
  const REC = {
    SETTINGS: 'customrecord_askns_settings',
    LLM_CONFIG: 'customrecord_askns_llm_config',
    ROLE_POLICY: 'customrecord_askns_role_policy',
    USER_PREF: 'customrecord_askns_user_pref'
  };

  function isLocalSimulator() {
    return String(runtime.accountId || '') === 'TSTDRV_LOCAL_SIM';
  }

  function isAdminUser(user) {
    if (!user) return false;
    if (user.isAdmin === true) return true;
    const roleNum = Number(user.role);
    if (roleNum === 3) return true;
    const rid = String(user.roleId || '').toLowerCase();
    return rid === 'administrator' || rid === 'admin';
  }

  function maskSecret(str) {
    const s = String(str || '').trim();
    if (!s) return '';
    if (s.length <= 8) return '****';
    return `${s.slice(0, 4)}****${s.slice(-4)}`;
  }

  function isPrivateOrLoopbackHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.local') || h === '::1' || h === '0.0.0.0') return true;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
  }

  function validateExternalUrl(rawUrl, isSim) {
    const s = String(rawUrl || '').trim();
    if (!s) return { ok: false, error: 'URL is required' };
    const m = s.match(/^([a-z][a-z0-9+.-]*):\/\/([^/:?#]+)/i);
    if (!m) return { ok: false, error: 'Malformed URL' };
    const proto = m[1].toLowerCase();
    const host = m[2].toLowerCase();
    if (proto !== 'https') {
      if (!(isSim && proto === 'http' && (host === 'localhost' || host === '127.0.0.1'))) {
        return { ok: false, code: 'INVALID_URL_PROTOCOL', error: 'External LLM endpoints must use HTTPS' };
      }
    }
    if (!isSim && isPrivateOrLoopbackHost(host)) {
      return { ok: false, code: 'INVALID_URL_PRIVATE', error: 'Private or loopback addresses are blocked outside simulator' };
    }
    return { ok: true, url: s, host };
  }

  function safeJsonParse(str, fallback) {
    if (!str) return fallback;
    try { return JSON.parse(str); } catch (_) { return fallback; }
  }

  function searchAll(type, columns) {
    const colNames = (columns || []).map((c) => (typeof c === 'string' ? c : c.name));
    const searchCols = colNames.map((n) => (search.createColumn ? search.createColumn({ name: n }) : n));
    const rows = [];
    try {
      const s = search.create({ type, filters: [], columns: searchCols });
      s.run().each((r) => {
        const obj = { id: Number(r.id) || r.id };
        for (let i = 0; i < colNames.length; i++) {
          const name = colNames[i];
          obj[name] = r.getValue(searchCols[i]);
        }
        rows.push(obj);
        return rows.length < 500;
      });
    } catch (e) {
      log.debug('searchAll skipped', { type, error: e.message });
    }
    return rows;
  }

  function getSettings() {
    const rows = searchAll(REC.SETTINGS, [
      'custrecord_askns_set_def_prov',
      'custrecord_askns_set_vis_prov',
      'custrecord_askns_set_fb_prov',
      'custrecord_askns_set_warn_ai',
      'custrecord_askns_set_gov_floor',
      'custrecord_askns_set_max_rounds',
      'custrecord_askns_set_drawer_en',
      'custrecord_askns_set_drawer_recs',
      'custrecord_askns_set_trial_ro',
      'custrecord_askns_set_sidecar_url',
      'custrecord_askns_set_sidecar_sec',
      'custrecord_askns_set_sidecar_sbx'
    ]);
    if (!rows.length) {
      return {
        id: null,
        default_provider: '',
        vision_provider: '',
        fallback_provider: '',
        ai_unit_warn_threshold: 2000,
        gov_floor: 200,
        max_tool_rounds: 3,
        drawer_enabled: true,
        drawer_record_types: [],
        allow_readonly_trial_all_roles: false,
        sidecar_url: '',
        sidecar_secret_id: '',
        sidecar_sandbox_only: true
      };
    }
    const r = rows[0];
    return {
      id: r.id,
      default_provider: r.custrecord_askns_set_def_prov || '',
      vision_provider: r.custrecord_askns_set_vis_prov || '',
      fallback_provider: r.custrecord_askns_set_fb_prov || '',
      ai_unit_warn_threshold: Number(r.custrecord_askns_set_warn_ai || 2000),
      gov_floor: Number(r.custrecord_askns_set_gov_floor || 200),
      max_tool_rounds: Number(r.custrecord_askns_set_max_rounds || 3),
      drawer_enabled: r.custrecord_askns_set_drawer_en !== false && r.custrecord_askns_set_drawer_en !== 'F',
      drawer_record_types: safeJsonParse(r.custrecord_askns_set_drawer_recs, []),
      allow_readonly_trial_all_roles: r.custrecord_askns_set_trial_ro === true || r.custrecord_askns_set_trial_ro === 'T',
      sidecar_url: r.custrecord_askns_set_sidecar_url || '',
      sidecar_secret_id: r.custrecord_askns_set_sidecar_sec || '',
      sidecar_sandbox_only: r.custrecord_askns_set_sidecar_sbx !== false && r.custrecord_askns_set_sidecar_sbx !== 'F'
    };
  }

  function saveSettings(payload, currentUser) {
    if (!isAdminUser(currentUser)) {
      const err = new Error('Administrator permission required');
      err.code = 'FORBIDDEN';
      throw err;
    }
    const existing = getSettings();
    if (payload.sidecar_url) {
      const urlCheck = validateExternalUrl(payload.sidecar_url, isLocalSimulator());
      if (!urlCheck.ok) {
        const err = new Error(urlCheck.error);
        err.code = urlCheck.code || 'INVALID_URL';
        throw err;
      }
    }
    const rec = existing.id
      ? record.load({ type: REC.SETTINGS, id: existing.id })
      : record.create({ type: REC.SETTINGS });
    const fields = {
      name: 'Ask NetSuite Global Settings',
      custrecord_askns_set_def_prov: payload.default_provider !== undefined ? String(payload.default_provider || '') : existing.default_provider,
      custrecord_askns_set_vis_prov: payload.vision_provider !== undefined ? String(payload.vision_provider || '') : existing.vision_provider,
      custrecord_askns_set_fb_prov: payload.fallback_provider !== undefined ? String(payload.fallback_provider || '') : existing.fallback_provider,
      custrecord_askns_set_warn_ai: payload.ai_unit_warn_threshold !== undefined ? Number(payload.ai_unit_warn_threshold) : existing.ai_unit_warn_threshold,
      custrecord_askns_set_gov_floor: payload.gov_floor !== undefined ? Math.max(100, Number(payload.gov_floor)) : existing.gov_floor,
      custrecord_askns_set_max_rounds: payload.max_tool_rounds !== undefined ? Math.min(8, Math.max(1, Number(payload.max_tool_rounds))) : existing.max_tool_rounds,
      custrecord_askns_set_drawer_en: payload.drawer_enabled !== undefined ? Boolean(payload.drawer_enabled) : existing.drawer_enabled,
      custrecord_askns_set_drawer_recs: JSON.stringify(Array.isArray(payload.drawer_record_types) ? payload.drawer_record_types : existing.drawer_record_types),
      custrecord_askns_set_trial_ro: payload.allow_readonly_trial_all_roles !== undefined ? Boolean(payload.allow_readonly_trial_all_roles) : existing.allow_readonly_trial_all_roles,
      custrecord_askns_set_sidecar_url: payload.sidecar_url !== undefined ? String(payload.sidecar_url || '') : existing.sidecar_url,
      custrecord_askns_set_sidecar_sec: payload.sidecar_secret_id !== undefined ? String(payload.sidecar_secret_id || '') : existing.sidecar_secret_id,
      // Always enforce Sandbox-only guard by policy
      custrecord_askns_set_sidecar_sbx: true
    };
    for (const [k, v] of Object.entries(fields)) rec.setValue({ fieldId: k, value: v });
    rec.save();
    return getSettings();
  }

  function mapProviderRow(r, includeServerSecret) {
    const rawKey = r.custrecord_askns_llm_sim_key || '';
    const secId = r.custrecord_askns_llm_secret_id || '';
    const out = {
      id: String(r.id),
      name: r.name || '',
      provider_type: r.custrecord_askns_llm_type || 'NS_LLM',
      base_url: r.custrecord_askns_llm_base_url || '',
      model_id: r.custrecord_askns_llm_model_id || '',
      vision_model_id: r.custrecord_askns_llm_vis_model || '',
      secret_script_id: secId,
      custom_headers: safeJsonParse(r.custrecord_askns_llm_headers, {}),
      temperature: r.custrecord_askns_llm_temp !== null && r.custrecord_askns_llm_temp !== undefined ? Number(r.custrecord_askns_llm_temp) : 0.2,
      max_tokens: Number(r.custrecord_askns_llm_max_tok || 2000),
      timeout_ms: Number(r.custrecord_askns_llm_timeout || 30000),
      supports_tools: r.custrecord_askns_llm_tools !== false && r.custrecord_askns_llm_tools !== 'F',
      supports_vision: r.custrecord_askns_llm_vision === true || r.custrecord_askns_llm_vision === 'T',
      supports_json_schema: r.custrecord_askns_llm_json !== false && r.custrecord_askns_llm_json !== 'F',
      supports_rag: r.custrecord_askns_llm_rag === true || r.custrecord_askns_llm_rag === 'T',
      is_active: r.custrecord_askns_llm_active !== false && r.custrecord_askns_llm_active !== 'F',
      notes: r.custrecord_askns_llm_notes || '',
      hasKey: Boolean(secId || rawKey),
      maskedKey: secId ? `${secId} (API Secret)` : (rawKey ? maskSecret(rawKey) : '')
    };
    if (includeServerSecret && isLocalSimulator()) {
      out._simulatorRawApiKey = rawKey;
    }
    return out;
  }

  const LLM_COLS = [
    'name',
    'custrecord_askns_llm_type',
    'custrecord_askns_llm_base_url',
    'custrecord_askns_llm_model_id',
    'custrecord_askns_llm_vis_model',
    'custrecord_askns_llm_secret_id',
    'custrecord_askns_llm_sim_key',
    'custrecord_askns_llm_headers',
    'custrecord_askns_llm_temp',
    'custrecord_askns_llm_max_tok',
    'custrecord_askns_llm_timeout',
    'custrecord_askns_llm_tools',
    'custrecord_askns_llm_vision',
    'custrecord_askns_llm_json',
    'custrecord_askns_llm_rag',
    'custrecord_askns_llm_active',
    'custrecord_askns_llm_notes'
  ];

  function listProviders({ includeServerSecret = false } = {}) {
    const rows = searchAll(REC.LLM_CONFIG, LLM_COLS);
    return rows.map((r) => mapProviderRow(r, includeServerSecret));
  }

  function getProviderById(id, { includeServerSecret = false } = {}) {
    if (!id) return null;
    const all = listProviders({ includeServerSecret });
    return all.find((p) => String(p.id) === String(id)) || null;
  }

  function saveProvider(payload, currentUser) {
    if (!isAdminUser(currentUser)) {
      const err = new Error('Administrator permission required');
      err.code = 'FORBIDDEN';
      throw err;
    }
    const pType = String(payload.provider_type || 'OPENAI_COMPATIBLE').toUpperCase();
    const isSim = isLocalSimulator();
    const rawKeyInput = String(payload.api_key || '').trim();
    const secretId = String(payload.secret_script_id || '').trim();

    if (pType !== 'NS_LLM') {
      const urlCheck = validateExternalUrl(payload.base_url, isSim);
      if (!urlCheck.ok) {
        const err = new Error(urlCheck.error);
        err.code = urlCheck.code || 'INVALID_URL';
        throw err;
      }
      if (!isSim) {
        if (rawKeyInput) {
          const err = new Error('Raw API keys are disallowed in production NetSuite; use custsecret_* API Secret ID.');
          err.code = 'RAW_KEY_NOT_ALLOWED';
          throw err;
        }
        if (!secretId || !secretId.startsWith('custsecret_')) {
          const err = new Error('secret_script_id starting with custsecret_ is required in NetSuite.');
          err.code = 'SECRET_ID_REQUIRED';
          throw err;
        }
      } else if (secretId && !secretId.startsWith('custsecret_')) {
        const err = new Error('secret_script_id must start with custsecret_');
        err.code = 'INVALID_SECRET_ID';
        throw err;
      }
    }

    const rec = payload.id
      ? record.load({ type: REC.LLM_CONFIG, id: payload.id })
      : record.create({ type: REC.LLM_CONFIG });

    rec.setValue({ fieldId: 'name', value: String(payload.name || `${pType} Profile`) });
    rec.setValue({ fieldId: 'custrecord_askns_llm_type', value: pType });
    rec.setValue({ fieldId: 'custrecord_askns_llm_base_url', value: String(payload.base_url || '') });
    rec.setValue({ fieldId: 'custrecord_askns_llm_model_id', value: String(payload.model_id || '') });
    rec.setValue({ fieldId: 'custrecord_askns_llm_vis_model', value: String(payload.vision_model_id || '') });
    rec.setValue({ fieldId: 'custrecord_askns_llm_secret_id', value: secretId });
    if (isSim && rawKeyInput) {
      rec.setValue({ fieldId: 'custrecord_askns_llm_sim_key', value: rawKeyInput });
    }
    rec.setValue({ fieldId: 'custrecord_askns_llm_headers', value: JSON.stringify(payload.custom_headers || {}) });
    rec.setValue({ fieldId: 'custrecord_askns_llm_temp', value: payload.temperature !== undefined ? Number(payload.temperature) : 0.2 });
    rec.setValue({ fieldId: 'custrecord_askns_llm_max_tok', value: Number(payload.max_tokens || 2000) });
    rec.setValue({ fieldId: 'custrecord_askns_llm_timeout', value: Number(payload.timeout_ms || 30000) });
    rec.setValue({ fieldId: 'custrecord_askns_llm_tools', value: payload.supports_tools !== false });
    rec.setValue({ fieldId: 'custrecord_askns_llm_vision', value: Boolean(payload.supports_vision) });
    rec.setValue({ fieldId: 'custrecord_askns_llm_json', value: payload.supports_json_schema !== false });
    rec.setValue({ fieldId: 'custrecord_askns_llm_rag', value: Boolean(payload.supports_rag) });
    rec.setValue({ fieldId: 'custrecord_askns_llm_active', value: payload.is_active !== false });
    rec.setValue({ fieldId: 'custrecord_askns_llm_notes', value: String(payload.notes || '') });
    const id = rec.save();
    // Always return sanitized view without raw key
    return getProviderById(id, { includeServerSecret: false });
  }

  function deleteProvider(id, currentUser) {
    if (!isAdminUser(currentUser)) {
      const err = new Error('Administrator permission required');
      err.code = 'FORBIDDEN';
      throw err;
    }
    record.delete({ type: REC.LLM_CONFIG, id });
    return { deleted: true, id: String(id) };
  }

  const POLICY_COLS = [
    'custrecord_askns_pol_role_id',
    'custrecord_askns_pol_role_name',
    'custrecord_askns_pol_access',
    'custrecord_askns_pol_write',
    'custrecord_askns_pol_search',
    'custrecord_askns_pol_admin',
    'custrecord_askns_pol_upload',
    'custrecord_askns_pol_rate',
    'custrecord_askns_pol_skills',
    'custrecord_askns_pol_providers'
  ];

  function mapPolicyRow(r) {
    return {
      id: String(r.id),
      role_id: String(r.custrecord_askns_pol_role_id || ''),
      role_name: String(r.custrecord_askns_pol_role_name || ''),
      can_access: r.custrecord_askns_pol_access === true || r.custrecord_askns_pol_access === 'T',
      can_write_records: r.custrecord_askns_pol_write === true || r.custrecord_askns_pol_write === 'T',
      can_save_search: r.custrecord_askns_pol_search === true || r.custrecord_askns_pol_search === 'T',
      can_admin_studio: r.custrecord_askns_pol_admin === true || r.custrecord_askns_pol_admin === 'T',
      can_upload_files: r.custrecord_askns_pol_upload === true || r.custrecord_askns_pol_upload === 'T',
      hourly_rate_limit: Number(r.custrecord_askns_pol_rate || 60),
      skill_categories: safeJsonParse(r.custrecord_askns_pol_skills, []),
      allowed_provider_ids: safeJsonParse(r.custrecord_askns_pol_providers, [])
    };
  }

  function listRolePolicies() {
    return searchAll(REC.ROLE_POLICY, POLICY_COLS).map(mapPolicyRow);
  }

  function saveRolePolicy(payload, currentUser) {
    if (!isAdminUser(currentUser)) {
      const err = new Error('Administrator permission required');
      err.code = 'FORBIDDEN';
      throw err;
    }
    const existing = listRolePolicies().find((p) => (payload.id && p.id === String(payload.id)) || p.role_id === String(payload.role_id || ''));
    const rec = existing
      ? record.load({ type: REC.ROLE_POLICY, id: existing.id })
      : record.create({ type: REC.ROLE_POLICY });
    rec.setValue({ fieldId: 'name', value: String(payload.role_name || payload.role_id) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_role_id', value: String(payload.role_id || existing?.role_id || '') });
    rec.setValue({ fieldId: 'custrecord_askns_pol_role_name', value: String(payload.role_name || existing?.role_name || '') });
    rec.setValue({ fieldId: 'custrecord_askns_pol_access', value: Boolean(payload.can_access) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_write', value: Boolean(payload.can_write_records) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_search', value: Boolean(payload.can_save_search) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_admin', value: Boolean(payload.can_admin_studio) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_upload', value: Boolean(payload.can_upload_files) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_rate', value: Math.max(1, Number(payload.hourly_rate_limit || 60)) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_skills', value: JSON.stringify(Array.isArray(payload.skill_categories) ? payload.skill_categories : []) });
    rec.setValue({ fieldId: 'custrecord_askns_pol_providers', value: JSON.stringify(Array.isArray(payload.allowed_provider_ids) ? payload.allowed_provider_ids : []) });
    const id = rec.save();
    return listRolePolicies().find((p) => p.id === String(id));
  }

  function getEffectiveRolePolicy(currentUser) {
    if (isAdminUser(currentUser)) {
      return {
        role_id: String(currentUser.roleId || currentUser.role || 'administrator'),
        role_name: String(currentUser.roleName || 'Administrator'),
        can_access: true,
        can_write_records: true,
        can_save_search: true,
        can_admin_studio: true,
        can_upload_files: true,
        hourly_rate_limit: 500,
        skill_categories: ['FINANCE', 'SALES', 'WAREHOUSE', 'ADMIN', 'CUSTOM'],
        allowed_provider_ids: []
      };
    }
    const policies = listRolePolicies();
    const roleIdStr = String(currentUser.roleId || '').toLowerCase();
    const roleNumStr = String(currentUser.role || '');
    const matched = policies.find((p) => p.role_id.toLowerCase() === roleIdStr || p.role_id === roleNumStr);
    if (matched) return matched;

    const settings = getSettings();
    if (settings.allow_readonly_trial_all_roles) {
      return {
        role_id: roleIdStr || roleNumStr,
        role_name: String(currentUser.roleName || 'Trial Read-Only'),
        can_access: true,
        can_write_records: false,
        can_save_search: false,
        can_admin_studio: false,
        can_upload_files: false,
        hourly_rate_limit: 30,
        skill_categories: ['FINANCE', 'SALES', 'WAREHOUSE'],
        allowed_provider_ids: []
      };
    }
    // Fail-closed default
    return {
      role_id: roleIdStr || roleNumStr,
      role_name: String(currentUser.roleName || 'Unconfigured Role'),
      can_access: false,
      can_write_records: false,
      can_save_search: false,
      can_admin_studio: false,
      can_upload_files: false,
      hourly_rate_limit: 0,
      skill_categories: [],
      allowed_provider_ids: []
    };
  }

  function checkRateLimit(userId, limitPerHour) {
    const max = Number(limitPerHour || 60);
    if (max <= 0) return { allowed: false, count: 0, limit: 0 };
    const nowHour = Math.floor(Date.now() / 3600000);
    const key = `rl_${userId}_${nowHour}`;
    const c = cache.getCache({ name: 'ASKNS_RATELIMIT', scope: cache.Scope.PROTECTED });
    const raw = c.get({ key });
    const count = raw ? Number(raw) : 0;
    if (count >= max) return { allowed: false, count, limit: max };
    c.put({ key, value: String(count + 1), ttl: 3600 });
    return { allowed: true, count: count + 1, limit: max };
  }

  function getUserPref(userId, roleId) {
    const rows = searchAll(REC.USER_PREF, [
      'custrecord_askns_pref_user',
      'custrecord_askns_pref_role',
      'custrecord_askns_pref_inst',
      'custrecord_askns_pref_lang',
      'custrecord_askns_pref_effort'
    ]);
    const matched = rows.find((r) => String(r.custrecord_askns_pref_user) === String(userId) && String(r.custrecord_askns_pref_role) === String(roleId));
    if (!matched) {
      return { id: null, owner_user: String(userId), owner_role: String(roleId), custom_instructions: '', language_override: 'AUTO', default_effort: 'AUTO' };
    }
    return {
      id: String(matched.id),
      owner_user: String(matched.custrecord_askns_pref_user),
      owner_role: String(matched.custrecord_askns_pref_role),
      custom_instructions: String(matched.custrecord_askns_pref_inst || ''),
      language_override: String(matched.custrecord_askns_pref_lang || 'AUTO'),
      default_effort: String(matched.custrecord_askns_pref_effort || 'AUTO')
    };
  }

  function saveUserPref(userId, roleId, payload) {
    const inst = String(payload.custom_instructions || '');
    if (inst.length > 4000) {
      const err = new Error('Custom instructions cannot exceed 4,000 characters');
      err.code = 'INSTRUCTIONS_TOO_LONG';
      throw err;
    }
    const existing = getUserPref(userId, roleId);
    const rec = existing.id
      ? record.load({ type: REC.USER_PREF, id: existing.id })
      : record.create({ type: REC.USER_PREF });
    rec.setValue({ fieldId: 'name', value: `pref_${userId}_${roleId}` });
    rec.setValue({ fieldId: 'custrecord_askns_pref_user', value: String(userId) });
    rec.setValue({ fieldId: 'custrecord_askns_pref_role', value: String(roleId) });
    rec.setValue({ fieldId: 'custrecord_askns_pref_inst', value: inst });
    rec.setValue({ fieldId: 'custrecord_askns_pref_lang', value: ['AUTO', 'zh_CN', 'en_US'].includes(payload.language_override) ? payload.language_override : 'AUTO' });
    rec.setValue({ fieldId: 'custrecord_askns_pref_effort', value: ['AUTO', 'LOW', 'MEDIUM', 'HIGH'].includes(payload.default_effort) ? payload.default_effort : 'AUTO' });
    rec.save();
    return getUserPref(userId, roleId);
  }

  const NS_LLM_DEFAULT_MODELS = [
    {
      name: 'NetSuite 原生 N/llm (Cohere Command A)',
      provider_type: 'NS_LLM',
      base_url: '',
      model_id: 'cohere.command-a-03-2025',
      vision_model_id: 'cohere.command-a-vision',
      temperature: 0.2,
      max_tokens: 2000,
      supports_tools: true,
      supports_vision: false,
      supports_json_schema: true,
      supports_rag: true,
      is_active: true,
      notes: '默认 OCI 托管模型（支持 RAG 引用、JSON Schema 与 Tool Calling，256K 上下文 / 4K 输出）'
    },
    {
      name: 'NetSuite 原生 N/llm (OpenAI GPT-OSS 120B)',
      provider_type: 'NS_LLM',
      base_url: '',
      model_id: 'openai.gpt-oss-120b',
      vision_model_id: 'cohere.command-a-vision',
      temperature: 0.2,
      max_tokens: 4000,
      supports_tools: true,
      supports_vision: false,
      supports_json_schema: true,
      supports_rag: false,
      is_active: true,
      notes: 'OpenAI Apache 2.0 开源权重推理模型（OCI 托管，128K 上下文 / 16K 输出，支持 LOW/MEDIUM/HIGH 推理强度）'
    },
    {
      name: 'NetSuite 原生 N/llm (Google Gemini 3.8 Flash)',
      provider_type: 'NS_LLM',
      base_url: '',
      model_id: 'google.gemini-3.8-flash',
      vision_model_id: 'cohere.command-a-vision',
      temperature: 0.2,
      max_tokens: 2000,
      supports_tools: true,
      supports_vision: false,
      supports_json_schema: true,
      supports_rag: false,
      is_active: true,
      notes: 'Google Gemini 3.8 Flash（OCI 托管，响应快，适合日常对话与业务查询）'
    },
    {
      name: 'NetSuite 原生 N/llm (Google Gemini 3.1 Flash Lite)',
      provider_type: 'NS_LLM',
      base_url: '',
      model_id: 'google.gemini-3.1-flash-lite',
      vision_model_id: 'cohere.command-a-vision',
      temperature: 0.2,
      max_tokens: 2000,
      supports_tools: true,
      supports_vision: false,
      supports_json_schema: true,
      supports_rag: false,
      is_active: true,
      notes: 'Google Gemini 3.1 Flash Lite（OCI 托管，轻量高速、适合简单问答与摘要）'
    },
    {
      name: 'NetSuite 原生 Vision (Cohere Command A Vision)',
      provider_type: 'NS_LLM',
      base_url: '',
      model_id: 'cohere.command-a-vision',
      vision_model_id: 'cohere.command-a-vision',
      temperature: 0.2,
      max_tokens: 2000,
      supports_tools: false,
      supports_vision: true,
      supports_json_schema: false,
      supports_rag: false,
      is_active: true,
      notes: '专用于图片/单据截图解析（不支持工具调用；使用其他主模型上传图片时也会自动通过它做两步识图）'
    }
  ];

  function ensureBuiltinNsProviders(availableModels, existingProviders) {
    const adminUser = { isAdmin: true, role: 3 };
    const catalog = Array.isArray(availableModels) && availableModels.length ? availableModels : NS_LLM_DEFAULT_MODELS;
    const current = Array.isArray(existingProviders) ? existingProviders : listProviders();
    let createdCount = 0;

    for (const spec of catalog) {
      const targetModelId = String(spec.model_id || '').toLowerCase();
      if (!targetModelId) continue;
      const exists = current.some(
        (p) => p.provider_type === 'NS_LLM' && String(p.model_id || '').toLowerCase() === targetModelId
      );
      if (!exists) {
        saveProvider(spec, adminUser);
        createdCount++;
      }
    }

    return {
      createdCount,
      providers: createdCount > 0 ? listProviders() : current
    };
  }

  function initializeDefaults(seedSkillsFn, availableNsModels) {
    const adminUser = { isAdmin: true, role: 3 };
    const synced = ensureBuiltinNsProviders(availableNsModels);
    const providers = synced.providers;
    const defaultProv = providers.find((p) => p.provider_type === 'NS_LLM' && p.model_id === 'cohere.command-a-03-2025')
      || providers.find((p) => p.provider_type === 'NS_LLM' && !p.supports_vision);
    const visionProv = providers.find((p) => p.provider_type === 'NS_LLM' && p.model_id === 'cohere.command-a-vision');

    const settings = getSettings();
    if (!settings.id) {
      saveSettings({
        default_provider: defaultProv ? defaultProv.id : '',
        vision_provider: visionProv ? visionProv.id : '',
        fallback_provider: '',
        ai_unit_warn_threshold: 2000,
        gov_floor: 200,
        max_tool_rounds: 3,
        drawer_enabled: true,
        allow_readonly_trial_all_roles: false,
        sidecar_sandbox_only: true
      }, adminUser);
    }

    const policies = listRolePolicies();
    const defaultPolicies = [
      { role_id: 'customrole_finance_mgr', role_name: '财务经理 / Finance Manager', can_access: true, can_write_records: true, can_save_search: true, can_admin_studio: false, can_upload_files: true, hourly_rate_limit: 80, skill_categories: ['FINANCE', 'CUSTOM'] },
      { role_id: 'customrole_sales_lead', role_name: '业务销售 / Sales Lead', can_access: true, can_write_records: true, can_save_search: false, can_admin_studio: false, can_upload_files: true, hourly_rate_limit: 80, skill_categories: ['SALES', 'CUSTOM'] },
      { role_id: 'customrole_wh_sup', role_name: '仓库主管 / Warehouse Supervisor', can_access: true, can_write_records: true, can_save_search: false, can_admin_studio: false, can_upload_files: true, hourly_rate_limit: 80, skill_categories: ['WAREHOUSE', 'CUSTOM'] }
    ];
    for (const dp of defaultPolicies) {
      if (!policies.some((p) => p.role_id === dp.role_id)) {
        saveRolePolicy(dp, adminUser);
      }
    }

    const seededSkills = typeof seedSkillsFn === 'function' ? seedSkillsFn() : 0;
    return { initialized: true, providersCount: providers.length, seededSkills };
  }

  return {
    REC,
    NS_LLM_DEFAULT_MODELS,
    isLocalSimulator,
    isAdminUser,
    maskSecret,
    validateExternalUrl,
    getSettings,
    saveSettings,
    listProviders,
    getProviderById,
    saveProvider,
    deleteProvider,
    listRolePolicies,
    saveRolePolicy,
    getEffectiveRolePolicy,
    checkRateLimit,
    getUserPref,
    saveUserPref,
    ensureBuiltinNsProviders,
    initializeDefaults
  };
});
