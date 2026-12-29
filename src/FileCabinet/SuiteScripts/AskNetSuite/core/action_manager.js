/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', 'N/search', 'N/file', 'N/https', 'N/runtime', 'N/url', 'N/log', './config_service'], (record, search, file, https, runtime, url, log, configService) => {
  const PENDING_REC = 'customrecord_askns_pending_act';
  const AUDIT_REC = 'customrecord_askns_audit_log';
  const TTL_MS = 30 * 60 * 1000;

  const ALLOWED_RECORD_TYPES = new Set([
    'salesorder', 'purchaseorder', 'invoice', 'vendorbill',
    'itemfulfillment', 'inventorytransfer', 'journalentry',
    'customer', 'vendor', 'item', 'inventoryitem', 'noninventoryitem', 'serviceitem', 'supportcase'
  ]);

  const ALLOWED_TRANSFORMS = {
    'salesorder->itemfulfillment': true,
    'salesorder->invoice': true,
    'purchaseorder->vendorbill': true
  };

  function isAllowedRecordType(recType) {
    const t = String(recType || '').toLowerCase();
    return ALLOWED_RECORD_TYPES.has(t) || t.startsWith('customrecord_');
  }

  function hasForbiddenMutation(obj) {
    const serialized = JSON.stringify(obj || {}).toLowerCase();
    if (serialized.includes('inventorydetail')) {
      return 'inventorydetail subrecord mutations are excluded in Ask NetSuite v1.';
    }
    return null;
  }

  function writeAuditLog(entry) {
    try {
      const rec = record.create({ type: AUDIT_REC });
      const ts = new Date().toISOString();
      rec.setValue({ fieldId: 'name', value: `${entry.action_type || 'ACTION'}_${Date.now()}` });
      rec.setValue({ fieldId: 'custrecord_askns_aud_user', value: String(entry.user_id || '') });
      rec.setValue({ fieldId: 'custrecord_askns_aud_role', value: String(entry.role_id || '') });
      rec.setValue({ fieldId: 'custrecord_askns_aud_sub', value: String(entry.subsidiary_id || '') });
      rec.setValue({ fieldId: 'custrecord_askns_aud_action', value: String(entry.action_type || '') });
      rec.setValue({ fieldId: 'custrecord_askns_aud_prov', value: String(entry.provider_name || '') });
      rec.setValue({ fieldId: 'custrecord_askns_aud_model', value: String(entry.model_id || '') });
      rec.setValue({ fieldId: 'custrecord_askns_aud_ptok', value: Number(entry.prompt_tokens || 0) });
      rec.setValue({ fieldId: 'custrecord_askns_aud_ctok', value: Number(entry.completion_tokens || 0) });
      rec.setValue({ fieldId: 'custrecord_askns_aud_gov', value: Number(entry.gov_used || 0) });
      rec.setValue({ fieldId: 'custrecord_askns_aud_aiu', value: entry.ai_units_remaining !== undefined && entry.ai_units_remaining !== null ? Number(entry.ai_units_remaining) : -1 });
      rec.setValue({ fieldId: 'custrecord_askns_aud_sum', value: String(entry.summary || '').slice(0, 300) });
      rec.setValue({ fieldId: 'custrecord_askns_aud_target', value: String(entry.target_ref || '').slice(0, 200) });
      rec.setValue({ fieldId: 'custrecord_askns_aud_status', value: String(entry.status || 'OK') });
      rec.setValue({ fieldId: 'custrecord_askns_aud_ts', value: ts });
      return String(rec.save());
    } catch (e) {
      log.error('writeAuditLog failed', e.message);
      return null;
    }
  }

  function listAuditLogs({ limit = 50, actionType } = {}) {
    const cols = [
      'custrecord_askns_aud_user', 'custrecord_askns_aud_role', 'custrecord_askns_aud_action',
      'custrecord_askns_aud_prov', 'custrecord_askns_aud_model', 'custrecord_askns_aud_ptok',
      'custrecord_askns_aud_ctok', 'custrecord_askns_aud_gov', 'custrecord_askns_aud_aiu',
      'custrecord_askns_aud_sum', 'custrecord_askns_aud_target', 'custrecord_askns_aud_status',
      'custrecord_askns_aud_ts'
    ];
    const rows = [];
    try {
      const filters = actionType ? [['custrecord_askns_aud_action', 'is', actionType]] : [];
      search.create({ type: AUDIT_REC, filters, columns: cols }).run().each((r) => {
        rows.push({
          id: String(r.id),
          user_id: r.getValue('custrecord_askns_aud_user'),
          role_id: r.getValue('custrecord_askns_aud_role'),
          action_type: r.getValue('custrecord_askns_aud_action'),
          provider_name: r.getValue('custrecord_askns_aud_prov'),
          model_id: r.getValue('custrecord_askns_aud_model'),
          prompt_tokens: Number(r.getValue('custrecord_askns_aud_ptok') || 0),
          completion_tokens: Number(r.getValue('custrecord_askns_aud_ctok') || 0),
          gov_used: Number(r.getValue('custrecord_askns_aud_gov') || 0),
          ai_units_remaining: Number(r.getValue('custrecord_askns_aud_aiu') || 0),
          summary: r.getValue('custrecord_askns_aud_sum') || '',
          target_ref: r.getValue('custrecord_askns_aud_target') || '',
          status: r.getValue('custrecord_askns_aud_status') || '',
          timestamp: r.getValue('custrecord_askns_aud_ts') || ''
        });
        return rows.length < Math.min(200, Number(limit || 50));
      });
    } catch (e) {
      log.debug('listAuditLogs skipped', e.message);
    }
    return rows.reverse();
  }

  function mapPending(rec) {
    const parse = (s, fb) => { try { return JSON.parse(s || ''); } catch (_) { return fb; } };
    return {
      id: String(rec.id),
      owner_user: String(rec.getValue({ fieldId: 'custrecord_askns_pa_user' }) || ''),
      owner_role: String(rec.getValue({ fieldId: 'custrecord_askns_pa_role' }) || ''),
      session_id: String(rec.getValue({ fieldId: 'custrecord_askns_pa_session' }) || ''),
      action_type: String(rec.getValue({ fieldId: 'custrecord_askns_pa_type' }) || ''),
      target_type: String(rec.getValue({ fieldId: 'custrecord_askns_pa_target' }) || ''),
      preview: parse(rec.getValue({ fieldId: 'custrecord_askns_pa_preview' }), {}),
      payload: parse(rec.getValue({ fieldId: 'custrecord_askns_pa_payload' }), {}),
      status: String(rec.getValue({ fieldId: 'custrecord_askns_pa_status' }) || 'PENDING'),
      result: parse(rec.getValue({ fieldId: 'custrecord_askns_pa_result' }), null),
      expires_at: String(rec.getValue({ fieldId: 'custrecord_askns_pa_expires' }) || '')
    };
  }

  function createPendingAction({ currentUser, sessionId, actionType, targetType, preview, payload }) {
    const forbidden = hasForbiddenMutation(payload);
    if (forbidden) {
      const err = new Error(forbidden);
      err.code = 'UNSUPPORTED_OPERATION';
      throw err;
    }
    const expiresAt = new Date(Date.now() + TTL_MS).toISOString();
    const rec = record.create({ type: PENDING_REC });
    rec.setValue({ fieldId: 'name', value: `${actionType}_${targetType}_${Date.now()}` });
    rec.setValue({ fieldId: 'custrecord_askns_pa_user', value: String(currentUser.id) });
    rec.setValue({ fieldId: 'custrecord_askns_pa_role', value: String(currentUser.roleId || currentUser.role) });
    rec.setValue({ fieldId: 'custrecord_askns_pa_session', value: String(sessionId || '') });
    rec.setValue({ fieldId: 'custrecord_askns_pa_type', value: String(actionType) });
    rec.setValue({ fieldId: 'custrecord_askns_pa_target', value: String(targetType || '') });
    rec.setValue({ fieldId: 'custrecord_askns_pa_preview', value: JSON.stringify(preview || {}) });
    rec.setValue({ fieldId: 'custrecord_askns_pa_payload', value: JSON.stringify(payload || {}) });
    rec.setValue({ fieldId: 'custrecord_askns_pa_status', value: 'PENDING' });
    rec.setValue({ fieldId: 'custrecord_askns_pa_result', value: '' });
    rec.setValue({ fieldId: 'custrecord_askns_pa_expires', value: expiresAt });
    const id = rec.save();
    return {
      id: String(id),
      action_type: actionType,
      target_type: targetType,
      status: 'PENDING',
      preview,
      expires_at: expiresAt
    };
  }

  function getPendingAction(actionId, currentUser) {
    const rec = record.load({ type: PENDING_REC, id: actionId });
    const pa = mapPending(rec);
    if (String(pa.owner_user) !== String(currentUser.id) && !configService.isAdminUser(currentUser)) {
      const err = new Error('Forbidden: cannot access another user pending action');
      err.code = 'FORBIDDEN';
      throw err;
    }
    return pa;
  }

  const SUBLIST_KEY_MAP = {
    item: 'item',
    items: 'item',
    line: 'line',
    lines: 'line',
    expense: 'expense',
    expenses: 'expense',
    inventory: 'inventory'
  };

  const BODY_ORDER = ['customform', 'entity', 'subsidiary', 'trandate', 'currency', 'location', 'department', 'class', 'terms', 'memo'];
  const LINE_ORDER = ['item', 'quantity', 'units', 'price', 'rate', 'amount', 'location', 'taxcode', 'description', 'memo', 'department', 'class'];
  const DATE_FIELDS = new Set(['trandate', 'duedate', 'shipdate', 'expectedclosedate', 'startdate', 'enddate', 'saleseffectivedate']);
  const NUMERIC_FIELDS = new Set(['customform', 'entity', 'subsidiary', 'currency', 'location', 'department', 'class', 'terms', 'item', 'quantity', 'units', 'price', 'rate', 'amount', 'taxcode']);

  function safeParseJsonObj(val, fb) {
    if (val === null || val === undefined) return fb;
    if (typeof val === 'object') return val;
    if (typeof val === 'string') {
      const t = val.trim();
      if (t.startsWith('{') || t.startsWith('[')) {
        try { return JSON.parse(t); } catch (_) { return fb; }
      }
    }
    return fb;
  }

  function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
  }

  function normalizeFieldsAndSublists(rawFields, rawSublists) {
    const parsedFields = safeParseJsonObj(rawFields, {});
    const parsedSublists = safeParseJsonObj(rawSublists, {});
    const fields = {};
    const sublists = {};

    if (isPlainObject(parsedSublists)) {
      for (const [sk, sv] of Object.entries(parsedSublists)) {
        const mapped = SUBLIST_KEY_MAP[String(sk).toLowerCase()] || sk;
        const val = safeParseJsonObj(sv, sv);
        if (Array.isArray(val) && val.length > 0) {
          sublists[mapped] = (sublists[mapped] || []).concat(val);
        } else if (isPlainObject(val)) {
          sublists[mapped] = (sublists[mapped] || []).concat([val]);
        }
      }
    }

    if (isPlainObject(parsedFields)) {
      for (const [k, v] of Object.entries(parsedFields)) {
        const mapped = SUBLIST_KEY_MAP[String(k).toLowerCase()];
        if (mapped) {
          const maybeParsed = safeParseJsonObj(v, v);
          if (Array.isArray(maybeParsed)) {
            sublists[mapped] = (sublists[mapped] || []).concat(maybeParsed);
            continue;
          }
          if (isPlainObject(maybeParsed)) {
            sublists[mapped] = (sublists[mapped] || []).concat([maybeParsed]);
            continue;
          }
        }
        fields[k] = v;
      }
    }

    return { fields, sublists };
  }

  function sortKeysByOrder(obj, priority) {
    const keys = Object.keys(obj || {});
    return keys.sort((a, b) => {
      const ia = priority.indexOf(String(a).toLowerCase());
      const ib = priority.indexOf(String(b).toLowerCase());
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return 0;
    });
  }

  function coerceFieldValue(fieldId, val) {
    const k = String(fieldId || '').toLowerCase();
    if (DATE_FIELDS.has(k) && typeof val === 'string') {
      const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }
    if (NUMERIC_FIELDS.has(k) && typeof val === 'string' && /^-?\d+(?:\.\d+)?$/.test(val.trim())) {
      return Number(val.trim());
    }
    return val;
  }

  function applyFieldsAndSublists(rec, rawFields, rawSublists) {
    const { fields, sublists } = normalizeFieldsAndSublists(rawFields, rawSublists);

    for (const k of sortKeysByOrder(fields, BODY_ORDER)) {
      if (k === 'inventorydetail') continue;
      const rawVal = fields[k];
      if (rawVal === null || rawVal === undefined) continue;
      const val = coerceFieldValue(k, rawVal);
      if (String(k).toLowerCase() === 'subsidiary') {
        try {
          const cur = rec.getValue({ fieldId: 'subsidiary' });
          if (cur !== null && cur !== undefined && String(cur) === String(val)) continue;
        } catch (_) {}
      }
      rec.setValue({ fieldId: k, value: val });
    }

    let effectiveHeaderLocation = null;
    if (fields.location !== undefined && fields.location !== null && fields.location !== '') {
      effectiveHeaderLocation = coerceFieldValue('location', fields.location);
    } else {
      try {
        const curLoc = rec.getValue({ fieldId: 'location' });
        if (curLoc !== undefined && curLoc !== null && curLoc !== '') effectiveHeaderLocation = curLoc;
      } catch (_) {}
    }

    for (const [sublistId, lines] of Object.entries(sublists)) {
      if (!Array.isArray(lines)) continue;
      for (const lineSpec of lines) {
        if (!lineSpec || typeof lineSpec !== 'object') continue;
        if (lineSpec.op === 'remove' && lineSpec.line !== undefined) {
          rec.removeLine({ sublistId, line: Number(lineSpec.line) });
        } else if (lineSpec.op === 'update' && lineSpec.line !== undefined) {
          rec.selectLine({ sublistId, line: Number(lineSpec.line) });
          const valsObj = Object.assign({}, lineSpec.values || {});
          if (String(sublistId).toLowerCase() === 'item' && valsObj.rate !== undefined && valsObj.rate !== null && valsObj.price === undefined) {
            valsObj.price = -1;
          }
          for (const fk of sortKeysByOrder(valsObj, LINE_ORDER)) {
            if (fk === 'inventorydetail') throw Object.assign(new Error('inventorydetail is unsupported in v1'), { code: 'UNSUPPORTED_OPERATION' });
            const fv = valsObj[fk];
            if (fv === null || fv === undefined) continue;
            rec.setCurrentSublistValue({ sublistId, fieldId: fk, value: coerceFieldValue(fk, fv) });
          }
          rec.commitLine({ sublistId });
        } else {
          rec.selectNewLine({ sublistId });
          const valsObj = Object.assign({}, lineSpec.values || lineSpec);
          if (String(sublistId).toLowerCase() === 'item' && valsObj.rate !== undefined && valsObj.rate !== null && valsObj.price === undefined) {
            valsObj.price = -1;
          }
          for (const fk of sortKeysByOrder(valsObj, LINE_ORDER)) {
            if (fk === 'op' || fk === 'line') continue;
            if (fk === 'inventorydetail') throw Object.assign(new Error('inventorydetail is unsupported in v1'), { code: 'UNSUPPORTED_OPERATION' });
            const fv = valsObj[fk];
            if (fv === null || fv === undefined) continue;
            rec.setCurrentSublistValue({ sublistId, fieldId: fk, value: coerceFieldValue(fk, fv) });
          }
          if (
            String(sublistId).toLowerCase() === 'item'
            && effectiveHeaderLocation !== null
            && (valsObj.location === undefined || valsObj.location === null || valsObj.location === '')
          ) {
            let lineLoc = null;
            try {
              lineLoc = rec.getCurrentSublistValue({ sublistId, fieldId: 'location' });
            } catch (_) {
              lineLoc = null;
            }
            if (lineLoc === null || lineLoc === undefined || lineLoc === '') {
              try {
                rec.setCurrentSublistValue({ sublistId, fieldId: 'location', value: effectiveHeaderLocation });
              } catch (_) {}
            }
          }
          rec.commitLine({ sublistId });
        }
      }
    }
  }

  function confirmPendingAction(actionId, currentUser, rolePolicy) {
    const startGov = runtime.getCurrentScript().getRemainingUsage();
    const rec = record.load({ type: PENDING_REC, id: actionId });
    const pa = mapPending(rec);

    if (String(pa.owner_user) !== String(currentUser.id)) {
      const err = new Error('Forbidden: only the initiating user can confirm this pending action');
      err.code = 'FORBIDDEN';
      throw err;
    }
    if (pa.status !== 'PENDING') {
      const detail = pa.result && pa.result.error ? `: ${pa.result.error}` : '';
      const err = new Error(`Action already ${pa.status}${detail}`);
      err.code = 'INVALID_STATE';
      err.actionStatus = pa.status;
      err.actionResult = pa.result || null;
      throw err;
    }
    if (pa.expires_at && new Date(pa.expires_at).getTime() < Date.now()) {
      const expRes = { error: 'Pending action has expired', code: 'ACTION_EXPIRED' };
      rec.setValue({ fieldId: 'custrecord_askns_pa_status', value: 'EXPIRED' });
      rec.setValue({ fieldId: 'custrecord_askns_pa_result', value: JSON.stringify(expRes) });
      rec.save();
      const err = new Error('Pending action has expired');
      err.code = 'ACTION_EXPIRED';
      err.actionStatus = 'EXPIRED';
      err.actionResult = expRes;
      throw err;
    }

    // Re-check role permissions strictly at confirm time
    if (['CREATE_RECORD', 'TRANSFORM_RECORD', 'UPDATE_RECORD'].includes(pa.action_type) && !rolePolicy.can_write_records) {
      throw Object.assign(new Error('Role lacks write_records permission'), { code: 'FORBIDDEN' });
    }
    if (pa.action_type === 'CREATE_SAVED_SEARCH' && !rolePolicy.can_save_search) {
      throw Object.assign(new Error('Role lacks save_search permission'), { code: 'FORBIDDEN' });
    }
    if (['SAVE_SCRIPT_FILE', 'DEPLOY_SDF_SIDECAR'].includes(pa.action_type) && !rolePolicy.can_admin_studio) {
      throw Object.assign(new Error('Role lacks admin_studio permission'), { code: 'FORBIDDEN' });
    }

    let execResult = null;
    try {
      const p = pa.payload || {};
      if (pa.action_type === 'CREATE_RECORD') {
        const target = String(p.recordType || '').toLowerCase();
        if (!isAllowedRecordType(target)) throw new Error(`Disallowed record type: ${target}`);
        if (target === 'itemfulfillment') throw new Error('itemfulfillment must use TRANSFORM_RECORD from salesorder');
        const created = record.create({ type: target, isDynamic: true });
        applyFieldsAndSublists(created, p.fields, p.sublists);
        const newId = created.save();
        execResult = { recordType: target, recordId: String(newId), url: url.resolveRecord({ recordType: target, recordId: String(newId) }) };
      } else if (pa.action_type === 'TRANSFORM_RECORD') {
        const key = `${String(p.fromType).toLowerCase()}->${String(p.toType).toLowerCase()}`;
        if (!ALLOWED_TRANSFORMS[key]) throw new Error(`Unsupported transform: ${key}`);
        const transformed = record.transform({ fromType: p.fromType, fromId: p.fromId, toType: p.toType, isDynamic: true });
        applyFieldsAndSublists(transformed, p.fields, p.sublists);
        const newId = transformed.save();
        execResult = { fromType: p.fromType, fromId: String(p.fromId), recordType: p.toType, recordId: String(newId), url: url.resolveRecord({ recordType: p.toType, recordId: String(newId) }) };
      } else if (pa.action_type === 'UPDATE_RECORD') {
        const target = String(p.recordType || '').toLowerCase();
        if (!isAllowedRecordType(target)) throw new Error(`Disallowed record type: ${target}`);
        const existing = record.load({ type: target, id: p.recordId, isDynamic: true });
        applyFieldsAndSublists(existing, p.fields, p.sublists);
        const savedId = existing.save();
        execResult = { recordType: target, recordId: String(savedId), url: url.resolveRecord({ recordType: target, recordId: String(savedId) }) };
      } else if (pa.action_type === 'CREATE_SAVED_SEARCH') {
        const s = search.create({
          type: p.type,
          title: p.title,
          id: p.id || undefined,
          isPublic: Boolean(p.isPublic),
          filters: p.filters || [],
          columns: p.columns || []
        });
        const searchId = s.save();
        execResult = { searchId: String(searchId), title: p.title, url: `/app/common/search/searchresults.nl?searchid=${encodeURIComponent(searchId)}` };
      } else if (pa.action_type === 'SAVE_SCRIPT_FILE') {
        const fName = String(p.fileName || '').replace(/[^\w.\-]/g, '_');
        if (!/\.js$/i.test(fName)) throw new Error('Script file must end with .js');
        const createdFile = file.create({
          name: fName,
          fileType: file.Type.JAVASCRIPT,
          contents: String(p.contents || ''),
          folder: Number(p.folderId || -15),
          description: String(p.description || 'Generated by Ask NetSuite')
        });
        const fileId = createdFile.save();
        execResult = { fileId: String(fileId), fileName: fName, path: `/SuiteScripts/${fName}` };
      } else if (pa.action_type === 'DEPLOY_SDF_SIDECAR') {
        if (runtime.envType !== 'SANDBOX') {
          const err = new Error('Sidecar auto-deploy is strictly restricted to SANDBOX environments.');
          err.code = 'SANDBOX_ONLY';
          throw err;
        }
        if (!p.pack || p.pack.isAutoDeployable !== true) {
          const err = new Error('Change pack is not marked auto-deployable (e.g. Custom Forms require manual merge).');
          err.code = 'NOT_AUTO_DEPLOYABLE';
          throw err;
        }
        const settings = configService.getSettings();
        if (!settings.sidecar_url) {
          throw Object.assign(new Error('Sidecar URL is not configured in Settings.'), { code: 'SIDECAR_NOT_CONFIGURED' });
        }
        const headers = { 'Content-Type': 'application/json' };
        if (settings.sidecar_secret_id) {
          headers.Authorization = https.createSecureString({ input: `Bearer {${settings.sidecar_secret_id}}` });
        }
        const resp = https.post({
          url: settings.sidecar_url,
          headers,
          body: JSON.stringify({ mode: p.mode || 'validate', envType: runtime.envType, pack: p.pack })
        });
        execResult = { httpCode: resp.code, sidecarResponse: String(resp.body || '').slice(0, 500) };
      } else {
        throw new Error(`Unsupported action_type: ${pa.action_type}`);
      }

      rec.setValue({ fieldId: 'custrecord_askns_pa_status', value: 'EXECUTED' });
      rec.setValue({ fieldId: 'custrecord_askns_pa_result', value: JSON.stringify(execResult) });
      rec.save();
      writeAuditLog({
        user_id: currentUser.id,
        role_id: currentUser.roleId || currentUser.role,
        subsidiary_id: currentUser.subsidiary,
        action_type: pa.action_type,
        gov_used: startGov - runtime.getCurrentScript().getRemainingUsage(),
        summary: `Executed ${pa.action_type} on ${pa.target_type}`,
        target_ref: execResult.recordId || execResult.searchId || execResult.fileId || '',
        status: 'EXECUTED'
      });
      return { id: pa.id, status: 'EXECUTED', result: execResult };
    } catch (e) {
      const errObj = { error: e.message || String(e), code: e.name || e.code || 'EXEC_ERROR' };
      rec.setValue({ fieldId: 'custrecord_askns_pa_status', value: 'FAILED' });
      rec.setValue({ fieldId: 'custrecord_askns_pa_result', value: JSON.stringify(errObj) });
      rec.save();
      writeAuditLog({
        user_id: currentUser.id,
        role_id: currentUser.roleId || currentUser.role,
        subsidiary_id: currentUser.subsidiary,
        action_type: pa.action_type,
        summary: `Failed ${pa.action_type}: ${errObj.error}`,
        target_ref: pa.target_type,
        status: 'FAILED'
      });
      e.actionStatus = 'FAILED';
      e.actionResult = errObj;
      throw e;
    }
  }

  function rejectPendingAction(actionId, currentUser, reason) {
    const rec = record.load({ type: PENDING_REC, id: actionId });
    const pa = mapPending(rec);
    if (String(pa.owner_user) !== String(currentUser.id)) {
      throw Object.assign(new Error('Forbidden'), { code: 'FORBIDDEN' });
    }
    if (pa.status !== 'PENDING') {
      throw Object.assign(new Error(`Action already ${pa.status}`), { code: 'INVALID_STATE' });
    }
    rec.setValue({ fieldId: 'custrecord_askns_pa_status', value: 'REJECTED' });
    rec.setValue({ fieldId: 'custrecord_askns_pa_result', value: JSON.stringify({ reason: reason || 'Cancelled by user' }) });
    rec.save();
    writeAuditLog({
      user_id: currentUser.id,
      role_id: currentUser.roleId || currentUser.role,
      action_type: pa.action_type,
      summary: `Rejected ${pa.action_type} on ${pa.target_type}`,
      status: 'REJECTED'
    });
    return { id: pa.id, status: 'REJECTED' };
  }

  return {
    ALLOWED_RECORD_TYPES,
    ALLOWED_TRANSFORMS,
    isAllowedRecordType,
    normalizeFieldsAndSublists,
    coerceFieldValue,
    writeAuditLog,
    listAuditLogs,
    createPendingAction,
    getPendingAction,
    confirmPendingAction,
    rejectPendingAction
  };
});
