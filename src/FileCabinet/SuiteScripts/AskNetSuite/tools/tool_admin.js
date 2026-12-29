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

  function proposeSuiteScript(args, ctx) {
    const denied = requireAdminStudio(ctx);
    if (denied) return denied;
    const fileName = String(args.fileName || `askns_gen_${Date.now()}.js`).replace(/[^\w.\-]/g, '_');
    const code = String(args.code || '').trim();
    if (!/@NApiVersion\s+2\.1/.test(code)) {
      return { ok: false, error: '生成的 SuiteScript 必须包含 @NApiVersion 2.1 声明。' };
    }
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'SAVE_SCRIPT_FILE',
      targetType: fileName,
      preview: {
        title: `保存 SuiteScript 2.1 脚本: ${fileName}`,
        summary: args.summary || '经人工确认后写入 File Cabinet /SuiteScripts/',
        changes: [{ field: 'fileName', before: null, after: fileName }, { field: 'lines', before: 0, after: code.split('\n').length }],
        codePreview: code
      },
      payload: { fileName, contents: code, folderId: args.folderId || -15, description: args.summary || '' }
    });
    return { ok: true, pendingAction: pa };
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
    proposeSuiteScript,
    generateSdfChangePack,
    patchSdfXml,
    diagnoseScriptLogs,
    proposeSidecarDeploy
  };
});
