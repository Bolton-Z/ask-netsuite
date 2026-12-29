/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', 'N/search', 'N/file', 'N/log', './config_service'], (record, search, file, log, configService) => {
  const KB_REC = 'customrecord_askns_kb_doc';
  const MAX_DOC_BYTES = 200 * 1024;

  function safeJsonParse(str, fallback) {
    if (!str) return fallback;
    try { return JSON.parse(str); } catch (_) { return fallback; }
  }

  function listAllRaw() {
    const cols = ['name', 'custrecord_askns_kb_title', 'custrecord_askns_kb_cat', 'custrecord_askns_kb_file_id', 'custrecord_askns_kb_summary', 'custrecord_askns_kb_roles', 'custrecord_askns_kb_active'];
    const rows = [];
    try {
      search.create({ type: KB_REC, filters: [], columns: cols }).run().each((r) => {
        rows.push({
          id: String(r.id),
          title: r.getValue('custrecord_askns_kb_title') || r.getValue('name') || '',
          category: r.getValue('custrecord_askns_kb_cat') || 'GENERAL',
          file_id: r.getValue('custrecord_askns_kb_file_id') || '',
          summary: r.getValue('custrecord_askns_kb_summary') || '',
          role_scope: safeJsonParse(r.getValue('custrecord_askns_kb_roles'), []),
          is_active: r.getValue('custrecord_askns_kb_active') !== false && r.getValue('custrecord_askns_kb_active') !== 'F'
        });
        return rows.length < 200;
      });
    } catch (e) {
      log.debug('kb_service listAllRaw skipped', e.message);
    }
    return rows;
  }

  function isVisibleToUser(doc, currentUser) {
    if (!doc.is_active) return false;
    if (configService.isAdminUser(currentUser)) return true;
    const scope = Array.isArray(doc.role_scope) ? doc.role_scope : [];
    if (scope.length === 0) return true; // empty = visible to all authorized roles
    const rid = String(currentUser.roleId || '').toLowerCase();
    const rnum = String(currentUser.role || '');
    return scope.some((s) => String(s).toLowerCase() === rid || String(s) === rnum);
  }

  const OFFICIAL_PLAYBOOKS = [
    {
      id: 'builtin_finance_close_playbook',
      title: 'NetSuite 财务分析与月结关账官方实战手册',
      category: 'FINANCE',
      file_id: '/SuiteScripts/AskNetSuite/kb/netsuite_finance_close_playbook.md',
      summary: '差异分析（实际 vs 预算/上期）、GL 正负号规则、未关账初步值与未抵消汇总口径、未过账/抵消核查与信用敞口 RB-FIN-027',
      role_scope: ['customrole_finance_mgr'],
      is_active: true,
      is_builtin: true
    },
    {
      id: 'builtin_suitescript_owasp_safe_guide',
      title: 'NetSuite SuiteScript 2.1 升级、OWASP 安全与 SDF 规范手册',
      category: 'ADMIN',
      file_id: '/SuiteScripts/AskNetSuite/kb/netsuite_suitescript_owasp_safe_guide.md',
      summary: 'SS1.0->2.1 迁移对照表、OWASP/SafeWords 防注入与防硬编码密钥、Governance 保护与 SDF 最小权限规范',
      role_scope: ['administrator'],
      is_active: true,
      is_builtin: true
    }
  ];

  const DEFAULT_KB_SEEDS = [
    { title: '应收账款催收与信用管控 SOP', category: 'FINANCE', file_id: '/SuiteScripts/AskNetSuite/kb/ar_collection_sop.md', summary: '逾期 1-30/31-60/60+ 天催收策略与坏账计提比例', role_scope: ['customrole_finance_mgr', 'customrole_sales_lead'] },
    { title: '仓库发货与负库存排查 SOP', category: 'WAREHOUSE', file_id: '/SuiteScripts/AskNetSuite/kb/warehouse_fulfillment_sop.md', summary: '负库存处理、安全库存补货与 Transform 出库规范', role_scope: ['customrole_wh_sup'] },
    { title: '月结关账检查清单', category: 'FINANCE', file_id: '/SuiteScripts/AskNetSuite/kb/month_end_close_checklist.md', summary: 'Journal Entry、未开票订单、银行对账与关账顺序', role_scope: ['customrole_finance_mgr'] },
    ...OFFICIAL_PLAYBOOKS.map((p) => ({
      title: p.title,
      category: p.category,
      file_id: p.file_id,
      summary: p.summary,
      role_scope: p.role_scope
    }))
  ];

  function listKbDocs(currentUser, { includeInactive = false } = {}) {
    const all = listAllRaw();
    const existingFiles = new Set(all.map((d) => String(d.file_id || '')));
    for (const pb of OFFICIAL_PLAYBOOKS) {
      if (!existingFiles.has(pb.file_id)) {
        all.push(Object.assign({}, pb));
      }
    }
    if (configService.isAdminUser(currentUser) && includeInactive) return all;
    return all.filter((d) => isVisibleToUser(d, currentUser));
  }

  function saveKbDoc(payload, currentUser) {
    if (!configService.isAdminUser(currentUser)) {
      const policy = configService.getEffectiveRolePolicy(currentUser);
      if (!policy.can_admin_studio) {
        const err = new Error('Admin Studio permission required to manage Knowledge Base');
        err.code = 'FORBIDDEN';
        throw err;
      }
    }
    let fileId = String(payload.file_id || '').trim();
    if (!fileId && payload.content !== undefined) {
      const contentStr = String(payload.content || '');
      if (contentStr.length > MAX_DOC_BYTES) {
        const err = new Error('Knowledge Base document exceeds 200 KB limit');
        err.code = 'FILE_TOO_LARGE';
        throw err;
      }
      const fname = String(payload.file_name || `kb_${Date.now()}.md`).replace(/[^\w.\-]/g, '_');
      if (!/\.(txt|md|markdown)$/i.test(fname)) {
        const err = new Error('Only .txt and .md Knowledge Base files are supported');
        err.code = 'UNSUPPORTED_FILE_TYPE';
        throw err;
      }
      const created = file.create({
        name: fname,
        fileType: file.Type.PLAINTEXT,
        contents: contentStr,
        folder: Number(payload.folder_id || -15),
        description: String(payload.title || fname)
      });
      fileId = String(created.save());
    }
    const rec = payload.id
      ? record.load({ type: KB_REC, id: payload.id })
      : record.create({ type: KB_REC });
    rec.setValue({ fieldId: 'name', value: String(payload.title || 'KB Document') });
    rec.setValue({ fieldId: 'custrecord_askns_kb_title', value: String(payload.title || 'KB Document') });
    rec.setValue({ fieldId: 'custrecord_askns_kb_cat', value: String(payload.category || 'GENERAL') });
    rec.setValue({ fieldId: 'custrecord_askns_kb_file_id', value: fileId });
    rec.setValue({ fieldId: 'custrecord_askns_kb_summary', value: String(payload.summary || '') });
    rec.setValue({ fieldId: 'custrecord_askns_kb_roles', value: JSON.stringify(Array.isArray(payload.role_scope) ? payload.role_scope : []) });
    rec.setValue({ fieldId: 'custrecord_askns_kb_active', value: payload.is_active !== false });
    const id = rec.save();
    return listAllRaw().find((d) => d.id === String(id));
  }

  function deleteKbDoc(id, currentUser) {
    if (!configService.isAdminUser(currentUser)) {
      const policy = configService.getEffectiveRolePolicy(currentUser);
      if (!policy.can_admin_studio) {
        const err = new Error('Forbidden');
        err.code = 'FORBIDDEN';
        throw err;
      }
    }
    record.delete({ type: KB_REC, id });
    return { deleted: true, id: String(id) };
  }

  function scoreDoc(queryText, text) {
    const q = String(queryText || '').toLowerCase();
    const t = String(text || '').toLowerCase();
    if (!q || !t) return 0;
    let score = 0;
    const tokens = q.split(/[\s,，。？！、/?]+/).filter((w) => w.length >= 2);
    for (const tok of tokens) {
      if (t.includes(tok)) score += 3;
    }
    // Chinese bigrams for better CJK retrieval without external tokenizer
    const cjk = q.replace(/[^\u4e00-\u9fa5]/g, '');
    for (let i = 0; i < cjk.length - 1; i++) {
      const bg = cjk.slice(i, i + 2);
      if (t.includes(bg)) score += 1;
    }
    return score;
  }

  function retrieveRelevantDocs(queryText, currentUser, options = {}) {
    const maxDocs = Math.min(8, options.maxDocs || 4);
    const visible = listKbDocs(currentUser);
    const loaded = [];
    for (const meta of visible) {
      if (!meta.file_id) continue;
      try {
        const f = file.load({ id: meta.file_id });
        const contents = String(f.getContents() || '').slice(0, 12000);
        const relevance = scoreDoc(queryText, `${meta.title}\n${meta.summary}\n${contents}`);
        loaded.push({
          id: `kb_${meta.id}`,
          title: meta.title,
          category: meta.category,
          fileId: meta.file_id,
          data: `# ${meta.title}\n${contents}`,
          score: relevance
        });
      } catch (e) {
        log.debug('Failed loading KB file', { fileId: meta.file_id, error: e.message });
      }
    }
    loaded.sort((a, b) => b.score - a.score);
    const matched = loaded.filter((d) => d.score > 0);
    return (matched.length ? matched : []).slice(0, maxDocs);
  }

  function seedDefaultKbDocs() {
    const existingFiles = new Set(listAllRaw().map((d) => String(d.file_id || '')));
    const admin = { isAdmin: true, role: 3 };
    let inserted = 0;
    for (const s of DEFAULT_KB_SEEDS) {
      if (existingFiles.has(s.file_id)) continue;
      saveKbDoc(s, admin);
      inserted++;
    }
    return inserted;
  }

  return {
    listKbDocs,
    saveKbDoc,
    deleteKbDoc,
    retrieveRelevantDocs,
    seedDefaultKbDocs
  };
});
