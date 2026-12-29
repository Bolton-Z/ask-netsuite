/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', 'N/search', 'N/url', '../core/action_manager'], (record, search, url, actionManager) => {
  const FORBIDDEN_LIFECYCLE = /\b(void|close|delete|remove_record)\b/i;

  function getRecordDetail({ recordType, recordId }) {
    const type = String(recordType || '').toLowerCase();
    const rec = record.load({ type, id: recordId });
    const fields = {};
    for (const f of rec.getFields ? rec.getFields() : []) {
      const val = rec.getValue({ fieldId: f });
      if (val !== null && val !== undefined && typeof val !== 'object') fields[f] = val;
    }
    const items = [];
    try {
      const count = rec.getLineCount({ sublistId: 'item' });
      for (let i = 0; i < Math.min(count, 50); i++) {
        items.push({
          line: i,
          item: rec.getSublistValue({ sublistId: 'item', fieldId: 'item', line: i }),
          itemname: rec.getSublistValue({ sublistId: 'item', fieldId: 'itemname', line: i }),
          quantity: rec.getSublistValue({ sublistId: 'item', fieldId: 'quantity', line: i }),
          rate: rec.getSublistValue({ sublistId: 'item', fieldId: 'rate', line: i }),
          amount: rec.getSublistValue({ sublistId: 'item', fieldId: 'amount', line: i })
        });
      }
    } catch (_) { /* no item sublist */ }
    return {
      ok: true,
      recordType: type,
      recordId: String(recordId),
      url: url.resolveRecord({ recordType: type, recordId: String(recordId) }),
      fields,
      items
    };
  }

  function proposeCreateRecord(args, ctx) {
    if (!ctx.rolePolicy.can_write_records) {
      return { ok: false, code: 'FORBIDDEN', error: '当前角色未开启单据创建权限' };
    }
    const recType = String(args.recordType || '').toLowerCase();
    if (!actionManager.isAllowedRecordType(recType)) {
      return { ok: false, error: `不支持的记录类型: ${recType}` };
    }
    if (recType === 'itemfulfillment') {
      return { ok: false, code: 'USE_TRANSFORM', error: 'itemfulfillment 无法直接新建，请改用 propose_transform_record 从 salesorder 转换生成。' };
    }
    if (FORBIDDEN_LIFECYCLE.test(String(args.operation || ''))) {
      return { ok: false, code: 'UNSUPPORTED_OPERATION', error: 'V1 不支持作废/关闭/删除操作。' };
    }
    const normalized = actionManager.normalizeFieldsAndSublists(args.fields, args.sublists);
    const fields = normalized.fields;
    const sublists = normalized.sublists;
    const changes = Object.entries(fields).map(([k, v]) => ({ field: k, before: null, after: v }));
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'CREATE_RECORD',
      targetType: recType,
      preview: {
        title: `新建 ${recType.toUpperCase()} 单据草稿`,
        summary: args.summary || `创建一条 ${recType} 记录`,
        changes,
        sublists
      },
      payload: { recordType: recType, fields, sublists }
    });
    return { ok: true, pendingAction: pa };
  }

  function proposeTransformRecord(args, ctx) {
    if (!ctx.rolePolicy.can_write_records) {
      return { ok: false, code: 'FORBIDDEN', error: '当前角色未开启单据转换权限' };
    }
    const fromType = String(args.fromType || '').toLowerCase();
    const toType = String(args.toType || '').toLowerCase();
    const key = `${fromType}->${toType}`;
    if (!actionManager.ALLOWED_TRANSFORMS[key]) {
      return { ok: false, error: `不支持的单据转换路径: ${key}` };
    }
    const src = record.load({ type: fromType, id: args.fromId });
    const srcLabel = src.getValue({ fieldId: 'tranid' }) || `${fromType}#${args.fromId}`;
    const normalized = actionManager.normalizeFieldsAndSublists(args.fields, args.sublists);
    const changes = [
      { field: 'createdfrom', before: null, after: srcLabel },
      { field: 'entity', before: null, after: src.getValue({ fieldId: 'entityname' }) || src.getValue({ fieldId: 'entity' }) },
      ...Object.entries(normalized.fields).map(([k, v]) => ({ field: k, before: null, after: v }))
    ];
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'TRANSFORM_RECORD',
      targetType: `${fromType}->${toType}`,
      preview: {
        title: `单据转换: ${srcLabel} → ${toType.toUpperCase()}`,
        summary: args.summary || `基于 ${srcLabel} 转换生成 ${toType}`,
        changes,
        sublists: normalized.sublists
      },
      payload: { fromType, fromId: args.fromId, toType, fields: normalized.fields, sublists: normalized.sublists }
    });
    return { ok: true, pendingAction: pa };
  }

  function proposeUpdateRecord(args, ctx) {
    if (!ctx.rolePolicy.can_write_records) {
      return { ok: false, code: 'FORBIDDEN', error: '当前角色未开启单据编辑权限' };
    }
    const recType = String(args.recordType || '').toLowerCase();
    if (!actionManager.isAllowedRecordType(recType)) {
      return { ok: false, error: `不支持的记录类型: ${recType}` };
    }
    if (FORBIDDEN_LIFECYCLE.test(String(args.operation || ''))) {
      return { ok: false, code: 'UNSUPPORTED_OPERATION', error: 'V1 不支持作废/关闭/删除操作。' };
    }
    const existing = record.load({ type: recType, id: args.recordId });
    const normalized = actionManager.normalizeFieldsAndSublists(args.fields, args.sublists);
    const changes = [];
    for (const [k, afterVal] of Object.entries(normalized.fields)) {
      changes.push({ field: k, before: existing.getValue({ fieldId: k }), after: afterVal });
    }
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'UPDATE_RECORD',
      targetType: `${recType}#${args.recordId}`,
      preview: {
        title: `更新 ${recType.toUpperCase()} #${args.recordId}`,
        summary: args.summary || `修改 ${changes.length} 个字段`,
        changes,
        sublists: normalized.sublists
      },
      payload: { recordType: recType, recordId: args.recordId, fields: normalized.fields, sublists: normalized.sublists }
    });
    return { ok: true, pendingAction: pa };
  }

  function proposeCreateSavedSearch(args, ctx) {
    if (!ctx.rolePolicy.can_save_search) {
      return { ok: false, code: 'FORBIDDEN', error: '当前角色未开启 Saved Search 保存权限' };
    }
    const sType = String(args.type || 'transaction');
    const title = String(args.title || 'Ask NetSuite Search');
    const filters = Array.isArray(args.filters) ? args.filters : [];
    const columns = Array.isArray(args.columns) ? args.columns : [];

    // 5-row dry-run preview before creating approval card
    let dryRunRows = [];
    try {
      const colNames = columns.map((c) => (typeof c === 'string' ? c : c.name));
      const searchCols = colNames.map((n, idx) => (typeof columns[idx] === 'string'
        ? (search.createColumn ? search.createColumn({ name: n }) : n)
        : columns[idx]));
      const dry = search.create({ type: sType, filters, columns: searchCols });
      const range = dry.run().getRange({ start: 0, end: 5 });
      dryRunRows = range.map((r) => {
        const obj = { id: r.id };
        for (let i = 0; i < colNames.length; i++) {
          obj[colNames[i]] = r.getValue(searchCols[i]);
        }
        return obj;
      });
    } catch (e) {
      dryRunRows = [{ error: e.message }];
    }

    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'CREATE_SAVED_SEARCH',
      targetType: sType,
      preview: {
        title: `保存 Saved Search: ${title}`,
        summary: `类型 ${sType}，预演命中样本 ${dryRunRows.length} 条`,
        changes: [
          { field: 'title', before: null, after: title },
          { field: 'type', before: null, after: sType },
          { field: 'columns', before: null, after: columns.join(', ') },
          { field: 'filters', before: null, after: JSON.stringify(filters) }
        ],
        dryRunRows
      },
      payload: { type: sType, title, id: args.id, isPublic: Boolean(args.isPublic), filters, columns }
    });
    return { ok: true, pendingAction: pa, dryRunCount: dryRunRows.length };
  }

  return {
    getRecordDetail,
    proposeCreateRecord,
    proposeTransformRecord,
    proposeUpdateRecord,
    proposeCreateSavedSearch
  };
});
