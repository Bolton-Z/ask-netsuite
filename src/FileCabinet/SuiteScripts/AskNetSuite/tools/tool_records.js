/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', 'N/search', 'N/url', '../core/action_manager'], (record, search, url, actionManager) => {
  const FORBIDDEN_LIFECYCLE = /\b(void|close|delete|remove_record)\b/i;

  function getRecordDetail({ recordType, recordId }) {
    try {
      const type = String(recordType || '').toLowerCase();
      const rec = record.load({ type, id: recordId });
      const fields = {};
      for (const f of rec.getFields ? rec.getFields() : []) {
        const val = rec.getValue({ fieldId: f });
        if (val !== null && val !== undefined && typeof val !== 'object') fields[f] = val;
      }
      let statusText = fields.status || '';
      try {
        if (typeof rec.getText === 'function') {
          statusText = rec.getText({ fieldId: 'status' }) || statusText;
        }
      } catch (_) {}
      let entityText = fields.entityname || '';
      try {
        if (typeof rec.getText === 'function') {
          entityText = rec.getText({ fieldId: 'entity' }) || entityText;
        }
      } catch (_) {}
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
        tranid: fields.tranid || '',
        status: statusText,
        entityText,
        url: url.resolveRecord({ recordType: type, recordId: String(recordId) }),
        fields,
        items
      };
    } catch (e) {
      return {
        ok: false,
        recordType: String(recordType || '').toLowerCase(),
        recordId: String(recordId || ''),
        error: e.message || String(e)
      };
    }
  }

  const PROBE_TXN_TYPES = new Set([
    'salesorder', 'purchaseorder', 'invoice', 'vendorbill', 'cashsale', 'estimate', 'inventorytransfer'
  ]);

  function coerceOptionId(val) {
    const s = String(val);
    return /^\d+$/.test(s) ? Number(s) : val;
  }

  function probeTransactionDefaults(recType, fields) {
    const autoFilledDefaults = [];
    const availableLocations = [];
    const fieldLabels = {};
    if (!PROBE_TXN_TYPES.has(recType)) {
      return { autoFilledDefaults, availableLocations, fieldLabels };
    }
    const hasEntity = fields.entity !== undefined && fields.entity !== null && fields.entity !== '';
    const hasSub = fields.subsidiary !== undefined && fields.subsidiary !== null && fields.subsidiary !== '';
    if (!hasEntity && !hasSub) {
      return { autoFilledDefaults, availableLocations, fieldLabels };
    }

    try {
      const probe = record.create({ type: recType, isDynamic: true });
      if (fields.customform !== undefined && fields.customform !== null && fields.customform !== '') {
        try {
          probe.setValue({ fieldId: 'customform', value: actionManager.coerceFieldValue ? actionManager.coerceFieldValue('customform', fields.customform) : fields.customform });
        } catch (_) {}
      }
      if (hasEntity) {
        probe.setValue({ fieldId: 'entity', value: actionManager.coerceFieldValue ? actionManager.coerceFieldValue('entity', fields.entity) : fields.entity });
      }
      if (hasSub) {
        try {
          const nextSub = actionManager.coerceFieldValue ? actionManager.coerceFieldValue('subsidiary', fields.subsidiary) : fields.subsidiary;
          const curSub = probe.getValue({ fieldId: 'subsidiary' });
          if (curSub === null || curSub === undefined || String(curSub) !== String(nextSub)) {
            probe.setValue({ fieldId: 'subsidiary', value: nextSub });
          }
        } catch (_) {}
      }

      for (const f of ['location', 'department', 'class']) {
        const fld = typeof probe.getField === 'function' ? probe.getField({ fieldId: f }) : null;
        const rawOpts = fld && typeof fld.getSelectOptions === 'function' ? (fld.getSelectOptions() || []) : [];
        const opts = rawOpts.filter((o) => o && o.value !== '' && o.value !== null && o.value !== undefined);

        if (f === 'location') {
          for (const o of opts.slice(0, 15)) {
            availableLocations.push({ id: coerceOptionId(o.value), name: String(o.text || o.value) });
          }
        }

        const provided = fields[f];
        if (provided !== undefined && provided !== null && provided !== '') {
          const providedStr = String(provided).trim();
          const isNumeric = /^\d+$/.test(providedStr);
          if (isNumeric) {
            const matchById = opts.find((o) => String(o.value) === providedStr);
            if (matchById) fieldLabels[f] = String(matchById.text || matchById.value);
          } else {
            const lower = providedStr.toLowerCase();
            const matchExact = opts.find((o) => String(o.text || '').trim().toLowerCase() === lower);
            const matchPartial = matchExact || opts.find((o) => String(o.text || '').toLowerCase().includes(lower) || lower.includes(String(o.text || '').trim().toLowerCase()));
            if (matchPartial) {
              fields[f] = coerceOptionId(matchPartial.value);
              fieldLabels[f] = String(matchPartial.text || matchPartial.value);
            }
          }
          continue;
        }

        let curVal = null;
        try { curVal = probe.getValue({ fieldId: f }); } catch (_) {}
        const isMissing = curVal === null || curVal === undefined || curVal === '';
        const shouldFill = Boolean(fld && fld.isMandatory) || (f === 'location' && recType === 'salesorder');
        if (isMissing && shouldFill && opts.length > 0) {
          const val = coerceOptionId(opts[0].value);
          const label = String(opts[0].text || opts[0].value);
          fields[f] = val;
          fieldLabels[f] = label;
          autoFilledDefaults.push({ field: f, value: val, label });
        }
      }

      const missingMandatoryFields = [];
      const seenMissing = new Set();
      const extraCheckFields = ['subsidiary', 'currency', 'terms', 'account', 'transferlocation'];
      let dynamicFields = [];
      try { dynamicFields = typeof probe.getFields === 'function' ? (probe.getFields() || []) : []; } catch (_) {}
      const scanList = extraCheckFields.concat(dynamicFields.filter((id) => !extraCheckFields.includes(id) && !['location', 'department', 'class'].includes(id)).slice(0, 60));
      for (const mf of scanList) {
        if (missingMandatoryFields.length >= 12 || seenMissing.has(mf)) continue;
        if (fields[mf] !== undefined && fields[mf] !== null && fields[mf] !== '') continue;
        let mfObj = null;
        try { mfObj = typeof probe.getField === 'function' ? probe.getField({ fieldId: mf }) : null; } catch (_) {}
        if (!mfObj || !mfObj.isMandatory) continue;
        let mv = null;
        try { mv = probe.getValue({ fieldId: mf }); } catch (_) {}
        if (mv !== null && mv !== undefined && mv !== '') continue;
        seenMissing.add(mf);
        let sampleOptions = [];
        try {
          if (typeof mfObj.getSelectOptions === 'function') {
            sampleOptions = (mfObj.getSelectOptions() || [])
              .filter((o) => o && o.value !== '' && o.value !== null && o.value !== undefined)
              .slice(0, 5)
              .map((o) => ({ id: coerceOptionId(o.value), name: String(o.text || o.value) }));
          }
        } catch (_) {}
        missingMandatoryFields.push({ fieldId: mf, label: String(mfObj.label || mf), sampleOptions });
      }
      return { autoFilledDefaults, availableLocations, fieldLabels, missingMandatoryFields };
    } catch (_) {
      // Never block approval card creation if dynamic probe fails
    }
    return { autoFilledDefaults, availableLocations, fieldLabels, missingMandatoryFields: [] };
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
    const probeResult = probeTransactionDefaults(recType, fields);
    const changes = Object.entries(fields).map(([k, v]) => ({
      field: k,
      before: null,
      after: probeResult.fieldLabels[k] ? `${v} (${probeResult.fieldLabels[k]})` : v
    }));
    let summary = args.summary || `创建一条 ${recType} 记录`;
    if (probeResult.autoFilledDefaults.length > 0) {
      const note = probeResult.autoFilledDefaults.map((d) => `${d.field}=${d.label}(#${d.value})`).join('、');
      summary = `${summary}（已自动预选该子公司可用字段：${note}；如需更换请告知）`;
    }
    if (probeResult.missingMandatoryFields && probeResult.missingMandatoryFields.length > 0) {
      summary = `${summary} [注意：可能仍缺必填字段 ${probeResult.missingMandatoryFields.map((m) => m.fieldId).join(', ')}]`;
    }
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'CREATE_RECORD',
      targetType: recType,
      preview: {
        title: `新建 ${recType.toUpperCase()} 单据草稿`,
        summary,
        changes,
        sublists
      },
      payload: { recordType: recType, fields, sublists }
    });
    const out = { ok: true, pendingAction: pa };
    if (probeResult.autoFilledDefaults.length > 0) out.autoFilledDefaults = probeResult.autoFilledDefaults;
    if (probeResult.availableLocations.length > 0) out.availableLocations = probeResult.availableLocations;
    if (probeResult.missingMandatoryFields && probeResult.missingMandatoryFields.length > 0) out.missingMandatoryFields = probeResult.missingMandatoryFields;
    return out;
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
      { field: 'entity', before: null, after: (typeof src.getText === 'function' && src.getText({ fieldId: 'entity' })) || src.getValue({ fieldId: 'entityname' }) || src.getValue({ fieldId: 'entity' }) },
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

  const DRY_RUN_TEXT_FIELDS = new Set(['entity', 'status', 'statusref', 'subsidiary', 'location', 'currency', 'item', 'type', 'salesrep', 'department', 'class', 'terms']);

  function proposeCreateSavedSearch(args, ctx) {
    if (!ctx.rolePolicy.can_save_search) {
      return { ok: false, code: 'FORBIDDEN', error: '当前角色未开启 Saved Search 保存权限' };
    }
    const spec = actionManager.normalizeSavedSearchSpec({
      type: args.type,
      title: args.title,
      id: args.id,
      isPublic: args.isPublic,
      filters: args.filters,
      columns: args.columns
    });
    const colNames = spec.columns.map((c) => (typeof c === 'string' ? c : c.name));
    const searchCols = spec.columns.map((c) => {
      if (typeof c === 'string') return search.createColumn ? search.createColumn({ name: c }) : c;
      return search.createColumn ? search.createColumn(c) : c;
    });

    // 5-row dry-run preview; fail fast without creating a doomed approval card
    let dryRunRows = [];
    try {
      const dry = search.create({ type: spec.type, filters: spec.filters, columns: searchCols });
      const range = dry.run().getRange({ start: 0, end: 5 });
      dryRunRows = range.map((r) => {
        const obj = { id: r.id };
        for (let i = 0; i < colNames.length; i++) {
          const colName = colNames[i];
          const colRef = searchCols[i];
          let val = null;
          let txt = '';
          if (DRY_RUN_TEXT_FIELDS.has(String(colName).toLowerCase())) {
            try { txt = r.getText ? r.getText(colRef) : ''; } catch (_) {
              try { txt = r.getText ? r.getText(colName) : ''; } catch (__) { txt = ''; }
            }
          }
          try { val = r.getValue(colRef); } catch (_) {
            try { val = r.getValue(colName); } catch (__) { val = null; }
          }
          obj[colName] = txt || val;
        }
        return obj;
      });
    } catch (e) {
      return {
        ok: false,
        code: 'SAVED_SEARCH_DRY_RUN_FAILED',
        error: e.message || String(e),
        normalizedType: spec.type,
        normalizedFilters: spec.filters,
        normalizedColumns: spec.columns,
        hint: 'Saved Search dry-run failed — DO NOT give up; fix invalid column/filter IDs and retry propose_create_saved_search. Use valid N/search column IDs (e.g. tranid, entity, trandate, statusref, amount, total, amountremaining, memo) and filter expressions like [["mainline","is","T"],"AND",["status","anyof","SalesOrd:E","SalesOrd:F"]]. Status codes: SalesOrd A=Pending Approval, B=Pending Fulfillment, D=Partially Fulfilled, E=Pending Billing/Partially Fulfilled, F=Pending Billing, G=Billed, H=Closed; PurchOrd A=Pending Approval, B=Pending Receipt, D=Partially Received, E=Pending Billing/Partially Received, F=Pending Bill; CustInvc:A=Open; VendBill:A=Open.'
      };
    }

    const colLabels = spec.columns.map((c) => (typeof c === 'string' ? c : c.name));
    const pa = actionManager.createPendingAction({
      currentUser: ctx.currentUser,
      sessionId: ctx.sessionId,
      actionType: 'CREATE_SAVED_SEARCH',
      targetType: spec.type,
      preview: {
        title: `保存 Saved Search: ${spec.title}`,
        summary: `类型 ${spec.type}，预演命中样本 ${dryRunRows.length} 条`,
        changes: [
          { field: 'title', before: null, after: spec.title },
          { field: 'type', before: null, after: spec.type },
          { field: 'columns', before: null, after: colLabels.join(', ') },
          { field: 'filters', before: null, after: JSON.stringify(spec.filters) }
        ],
        dryRunRows
      },
      payload: { type: spec.type, title: spec.title, id: spec.id, isPublic: spec.isPublic, filters: spec.filters, columns: spec.columns }
    });
    return { ok: true, pendingAction: pa, dryRunCount: dryRunRows.length };
  }

  function describeRecordFields({ recordType, entityId, subsidiaryId } = {}) {
    const recType = String(recordType || '').toLowerCase().trim();
    if (!recType || !actionManager.isAllowedRecordType(recType)) {
      return { ok: false, error: `不支持的记录类型: ${recType || '(empty)'}` };
    }
    try {
      const probe = record.create({ type: recType, isDynamic: true });
      if (entityId !== undefined && entityId !== null && entityId !== '') {
        try {
          probe.setValue({ fieldId: 'entity', value: actionManager.coerceFieldValue ? actionManager.coerceFieldValue('entity', entityId) : entityId });
        } catch (_) {}
      }
      if (subsidiaryId !== undefined && subsidiaryId !== null && subsidiaryId !== '') {
        try {
          const nextSub = actionManager.coerceFieldValue ? actionManager.coerceFieldValue('subsidiary', subsidiaryId) : subsidiaryId;
          const curSub = probe.getValue({ fieldId: 'subsidiary' });
          if (curSub === null || curSub === undefined || String(curSub) !== String(nextSub)) {
            probe.setValue({ fieldId: 'subsidiary', value: nextSub });
          }
        } catch (_) {}
      }

      const keyOrder = ['entity', 'subsidiary', 'location', 'department', 'class', 'currency', 'terms', 'trandate', 'memo', 'account', 'transferlocation'];
      const dynamicIds = typeof probe.getFields === 'function' ? (probe.getFields() || []) : [];
      const customMandatoryCandidates = dynamicIds.filter((id) => !keyOrder.includes(id) && String(id).startsWith('cust')).slice(0, 60);
      const inspectIds = keyOrder.concat(customMandatoryCandidates);

      const mandatoryFields = [];
      const optionalKeyFields = [];
      const availableLocations = [];
      const seen = new Set();

      for (const fieldId of inspectIds) {
        if (seen.has(fieldId)) continue;
        seen.add(fieldId);
        let fld = null;
        try { fld = typeof probe.getField === 'function' ? probe.getField({ fieldId }) : null; } catch (_) {}
        if (!fld) continue;
        let opts = [];
        try {
          if (typeof fld.getSelectOptions === 'function') {
            opts = (fld.getSelectOptions() || [])
              .filter((o) => o && o.value !== '' && o.value !== null && o.value !== undefined)
              .map((o) => ({ id: coerceOptionId(o.value), name: String(o.text || o.value) }));
          }
        } catch (_) {}
        if (fieldId === 'location') {
          for (const o of opts.slice(0, 20)) availableLocations.push(o);
        }
        let defaultValue = null;
        try { defaultValue = probe.getValue({ fieldId }); } catch (_) {}
        const info = {
          fieldId,
          label: String(fld.label || fieldId),
          isMandatory: Boolean(fld.isMandatory),
          defaultValue: (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== 'object') ? defaultValue : null,
          sampleOptions: opts.slice(0, 8)
        };
        if (fld.isMandatory && mandatoryFields.length < 20) {
          mandatoryFields.push(info);
        } else if (keyOrder.includes(fieldId)) {
          optionalKeyFields.push(info);
        }
      }

      return {
        ok: true,
        recordType: recType,
        mandatoryFields,
        optionalKeyFields,
        availableLocations,
        sublists: ['item', 'expense', 'line']
      };
    } catch (e) {
      return { ok: false, recordType: recType, error: e.message || String(e) };
    }
  }

  return {
    getRecordDetail,
    describeRecordFields,
    proposeCreateRecord,
    proposeTransformRecord,
    proposeUpdateRecord,
    proposeCreateSavedSearch
  };
});
