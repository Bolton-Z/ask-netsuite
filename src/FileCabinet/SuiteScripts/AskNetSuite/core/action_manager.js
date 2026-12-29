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

  const SEARCH_TYPE_ALIASES = {
    salesord: 'salesorder', sales_order: 'salesorder', 'sales order': 'salesorder',
    purchord: 'purchaseorder', purchase_order: 'purchaseorder', 'purchase order': 'purchaseorder',
    custinvc: 'invoice', customerinvoice: 'invoice',
    vendbill: 'vendorbill', vendor_bill: 'vendorbill', bill: 'vendorbill',
    itemship: 'itemfulfillment', item_fulfillment: 'itemfulfillment',
    itemrcpt: 'itemreceipt', item_receipt: 'itemreceipt',
    journal: 'journalentry', journal_entry: 'journalentry',
    custcred: 'creditmemo', credit_memo: 'creditmemo',
    vendcred: 'vendorcredit', vendor_credit: 'vendorcredit',
    cash_sale: 'cashsale',
    custpymt: 'customerpayment', customer_payment: 'customerpayment',
    inventory_item: 'inventoryitem'
  };
  const TXN_SEARCH_TYPES = {
    transaction: null,
    salesorder: 'SalesOrd',
    purchaseorder: 'PurchOrd',
    invoice: 'CustInvc',
    vendorbill: 'VendBill',
    journalentry: 'Journal',
    itemfulfillment: 'ItemShip',
    estimate: 'Estimate',
    cashsale: 'CashSale',
    creditmemo: 'CustCred',
    vendorcredit: 'VendCred',
    returnauthorization: 'RtnAuth',
    transferorder: 'TrnfrOrd'
  };
  const TXN_CODE_CANON = {
    salesord: 'SalesOrd', salesorder: 'SalesOrd',
    purchord: 'PurchOrd', purchaseorder: 'PurchOrd',
    custinvc: 'CustInvc', invoice: 'CustInvc',
    vendbill: 'VendBill', vendorbill: 'VendBill',
    journal: 'Journal', journalentry: 'Journal',
    itemship: 'ItemShip', itemfulfillment: 'ItemShip',
    estimate: 'Estimate',
    cashsale: 'CashSale',
    custcred: 'CustCred', creditmemo: 'CustCred',
    vendcred: 'VendCred', vendorcredit: 'VendCred',
    rtnauth: 'RtnAuth', returnauthorization: 'RtnAuth',
    trnfrord: 'TrnfrOrd', transferorder: 'TrnfrOrd'
  };
  const SELECT_SEARCH_FIELDS = new Set(['status', 'type', 'entity', 'name', 'customer', 'vendor', 'employee', 'salesrep', 'item', 'location', 'subsidiary', 'department', 'class', 'currency', 'terms', 'account', 'postingperiod', 'internalid', 'createdfrom']);
  const NUMERIC_SEARCH_FIELDS = new Set(['amount', 'total', 'fxamount', 'amountremaining', 'amountpaid', 'balance', 'overduebalance', 'creditlimit', 'quantity', 'rate', 'daysopen', 'daysoverdue']);
  const DATE_SEARCH_FIELDS = new Set(['trandate', 'duedate', 'datecreated', 'lastmodifieddate', 'shipdate', 'closedate']);
  const CHECKBOX_SEARCH_FIELDS = new Set(['mainline', 'taxline', 'shipping', 'cogs', 'posting', 'voided', 'isinactive', 'memorized']);
  const TXN_LINE_COLUMNS = new Set(['item', 'quantity', 'quantityshiprecv', 'quantitybilled', 'rate', 'linesequencenumber', 'line']);
  const TXN_COL_REMAP = {
    foreigntotal: 'total',
    foreignamountunpaid: 'amountremaining',
    entityname: 'entity',
    companyname: 'entity',
    statusname: 'statusref',
    id: 'internalid'
  };
  const STATUS_LABEL_MAP = {
    SalesOrd: {
      'pending approval': ['SalesOrd:A'], '待审批': ['SalesOrd:A'],
      'pending fulfillment': ['SalesOrd:B'], '待履行': ['SalesOrd:B'], '待发货': ['SalesOrd:B'],
      cancelled: ['SalesOrd:C'], '已取消': ['SalesOrd:C'],
      'partially fulfilled': ['SalesOrd:D'], '部分履行': ['SalesOrd:D'],
      'pending billing/partially fulfilled': ['SalesOrd:E'], '待开票/部分履行': ['SalesOrd:E'],
      'pending billing': ['SalesOrd:E', 'SalesOrd:F'], '待开票': ['SalesOrd:E', 'SalesOrd:F'],
      billed: ['SalesOrd:G'], 'fully billed': ['SalesOrd:G'], '已开票': ['SalesOrd:G'],
      closed: ['SalesOrd:H'], '已关闭': ['SalesOrd:H']
    },
    PurchOrd: {
      'pending supervisor approval': ['PurchOrd:A'], 'pending approval': ['PurchOrd:A'], '待审批': ['PurchOrd:A'],
      'pending receipt': ['PurchOrd:B'], '待收货': ['PurchOrd:B'],
      'partially received': ['PurchOrd:D'], '部分收货': ['PurchOrd:D'],
      'pending bill': ['PurchOrd:E', 'PurchOrd:F'], 'pending billing': ['PurchOrd:E', 'PurchOrd:F'], '待收票': ['PurchOrd:E', 'PurchOrd:F'], '待开票': ['PurchOrd:E', 'PurchOrd:F'],
      'fully billed': ['PurchOrd:G'], '已开票': ['PurchOrd:G'],
      closed: ['PurchOrd:H'], '已关闭': ['PurchOrd:H']
    },
    CustInvc: { open: ['CustInvc:A'], '未结': ['CustInvc:A'], 'paid in full': ['CustInvc:B'], '已付清': ['CustInvc:B'] },
    VendBill: { open: ['VendBill:A'], '未结': ['VendBill:A'], 'paid in full': ['VendBill:B'], '已付清': ['VendBill:B'] },
    Journal: { 'pending approval': ['Journal:A'], '待审批': ['Journal:A'], 'approved for posting': ['Journal:B'], '已审批': ['Journal:B'] }
  };
  const KNOWN_SEARCH_OP_RE = /^(is|isnot|anyof|noneof|contains|doesnotcontain|startswith|equalto|notequalto|greaterthan|greaterthanorequalto|lessthan|lessthanorequalto|between|notbetween|on|before|after|onorafter|onorbefore|noton|within|notwithin|isempty|isnotempty|allof|notallof|haskeywords|any|=|==|!=|<>|>|>=|<|<=|in|not\s+in|notin|like|eq|equals|ne|gt|gte|lt|lte)$/i;

  function stripOuterQuotes(v) {
    if (typeof v !== 'string') return v;
    const t = v.trim();
    if (t.length >= 2 && ((t[0] === "'" && t[t.length - 1] === "'") || (t[0] === '"' && t[t.length - 1] === '"'))) {
      return t.slice(1, -1).trim();
    }
    return t;
  }

  function normalizeSearchOp(fieldName, rawOp) {
    const f = String(fieldName || '').toLowerCase();
    const o = String(rawOp || 'is').trim().toLowerCase().replace(/\s+/g, ' ');
    let op = o;
    if (o === '=' || o === '==' || o === 'eq' || o === 'equals') op = 'is';
    else if (o === '!=' || o === '<>' || o === 'ne') op = 'isnot';
    else if (o === 'in') op = 'anyof';
    else if (o === 'not in' || o === 'notin') op = 'noneof';
    else if (o === '>' || o === 'gt') op = 'greaterthan';
    else if (o === '>=' || o === 'gte') op = 'greaterthanorequalto';
    else if (o === '<' || o === 'lt') op = 'lessthan';
    else if (o === '<=' || o === 'lte') op = 'lessthanorequalto';
    else if (o === 'like') op = 'contains';

    if (SELECT_SEARCH_FIELDS.has(f)) {
      if (op === 'is') op = 'anyof';
      else if (op === 'isnot') op = 'noneof';
    } else if (NUMERIC_SEARCH_FIELDS.has(f)) {
      if (op === 'is') op = 'equalto';
      else if (op === 'isnot') op = 'notequalto';
    } else if (DATE_SEARCH_FIELDS.has(f)) {
      if (op === 'is') op = 'on';
      else if (op === 'isnot') op = 'noton';
      else if (op === 'greaterthan') op = 'after';
      else if (op === 'greaterthanorequalto') op = 'onorafter';
      else if (op === 'lessthan') op = 'before';
      else if (op === 'lessthanorequalto') op = 'onorbefore';
      else if (op === 'between') op = 'within';
    }
    return op;
  }

  function parseFilterShorthand(str) {
    const s = String(str || '').trim();
    if (!s) return null;
    const inMatch = s.match(/^([a-z0-9_.]+)\s+(not\s+in|in)\s*\(([^)]*)\)$/i);
    if (inMatch) {
      const vals = inMatch[3].split(',').map((v) => stripOuterQuotes(v)).filter((v) => v !== '');
      return [inMatch[1].trim(), inMatch[2].toLowerCase().includes('not') ? 'noneof' : 'anyof', ...vals];
    }
    const symMatch = s.match(/^([a-z0-9_.]+)\s*(==|!=|<>|>=|<=|=|>|<)\s*(.+)$/i);
    if (symMatch) {
      return [symMatch[1].trim(), symMatch[2], stripOuterQuotes(symMatch[3])];
    }
    const unaryMatch = s.match(/^([a-z0-9_.]+)\s+(isempty|isnotempty)$/i);
    if (unaryMatch) {
      return [unaryMatch[1].trim(), unaryMatch[2].toLowerCase()];
    }
    const wordMatch = s.match(/^([a-z0-9_.]+)\s+(isnot|anyof|noneof|doesnotcontain|contains|startswith|greaterthanorequalto|greaterthan|lessthanorequalto|lessthan|equalto|notequalto|onorafter|onorbefore|notwithin|within|before|after|on|noton|like|is|eq|equals|ne|gt|gte|lt|lte|notin)\s+(.+)$/i);
    if (wordMatch) {
      const rawVal = wordMatch[3].trim();
      if (/^(anyof|noneof|notin)$/i.test(wordMatch[2]) && rawVal.includes(',')) {
        const vals = rawVal.split(',').map((v) => stripOuterQuotes(v)).filter((v) => v !== '');
        return [wordMatch[1].trim(), wordMatch[2], ...vals];
      }
      return [wordMatch[1].trim(), wordMatch[2], stripOuterQuotes(rawVal)];
    }
    return null;
  }

  function normalizeSearchFilterValue(field, val, txnCode, isSimulator) {
    const f = String(field || '').toLowerCase();
    if (CHECKBOX_SEARCH_FIELDS.has(f)) {
      const s = String(val ?? '').trim().toLowerCase();
      if (val === true || s === 'true' || s === 'yes' || s === 't' || s === '1') return ['T'];
      if (val === false || s === 'false' || s === 'no' || s === 'f' || s === '0') return ['F'];
    }
    if (!isSimulator && f === 'status' && txnCode) {
      const s = stripOuterQuotes(String(val ?? '')).trim();
      if (/^[A-Za-z]+:[A-Za-z0-9]$/.test(s)) return [s];
      if (/^[a-z]$/i.test(s)) return [`${txnCode}:${s.toUpperCase()}`];
      const lblMap = STATUS_LABEL_MAP[txnCode];
      if (lblMap) {
        const key = s.toLowerCase();
        if (lblMap[key]) return lblMap[key].slice();
      }
      return [s];
    }
    return [typeof val === 'string' ? stripOuterQuotes(val) : val];
  }

  function inferTxnCodeFromRawFilters(rawFilters) {
    if (!Array.isArray(rawFilters)) return null;
    for (const item of rawFilters) {
      if (Array.isArray(item)) {
        if (item.length >= 3 && typeof item[0] === 'string' && item[0].toLowerCase() === 'type') {
          const v = Array.isArray(item[2]) ? item[2][0] : item[2];
          const mapped = TXN_CODE_CANON[String(v || '').trim().toLowerCase()];
          if (mapped) return mapped;
        } else {
          const nested = inferTxnCodeFromRawFilters(item);
          if (nested) return nested;
        }
      } else if (typeof item === 'string') {
        const parsed = parseFilterShorthand(item);
        if (parsed && parsed[0].toLowerCase() === 'type' && parsed[2] !== undefined) {
          const mapped = TXN_CODE_CANON[String(parsed[2] || '').trim().toLowerCase()];
          if (mapped) return mapped;
        }
      } else if (isPlainObject(item)) {
        const nm = String(item.name || item.field || '').toLowerCase();
        if (nm === 'type') {
          const rawV = item.values !== undefined ? item.values : item.value;
          const v = Array.isArray(rawV) ? rawV[0] : rawV;
          const mapped = TXN_CODE_CANON[String(v || '').trim().toLowerCase()];
          if (mapped) return mapped;
        }
      }
    }
    return null;
  }

  function hasMainlineFilter(filters) {
    if (!Array.isArray(filters)) return false;
    for (const item of filters) {
      if (Array.isArray(item)) {
        if (item.length >= 2 && typeof item[0] === 'string' && item[0].toLowerCase() === 'mainline') return true;
        if (hasMainlineFilter(item)) return true;
      } else if (isPlainObject(item) && String(item.name || item.field || '').toLowerCase() === 'mainline') {
        return true;
      }
    }
    return false;
  }

  function normalizeSavedSearchSpec(rawSpec, options = {}) {
    const raw = rawSpec || {};
    const isSimulator = options.isSimulator !== undefined ? Boolean(options.isSimulator) : configService.isLocalSimulator();
    const rawType = String(raw.type || 'transaction').trim().toLowerCase();
    const type = SEARCH_TYPE_ALIASES[rawType] || rawType || 'transaction';
    const isTxnSearch = Object.prototype.hasOwnProperty.call(TXN_SEARCH_TYPES, type);

    // Columns
    let colsIn = raw.columns;
    if (typeof colsIn === 'string') {
      const parsedCols = safeParseJsonObj(colsIn, null);
      colsIn = Array.isArray(parsedCols) ? parsedCols : colsIn.split(',').map((c) => c.trim()).filter(Boolean);
    }
    if (!Array.isArray(colsIn)) colsIn = [];
    let columns = colsIn.map((c) => {
      if (typeof c === 'string') {
        const trimmed = c.trim();
        if (!trimmed) return null;
        if (!isSimulator && isTxnSearch && TXN_COL_REMAP[trimmed.toLowerCase()]) {
          return TXN_COL_REMAP[trimmed.toLowerCase()];
        }
        return trimmed;
      }
      if (isPlainObject(c) && c.name) {
        const nameStr = String(c.name).trim();
        const mapped = (!isSimulator && isTxnSearch && TXN_COL_REMAP[nameStr.toLowerCase()]) || nameStr;
        return Object.assign({}, c, { name: mapped });
      }
      return null;
    }).filter(Boolean);
    if (!columns.length) {
      columns = isTxnSearch ? ['tranid', 'entity', 'trandate', 'statusref', 'total', 'memo'] : ['internalid', 'entityid'];
    }

    // Filters
    let filtersIn = raw.filters;
    if (typeof filtersIn === 'string') {
      const t = filtersIn.trim();
      const parsed = safeParseJsonObj(t, null);
      filtersIn = parsed !== null ? parsed : (t ? [t] : []);
    }
    if (isPlainObject(filtersIn)) filtersIn = [filtersIn];
    if (!Array.isArray(filtersIn)) filtersIn = [];

    const isFlatSingleTuple = filtersIn.length >= 3
      && typeof filtersIn[0] === 'string'
      && /^[a-z0-9_.]+$/i.test(filtersIn[0].trim())
      && KNOWN_SEARCH_OP_RE.test(String(filtersIn[1] || '').trim());
    const topList = isFlatSingleTuple ? [filtersIn] : filtersIn;

    const txnCode = TXN_SEARCH_TYPES[type] || (type === 'transaction' ? inferTxnCodeFromRawFilters(topList) : null);

    const normalizeSingleClause = (tuple) => {
      const fieldRaw = String(tuple[0] || '').trim();
      if (!fieldRaw) return null;
      const op = normalizeSearchOp(fieldRaw, tuple[1]);
      if (op === 'isempty' || op === 'isnotempty') return [fieldRaw, op];
      const rawVals = tuple.slice(2).reduce((acc, v) => acc.concat(Array.isArray(v) ? v : [v]), []);
      if (!rawVals.length) return [fieldRaw, op];
      const expanded = [];
      const seen = new Set();
      for (const rv of rawVals) {
        const mappedList = normalizeSearchFilterValue(fieldRaw, rv, txnCode, isSimulator);
        for (const mv of mappedList) {
          const key = `${typeof mv}:${String(mv)}`;
          if (!seen.has(key)) {
            seen.add(key);
            expanded.push(mv);
          }
        }
      }
      return [fieldRaw, op, ...expanded];
    };

    const normalizeFilterExprList = (list) => {
      const out = [];
      for (const item of list) {
        if (typeof item === 'string') {
          const t = item.trim();
          if (!t) continue;
          if (/^(AND|OR)$/i.test(t)) {
            if (out.length && typeof out[out.length - 1] !== 'string') out.push(t.toUpperCase());
            continue;
          }
          const parsed = parseFilterShorthand(t);
          if (parsed) {
            const norm = normalizeSingleClause(parsed);
            if (norm) {
              if (out.length && typeof out[out.length - 1] !== 'string') out.push('AND');
              out.push(norm);
            }
          }
        } else if (isPlainObject(item)) {
          const nm = String(item.name || item.field || '').trim();
          if (!nm) continue;
          const rawOp = item.operator || item.op || 'is';
          const op = normalizeSearchOp(nm, rawOp);
          const rawV = item.values !== undefined ? item.values : item.value;
          const valsArr = rawV === undefined || rawV === null ? [] : (Array.isArray(rawV) ? rawV : [rawV]);
          const expanded = [];
          const seen = new Set();
          for (const rv of valsArr) {
            const mappedList = normalizeSearchFilterValue(nm, rv, txnCode, isSimulator);
            for (const mv of mappedList) {
              const key = `${typeof mv}:${String(mv)}`;
              if (!seen.has(key)) {
                seen.add(key);
                expanded.push(mv);
              }
            }
          }
          const clause = item.join
            ? Object.assign({}, item, { name: nm, operator: op, values: expanded.length === 1 ? expanded[0] : expanded })
            : [nm, op, ...expanded];
          if (out.length && typeof out[out.length - 1] !== 'string') out.push('AND');
          out.push(clause);
        } else if (Array.isArray(item)) {
          if (!item.length) continue;
          const isLeaf = item.length >= 2
            && typeof item[0] === 'string'
            && /^[a-z0-9_.]+$/i.test(item[0].trim())
            && KNOWN_SEARCH_OP_RE.test(String(item[1] || '').trim());
          const normalizedItem = isLeaf ? normalizeSingleClause(item) : normalizeFilterExprList(item);
          if (normalizedItem && normalizedItem.length) {
            if (out.length && typeof out[out.length - 1] !== 'string') out.push('AND');
            out.push(normalizedItem);
          }
        }
      }
      if (out.length && typeof out[out.length - 1] === 'string') out.pop();
      return out;
    };

    let filters = normalizeFilterExprList(topList);
    const hasLineCol = columns.some((c) => TXN_LINE_COLUMNS.has(String(typeof c === 'string' ? c : c.name).toLowerCase()));
    if (!isSimulator && isTxnSearch && type !== 'journalentry' && !hasMainlineFilter(filters) && !hasLineCol) {
      filters = filters.length ? [['mainline', 'is', 'T'], 'AND', ...filters] : [['mainline', 'is', 'T']];
    }

    const title = String(raw.title || 'Ask NetSuite Search').trim().slice(0, 100) || 'Ask NetSuite Search';
    let id;
    if (raw.id !== undefined && raw.id !== null && String(raw.id).trim() !== '') {
      let cleanId = String(raw.id).trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
      if (cleanId) {
        if (!cleanId.startsWith('customsearch')) cleanId = `customsearch_${cleanId}`;
        id = cleanId.slice(0, 40);
      }
    }

    return {
      type,
      title,
      id,
      isPublic: Boolean(raw.isPublic),
      filters,
      columns
    };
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
        const spec = normalizeSavedSearchSpec(p);
        const searchCols = spec.columns.map((c) => {
          if (typeof c === 'string') return search.createColumn ? search.createColumn({ name: c }) : c;
          return search.createColumn ? search.createColumn(c) : c;
        });
        const createOpts = {
          type: spec.type,
          title: spec.title,
          isPublic: Boolean(spec.isPublic),
          filters: spec.filters,
          columns: searchCols
        };
        if (spec.id) createOpts.id = spec.id;
        let savedTitle = spec.title;
        let searchId;
        try {
          searchId = search.create(createOpts).save();
        } catch (saveErr) {
          if (/already been saved|not unique|已保存|唯一/i.test(String((saveErr && saveErr.message) || saveErr))) {
            savedTitle = `${spec.title.slice(0, 90)} (${String(Date.now()).slice(-4)})`;
            const retryOpts = Object.assign({}, createOpts, { title: savedTitle });
            delete retryOpts.id;
            searchId = search.create(retryOpts).save();
          } else {
            throw saveErr;
          }
        }
        execResult = { searchId: String(searchId), title: savedTitle, url: `/app/common/search/searchresults.nl?searchid=${encodeURIComponent(searchId)}` };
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
    normalizeSavedSearchSpec,
    coerceFieldValue,
    writeAuditLog,
    listAuditLogs,
    createPendingAction,
    getPendingAction,
    confirmPendingAction,
    rejectPendingAction
  };
});
