/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/query', 'N/search', 'N/runtime', '../core/sdf_generator', '../core/action_manager', '../core/config_service'], (query, search, runtime, sdfGen, actionManager, configService) => {
  function requireAdminStudio(ctx) {
    if (!ctx.rolePolicy || !ctx.rolePolicy.can_admin_studio) {
      return { ok: false, code: 'FORBIDDEN', error: '需要管理员或 Admin Studio 权限才能使用此工具。' };
    }
    return null;
  }

  const SS10_REPLACEMENTS = [
    { legacy: 'nlapiLoadRecord', replacement: 'N/record: record.load({ type, id })' },
    { legacy: 'nlapiCreateRecord', replacement: 'N/record: record.create({ type })' },
    { legacy: 'nlapiSubmitRecord', replacement: 'rec.save()' },
    { legacy: 'nlapiSubmitField', replacement: 'N/record: record.submitFields({ type, id, values })' },
    { legacy: 'nlapiTransformRecord', replacement: 'N/record: record.transform({ fromType, fromId, toType })' },
    { legacy: 'nlapiSearchRecord', replacement: 'N/search: search.create({ type, filters, columns })' },
    { legacy: 'nlapiLookupField', replacement: 'N/search: search.lookupFields({ type, id, columns })' },
    { legacy: 'nlapiRequestURL', replacement: 'N/https: https.request(...)' },
    { legacy: 'nlapiLogExecution', replacement: 'N/log: log.debug / log.audit / log.error' },
    { legacy: 'nlapiGetContext', replacement: 'N/runtime: runtime.getCurrentScript() / runtime.getCurrentUser()' },
    { legacy: 'nlapiSendEmail', replacement: 'N/email: email.send(...)' },
    { legacy: 'nlapiLoadFile', replacement: 'N/file: file.load({ id })' }
  ];

  function analyzeSuiteScriptCode(code) {
    const src = String(code || '');
    const findings = [];
    const legacyMappings = [];

    // 1. CRITICAL: Hardcoded secrets / API keys
    const hasProviderKey = /\b(sk-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[a-zA-Z0-9]{20,})\b/.test(src);
    const assignSecretRe = /(api[_-]?key|secret|password|token)\s*[:=]\s*['"]([^'"]{8,})['"]/gi;
    let secretMatchFound = hasProviderKey;
    let sm;
    while ((sm = assignSecretRe.exec(src)) !== null) {
      const val = sm[2];
      if (!/(replace[_-]?me|example|placeholder|your[_-]?key|\*{3,}|xxx+)/i.test(val)) {
        secretMatchFound = true;
        break;
      }
    }
    if (secretMatchFound) {
      findings.push({
        severity: 'CRITICAL',
        rule: 'OWASP-SECRET',
        message: '检测到疑似硬编码 API Key / Secret / Password。',
        suggestion: '改用 NetSuite N/runtime 或受控 Custom Record / API Secrets 管理凭据，严禁硬编码到脚本中。'
      });
    }

    // 2. CRITICAL: eval / new Function
    if (/\b(eval\s*\(|new\s+Function\s*\()/.test(src)) {
      findings.push({
        severity: 'CRITICAL',
        rule: 'OWASP-INJECTION-EVAL',
        message: '检测到危险的动态代码执行（eval / new Function）。',
        suggestion: '移除 eval / new Function，改用安全的 JSON.parse 或显式分支映射。'
      });
    }

    // 3. HIGH: Unparameterized SuiteQL string interpolation / concatenation
    if (/runSuiteQL\s*\(\s*\{[\s\S]{0,220}?(?:`[^`]*\$\{|['"][^'"]*SELECT\b[^'"]*['"]\s*\+)/i.test(src)) {
      findings.push({
        severity: 'HIGH',
        rule: 'OWASP-SUITEQL-CONCAT',
        message: '检测到 runSuiteQL 查询中使用模板变量插值或字符串拼接。',
        suggestion: '改用 params 参数化占位符（?），并对动态标识符执行严格白名单校验。'
      });
    }

    // 4. HIGH: Insecure external HTTP URL
    const httpRe = /http:\/\/(?!localhost\b|127\.0\.0\.1\b|www\.w3\.org\b|xml\.apache\.org\b)[^\s'"`>]+/gi;
    if (httpRe.test(src)) {
      findings.push({
        severity: 'HIGH',
        rule: 'OWASP-INSECURE-HTTP',
        message: '检测到明文 HTTP 外部请求地址。',
        suggestion: '统一升级为 HTTPS 并校验目标域名白名单。'
      });
    }

    // 5. HIGH: Excessive SDF privilege / public endpoint flags
    if (/<runasrole>\s*ADMINISTRATOR\s*<\/runasrole>|<(?:ispublic|isonline)>\s*T\s*<\/(?:ispublic|isonline)>/i.test(src)) {
      findings.push({
        severity: 'HIGH',
        rule: 'SAFE-PRIVILEGE-ADMIN',
        message: '检测到高危权限配置（ADMINISTRATOR runasrole 或 ispublic/isonline = T）。',
        suggestion: '遵循最小权限原则（Least Privilege），移除不必要的 ADMINISTRATOR 与匿名公开访问标记。'
      });
    }

    // 6. MEDIUM: Governance exhaustion anti-pattern inside loops
    if (/\b(?:for|while)\s*\([^)]*\)\s*\{[\s\S]{0,400}?\b(?:record\.load|record\.save|record\.submitFields|search\.lookupFields)\s*\(/i.test(src)
      || /\.forEach\s*\([\s\S]{0,400}?\b(?:record\.load|record\.save|record\.submitFields|search\.lookupFields)\s*\(/i.test(src)) {
      findings.push({
        severity: 'MEDIUM',
        rule: 'PERF-GOVERNANCE-LOOP',
        message: '检测到循环体内部调用 record.load/save/submitFields 或 search.lookupFields，存在耗尽 Governance 风险。',
        suggestion: '改为循环外批量 search 预读取或使用 Map/Reduce 脚本分批处理。'
      });
    }

    // 7. MEDIUM: Missing or non-2.1 @NApiVersion
    if (!/@NApiVersion\s+2\.1\b/.test(src)) {
      findings.push({
        severity: 'MEDIUM',
        rule: 'SS21-VERSION',
        message: /@NApiVersion\s+2\.0\b/i.test(src)
          ? '当前脚本使用 @NApiVersion 2.0，建议升级至 2.1。'
          : '缺少 @NApiVersion 2.1 声明（NetSuite 正逐步淘汰 SS1.0/2.0）。',
        suggestion: '在脚本头部声明 @NApiVersion 2.1 并使用 ES6+ 与现代 N/* 模块。'
      });
    }

    // 8. HIGH: Legacy SuiteScript 1.0 APIs (nlapi* / nlobj*)
    for (const m of SS10_REPLACEMENTS) {
      if (new RegExp(`\\b${m.legacy}\\b`).test(src)) {
        legacyMappings.push(m);
      }
    }
    if (legacyMappings.length > 0 || /\bnlobj[A-Z]\w+/.test(src)) {
      findings.push({
        severity: 'HIGH',
        rule: 'SS10-LEGACY-API',
        message: `检测到 ${legacyMappings.length || 1} 处 SuiteScript 1.0 遗留 API（nlapi*/nlobj*）。`,
        suggestion: '参照 legacyMappings 对照表迁移至 SuiteScript 2.1 对应 N/* 模块。'
      });
    }

    let score = 100;
    for (const f of findings) {
      if (f.severity === 'CRITICAL') score -= 35;
      else if (f.severity === 'HIGH') score -= 15;
      else if (f.severity === 'MEDIUM') score -= 8;
    }
    score = Math.max(0, Math.min(100, score));
    const hasCritical = findings.some((f) => f.severity === 'CRITICAL');
    return {
      score,
      passed: !hasCritical && score >= 70,
      hasCritical,
      findings,
      legacyMappings
    };
  }

  function proposeSuiteScript(args, ctx) {
    const denied = requireAdminStudio(ctx);
    if (denied) return denied;
    const fileName = String(args.fileName || `askns_gen_${Date.now()}.js`).replace(/[^\w.\-]/g, '_');
    const code = String(args.code || '').trim();
    if (!/@NApiVersion\s+2\.1/.test(code)) {
      return { ok: false, error: '生成的 SuiteScript 必须包含 @NApiVersion 2.1 声明。' };
    }
    const securityAudit = analyzeSuiteScriptCode(code);
    if (securityAudit.hasCritical) {
      return {
        ok: false,
        code: 'SECURITY_BLOCKED',
        error: '安全审计拦截：脚本包含高危安全违规（如硬编码密钥或 eval），请修复后再提交。',
        securityAudit
      };
    }
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'SAVE_SCRIPT_FILE',
      targetType: fileName,
      preview: {
        title: `保存 SuiteScript 2.1 脚本: ${fileName}`,
        summary: args.summary || '经人工确认后写入 File Cabinet /SuiteScripts/',
        changes: [
          { field: 'fileName', before: null, after: fileName },
          { field: 'lines', before: 0, after: code.split('\n').length },
          { field: 'securityScore', before: null, after: `${securityAudit.score}/100` }
        ],
        codePreview: code,
        securityAudit
      },
      payload: { fileName, contents: code, folderId: args.folderId || -15, description: args.summary || '' }
    });
    return { ok: true, pendingAction: pa, securityAudit };
  }

  function auditAccountScripts({ scriptId, code, limit = 30 } = {}, ctx) {
    const denied = requireAdminStudio(ctx);
    if (denied) return denied;

    if (code && String(code).trim()) {
      const audit = analyzeSuiteScriptCode(code);
      return {
        ok: true,
        mode: 'CODE_AUDIT',
        title: 'SuiteScript 安全与 2.1 升级审计',
        purpose: '静态 OWASP / SAFE / SuiteScript 2.1 迁移规范审计',
        score: audit.score,
        passed: audit.passed,
        hasCritical: audit.hasCritical,
        findings: audit.findings,
        legacyMappings: audit.legacyMappings,
        rows: audit.findings,
        rowCount: audit.findings.length
      };
    }

    const safeLimit = Math.min(100, Math.max(1, Number(limit || 30)));
    const cleanScript = String(scriptId || '').replace(/[^a-zA-Z0-9_\-]/g, '');
    const isSim = configService.isLocalSimulator();
    const errors = [];
    let rawRows = [];
    let usedSql = '';

    if (isSim) {
      const whereSim = cleanScript ? `WHERE UPPER(scriptid) LIKE UPPER('%${cleanScript}%') OR UPPER(name) LIKE UPPER('%${cleanScript}%')` : '';
      usedSql = `SELECT id, scriptid, name, scripttype, apiversion, isinactive FROM script ${whereSim} ORDER BY apiversion ASC, id DESC FETCH FIRST ${safeLimit} ROWS ONLY`;
      try {
        rawRows = query.runSuiteQL({ query: usedSql }).asMappedResults();
      } catch (e) {
        return { ok: false, error: e.message || String(e), sql: usedSql, rowCount: 0, rows: [] };
      }
    } else {
      const where = cleanScript ? `WHERE UPPER(s.scriptid) LIKE UPPER('%${cleanScript}%') OR UPPER(s.name) LIKE UPPER('%${cleanScript}%')` : '';
      const sql1 = `SELECT s.id, s.scriptid, s.name, s.scripttype, s.apiversion, s.isinactive FROM script s ${where} ORDER BY s.apiversion ASC, s.id DESC FETCH FIRST ${safeLimit} ROWS ONLY`;
      try {
        usedSql = sql1;
        rawRows = query.runSuiteQL({ query: sql1 }).asMappedResults();
      } catch (e1) {
        errors.push(`tier1_sql: ${e1.message}`);
        try {
          usedSql = 'N/search(script)';
          const colNames = ['scriptid', 'name', 'scripttype', 'apiversion', 'isinactive'];
          const cols = colNames.map((n) => (search.createColumn ? search.createColumn({ name: n }) : n));
          const sObj = search.create({ type: 'script', filters: [], columns: cols });
          const range = sObj.run().getRange({ start: 0, end: safeLimit });
          rawRows = range.map((r) => {
            const obj = { id: r.id };
            for (let i = 0; i < colNames.length; i++) {
              try { obj[colNames[i]] = r.getValue(cols[i]); } catch (_) {
                try { obj[colNames[i]] = r.getValue(colNames[i]); } catch (__) { obj[colNames[i]] = null; }
              }
            }
            return obj;
          });
        } catch (e2) {
          errors.push(`tier2_search: ${e2.message}`);
          return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
        }
      }
    }

    const rows = rawRows.map((r) => {
      const ver = String(r.apiversion || '1.0').trim();
      const inactive = r.isinactive === true || r.isinactive === 'T';
      let upgradePriority = 'OK_SS21';
      if (/^1(\.|$)/.test(ver) || !ver) upgradePriority = 'CRITICAL_SS10';
      else if (/^2\.0\b|^2\.x\b/i.test(ver)) upgradePriority = 'UPGRADE_SS20';
      return {
        id: r.id !== undefined ? String(r.id) : '',
        recordtype: 'script',
        scriptid: r.scriptid || '',
        name: r.name || '',
        scripttype: r.scripttype || '',
        apiversion: ver,
        isinactive: inactive ? 'T' : 'F',
        upgrade_priority: upgradePriority
      };
    });

    const ss10Count = rows.filter((r) => r.upgrade_priority === 'CRITICAL_SS10').length;
    const ss20Count = rows.filter((r) => r.upgrade_priority === 'UPGRADE_SS20').length;
    const ss21Count = rows.filter((r) => r.upgrade_priority === 'OK_SS21').length;
    const activeLegacyCount = rows.filter((r) => r.upgrade_priority !== 'OK_SS21' && r.isinactive !== 'T').length;

    return {
      ok: true,
      mode: 'ACCOUNT_INVENTORY',
      title: '账号脚本 SuiteScript 2.1 升级盘点',
      purpose: '扫描账号脚本 API 版本分布与迁移优先级',
      summary: {
        totalScripts: rows.length,
        ss10Count,
        ss20Count,
        ss21Count,
        activeLegacyCount,
        retirementAdvisory: 'NetSuite 已规划逐步淘汰 SuiteScript 1.0/2.0，建议优先将活跃 SS1.0 脚本迁移至 @NApiVersion 2.1。'
      },
      rows,
      rowCount: rows.length,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function generateSdfChangePack(args, ctx) {
    const denied = requireAdminStudio(ctx);
    if (denied) return denied;
    const pack = sdfGen.buildSdfChangePack({ kind: args.kind, spec: args.spec || {} });
    return { ok: true, sdfPack: pack };
  }

  function patchSdfXml(args, ctx) {
    const denied = requireAdminStudio(ctx);
    if (denied) return denied;
    return sdfGen.patchExistingSdfXml(args.originalXml, args.patchSpec || {});
  }

  function diagnoseScriptLogs({ scriptId, limit = 20 } = {}, ctx) {
    const denied = requireAdminStudio(ctx);
    if (denied) return denied;
    const safeLimit = Math.min(50, Math.max(1, Number(limit || 20)));
    const cleanScript = String(scriptId || '').replace(/[^a-zA-Z0-9_\-]/g, '');
    const isSim = configService.isLocalSimulator();

    let rows = [];
    let usedSql = '';
    const errors = [];

    if (isSim) {
      usedSql = cleanScript
        ? `SELECT id, scriptid, type, date, title, detail FROM scriptnote WHERE scriptid = '${cleanScript}' ORDER BY id DESC FETCH FIRST ${safeLimit} ROWS ONLY`
        : `SELECT id, scriptid, type, date, title, detail FROM scriptnote ORDER BY id DESC FETCH FIRST ${safeLimit} ROWS ONLY`;
      try {
        rows = query.runSuiteQL({ query: usedSql }).asMappedResults();
      } catch (e) {
        return { ok: false, error: e.message, sql: usedSql };
      }
    } else {
      const whereJoin = cleanScript
        ? `WHERE UPPER(s.scriptid) LIKE UPPER('%${cleanScript}%') OR UPPER(s.name) LIKE UPPER('%${cleanScript}%')`
        : '';
      const sql1 = `SELECT sn.internalid AS id, s.scriptid, s.name AS scriptname, BUILTIN.DF(sn.type) AS type, sn.date, sn.title, sn.detail FROM scriptnote sn LEFT JOIN script s ON s.id = sn.scripttype ${whereJoin} ORDER BY sn.internalid DESC FETCH FIRST ${safeLimit} ROWS ONLY`;
      const sql2 = `SELECT sn.scripttype, BUILTIN.DF(sn.type) AS type, sn.date, sn.title, sn.detail FROM scriptnote sn ORDER BY sn.date DESC FETCH FIRST ${safeLimit} ROWS ONLY`;
      try {
        usedSql = sql1;
        rows = query.runSuiteQL({ query: sql1 }).asMappedResults();
      } catch (e1) {
        errors.push(`tier1: ${e1.message}`);
        try {
          usedSql = sql2;
          rows = query.runSuiteQL({ query: sql2 }).asMappedResults();
        } catch (e2) {
          errors.push(`tier2: ${e2.message}`);
          try {
            usedSql = 'N/search(scriptnote)';
            const colNames = ['type', 'date', 'title', 'detail'];
            const cols = colNames.map((n) => (search.createColumn ? search.createColumn({ name: n }) : n));
            const sObj = search.create({ type: 'scriptnote', filters: [], columns: cols });
            const range = sObj.run().getRange({ start: 0, end: safeLimit });
            rows = range.map((r) => {
              const obj = { id: r.id };
              for (let i = 0; i < colNames.length; i++) {
                const name = colNames[i];
                let val = null;
                try { val = r.getValue(cols[i]); } catch (_) {
                  try { val = r.getValue(name); } catch (__) { val = null; }
                }
                obj[name] = val;
              }
              return obj;
            });
          } catch (e3) {
            errors.push(`tier3: ${e3.message}`);
            return { ok: false, error: errors.join(' | '), sql: usedSql };
          }
        }
      }
    }

    return {
      ok: true,
      count: rows.length,
      logs: rows,
      rows,
      rowCount: rows.length,
      title: '脚本执行日志诊断',
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function proposeSidecarDeploy({ pack, mode = 'validate' }, ctx) {
    const denied = requireAdminStudio(ctx);
    if (denied) return denied;
    if (runtime.envType !== 'SANDBOX') {
      return { ok: false, code: 'SANDBOX_ONLY', error: '安全拦截：Sidecar 自动部署仅允许在 SANDBOX 环境中执行。' };
    }
    if (!pack || pack.isAutoDeployable !== true) {
      return { ok: false, code: 'NOT_AUTO_DEPLOYABLE', error: '该变更包不支持自动部署（例如自定义表单需要手工导入合并）。' };
    }
    const settings = configService.getSettings();
    if (!settings.sidecar_url) {
      return { ok: false, code: 'SIDECAR_NOT_CONFIGURED', error: '尚未在系统设置中配置方案 C Sidecar Webhook URL。' };
    }
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'DEPLOY_SDF_SIDECAR',
      targetType: pack.title || pack.kind,
      preview: {
        title: `Sidecar 自动${mode === 'deploy' ? '部署' : '校验'} (SANDBOX): ${pack.title}`,
        summary: `推送至 ${settings.sidecar_url}（环境: ${runtime.envType}）`,
        changes: [
          { field: 'envType', before: null, after: runtime.envType },
          { field: 'mode', before: null, after: mode },
          { field: 'fileCount', before: null, after: (pack.files || []).length }
        ]
      },
      payload: { pack, mode }
    });
    return { ok: true, pendingAction: pa };
  }

  return {
    analyzeSuiteScriptCode,
    proposeSuiteScript,
    auditAccountScripts,
    generateSdfChangePack,
    patchSdfXml,
    diagnoseScriptLogs,
    proposeSidecarDeploy
  };
});
