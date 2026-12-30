'use strict';

const crypto = require('node:crypto');
const https = require('node:https');
const { URL } = require('node:url');
const { createInitialState } = require('./seed-data');

/**
 * High-fidelity mock of NetSuite SuiteScript 2.1 `N/*` modules.
 * Mirrors real NetSuite governance, concurrency, record.transform requirements,
 * and SuiteQL semantics so production code runs identically in Node.js and NetSuite.
 */
function createMockNsEnv(options = {}) {
  const state = options.initialState || createInitialState();
  let llmHandler = options.llmHandler || null;
  let httpsHandler = options.httpsHandler || null;
  const allowRealHttp = Boolean(options.allowRealHttp);
  let activeGenerateCalls = 0;
  let activeEmbedCalls = 0;
  let forceParallelError = false;

  function consumeGov(amount, opName) {
    if (state.governanceRemaining < amount) {
      const err = new Error(`SSS_USAGE_LIMIT_EXCEEDED: ${opName} requires ${amount} governance units, remaining ${state.governanceRemaining}`);
      err.name = 'SSS_USAGE_LIMIT_EXCEEDED';
      throw err;
    }
    state.governanceRemaining -= amount;
  }

  function makeNsError(name, message) {
    const err = new Error(message);
    err.name = name;
    return err;
  }

  // --- Minimal in-memory SuiteQL engine ---
  function splitSqlColumns(colsStr) {
    const out = [];
    let buf = '';
    let depth = 0;
    let inQuote = false;
    for (let i = 0; i < colsStr.length; i++) {
      const ch = colsStr[i];
      if (ch === "'" && colsStr[i - 1] !== '\\') inQuote = !inQuote;
      if (!inQuote) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) {
          out.push(buf.trim());
          buf = '';
          continue;
        }
      }
      buf += ch;
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
  }

  function parseLiteral(tok) {
    const t = tok.trim();
    if (/^'.*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if (/^true$/i.test(t)) return true;
    if (/^false$/i.test(t)) return false;
    if (/^null$/i.test(t)) return null;
    return t;
  }

  function unwrapSqlExpr(expr) {
    let s = String(expr || '').trim();
    for (let i = 0; i < 3; i++) {
      const upperM = s.match(/^UPPER\s*\(([\s\S]+)\)$/i);
      if (upperM) { s = upperM[1].trim(); continue; }
      const dfM = s.match(/^BUILTIN\.DF\s*\(([\s\S]+)\)$/i);
      if (dfM) { s = dfM[1].trim(); continue; }
      break;
    }
    return s;
  }

  function getField(row, fieldName) {
    if (!fieldName) return undefined;
    const unwrapped = unwrapSqlExpr(fieldName);
    const key = unwrapped.replace(/^[a-z0-9_]+\./i, '').trim().toLowerCase();
    for (const k of Object.keys(row)) {
      if (k.toLowerCase() === key) return row[k];
    }
    // Real NetSuite SuiteQL column alias fallbacks
    if (key === 'altname') return row.companyname ?? row.entityname ?? row.name;
    if (key === 'companyname') return row.companyname ?? row.entityname;
    if (key === 'foreigntotal') return row.total;
    if (key === 'foreignamountunpaid') return row.amountremaining;
    if (key === 'balancesearch') return row.balance ?? 0;
    if (key === 'overduebalancesearch') return row.overduebalance ?? 0;
    if (key === 'unbilledorders' || key === 'unbilledorderssearch') return row.unbilledorders ?? 0;
    if (key === 'oncredithold') return row.oncredithold ?? 'F';
    if (key === 'currency') return row.currency ?? 'CNY';
    return undefined;
  }

  function evalCond(row, cond) {
    const c = cond.trim();
    if (!c) return true;
    if (/^1\s*=\s*1$/.test(c)) return true;
    const inMatch = c.match(/^([\w.()]+)\s+IN\s*\(([^)]+)\)$/i);
    if (inMatch) {
      const v = getField(row, inMatch[1]);
      const vals = inMatch[2].split(',').map((s) => parseLiteral(s));
      return vals.some((item) => String(item).toLowerCase() === String(v).toLowerCase());
    }
    const isNull = c.match(/^([\w.()]+)\s+IS\s+NULL$/i);
    if (isNull) return getField(row, isNull[1]) == null;
    const notNull = c.match(/^([\w.()]+)\s+IS\s+NOT\s+NULL$/i);
    if (notNull) return getField(row, notNull[1]) != null;
    const likeMatch = c.match(/^((?:UPPER\s*\(\s*)?[\w.]+(?:\s*\))?)\s+(NOT\s+)?LIKE\s+(?:UPPER\s*\(\s*)?'([^']*)'(?:\s*\))?$/i);
    if (likeMatch) {
      const val = String(getField(row, likeMatch[1]) || '').toLowerCase();
      const pat = likeMatch[3].toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
      const matched = new RegExp(`^${pat}$`).test(val);
      return likeMatch[2] ? !matched : matched;
    }
    const cmpMatch = c.match(/^([\w.()]+)\s*(=|!=|<>|>=|<=|>|<)\s*(.+)$/);
    if (cmpMatch) {
      const left = getField(row, cmpMatch[1]);
      const op = cmpMatch[2];
      const right = parseLiteral(cmpMatch[3]);
      const normBoolFlag = (v) => {
        if (v === true) return 't';
        if (v === false) return 'f';
        const s = String(v ?? '').toLowerCase();
        if (s === 'true' || s === 't') return 't';
        if (s === 'false' || s === 'f') return 'f';
        return s;
      };
      let ln;
      let rn;
      if ((typeof left === 'boolean' || typeof right === 'boolean') && (op === '=' || op === '!=' || op === '<>')) {
        ln = normBoolFlag(left);
        rn = normBoolFlag(right);
      } else {
        ln = typeof left === 'number' || (typeof right === 'number' && !isNaN(Number(left))) ? Number(left) : String(left ?? '').toLowerCase();
        rn = typeof right === 'number' && typeof ln === 'number' ? right : String(right ?? '').toLowerCase();
      }
      switch (op) {
        case '=': return ln === rn;
        case '!=':
        case '<>': return ln !== rn;
        case '>': return ln > rn;
        case '>=': return ln >= rn;
        case '<': return ln < rn;
        case '<=': return ln <= rn;
        default: return false;
      }
    }
    return true;
  }

  function runInMemorySql(sqlText, params = []) {
    let sql = String(sqlText || '').trim().replace(/;\s*$/, '');
    // Substitute positional ? params safely
    let pIdx = 0;
    sql = sql.replace(/\?/g, () => {
      const v = params[pIdx++];
      if (typeof v === 'number') return String(v);
      return `'${String(v ?? '').replace(/'/g, "''")}'`;
    });

    // Extract FETCH FIRST N ROWS ONLY or ROWNUM
    let limit = null;
    const fetchMatch = sql.match(/\s+FETCH\s+FIRST\s+(\d+)\s+ROWS?\s+ONLY\s*$/i);
    if (fetchMatch) {
      limit = Number(fetchMatch[1]);
      sql = sql.slice(0, fetchMatch.index).trim();
    }

    const fromMatch = sql.match(/^SELECT\s+([\s\S]+?)\s+FROM\s+([\w]+)(?:\s+(?:AS\s+)?(?!WHERE\b|GROUP\b|ORDER\b|LEFT\b|RIGHT\b|INNER\b|FULL\b|JOIN\b)[\w]+)?([\s\S]*)$/i);
    if (!fromMatch) {
      return [];
    }
    const selectClause = fromMatch[1].trim();
    const tableName = fromMatch[2].toLowerCase();
    let rest = fromMatch[3].trim();

    // Strip simple LEFT/INNER JOIN clauses by keeping primary table (seeded rows are denormalized with entityname/locationname/itemname)
    rest = rest.replace(/(?:LEFT|RIGHT|INNER|FULL)?\s*(?:OUTER\s+)?JOIN\s+[\w]+(?:\s+(?:AS\s+)?[\w]+)?\s+ON\s+[^WGO]+?(?=(?:WHERE|GROUP\s+BY|ORDER\s+BY|$))/gi, ' ');

    let whereClause = '';
    let groupByClause = '';
    let orderByClause = '';

    const orderIdx = rest.search(/\bORDER\s+BY\b/i);
    if (orderIdx >= 0) {
      orderByClause = rest.slice(orderIdx).replace(/^ORDER\s+BY\s+/i, '').trim();
      rest = rest.slice(0, orderIdx).trim();
    }
    const groupIdx = rest.search(/\bGROUP\s+BY\b/i);
    if (groupIdx >= 0) {
      groupByClause = rest.slice(groupIdx).replace(/^GROUP\s+BY\s+/i, '').trim();
      rest = rest.slice(0, groupIdx).trim();
    }
    const whereIdx = rest.search(/\bWHERE\b/i);
    if (whereIdx >= 0) {
      whereClause = rest.slice(whereIdx).replace(/^WHERE\s+/i, '').trim();
    }

    const rawTable = state.tables[tableName] || state.customRecords[tableName] || [];
    let rows = rawTable.map((r) => ({ ...r }));

    // Alias entity table -> union customers & vendors
    if (tableName === 'entity' && rawTable.length === 0) {
      rows = [
        ...state.tables.customer.map((c) => ({ ...c, fullname: c.companyname, type: 'Customer' })),
        ...state.tables.vendor.map((v) => ({ ...v, fullname: v.companyname, type: 'Vendor' }))
      ];
    }

    if (whereClause) {
      const andParts = whereClause.split(/\s+AND\s+/i);
      rows = rows.filter((row) => andParts.every((part) => {
        const clean = part.replace(/^\(|\)$/g, '').trim();
        if (/\s+OR\s+/i.test(clean)) {
          return clean.split(/\s+OR\s+/i).some((op) => evalCond(row, op.trim()));
        }
        return evalCond(row, clean);
      }));
    }

    const cols = splitSqlColumns(selectClause);
    const hasAgg = cols.some((c) => /\b(COUNT|SUM|AVG|MAX|MIN)\s*\(/i.test(c));

    let projected;
    if (groupByClause || hasAgg) {
      const groupKeys = groupByClause ? splitSqlColumns(groupByClause).map((k) => k.replace(/^[a-z0-9_]+\./i, '').trim().toLowerCase()) : [];
      const groups = new Map();
      for (const r of rows) {
        const gKey = groupKeys.map((k) => String(getField(r, k) ?? '')).join('|');
        if (!groups.has(gKey)) groups.set(gKey, []);
        groups.get(gKey).push(r);
      }
      if (groups.size === 0 && !groupByClause) {
        groups.set('', []);
      }
      projected = [];
      for (const gRows of groups.values()) {
        const obj = {};
        for (const colExpr of cols) {
          const aliasMatch = colExpr.match(/^([\s\S]+?)(?:\s+AS\s+|\s+)([a-z_][a-z0-9_]*)$/i);
          const expr = aliasMatch ? aliasMatch[1].trim() : colExpr.trim();
          const alias = aliasMatch ? aliasMatch[2] : colExpr.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '').toLowerCase();
          const aggMatch = expr.match(/^(COUNT|SUM|AVG|MAX|MIN)\s*\(\s*(\*|[\w.]+)\s*\)$/i);
          if (aggMatch) {
            const fn = aggMatch[1].toUpperCase();
            const target = aggMatch[2];
            if (fn === 'COUNT') {
              obj[alias] = target === '*' ? gRows.length : gRows.filter((r) => getField(r, target) != null).length;
            } else {
              const nums = gRows.map((r) => Number(getField(r, target) || 0));
              if (fn === 'SUM') obj[alias] = nums.reduce((a, b) => a + b, 0);
              if (fn === 'AVG') obj[alias] = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
              if (fn === 'MAX') obj[alias] = nums.length ? Math.max(...nums) : null;
              if (fn === 'MIN') obj[alias] = nums.length ? Math.min(...nums) : null;
            }
          } else {
            obj[alias] = gRows.length ? getField(gRows[0], expr) : null;
          }
        }
        projected.push(obj);
      }
    } else if (selectClause === '*') {
      projected = rows;
    } else {
      projected = rows.map((r) => {
        const obj = {};
        for (const colExpr of cols) {
          if (colExpr.trim() === '*') {
            Object.assign(obj, r);
            continue;
          }
          const aliasMatch = colExpr.match(/^([\s\S]+?)\s+(?:AS\s+)?([a-z_][a-z0-9_]*)$/i);
          if (aliasMatch && !/^[a-z_][a-z0-9_.]*$/i.test(colExpr.trim())) {
            obj[aliasMatch[2]] = getField(r, aliasMatch[1]);
          } else if (aliasMatch && /\s+AS\s+/i.test(colExpr)) {
            obj[aliasMatch[2]] = getField(r, aliasMatch[1]);
          } else if (aliasMatch && aliasMatch[1].includes('.')) {
            obj[aliasMatch[2]] = getField(r, aliasMatch[1]);
          } else {
            const key = colExpr.replace(/^[a-z0-9_]+\./i, '').trim();
            obj[key] = getField(r, colExpr);
          }
        }
        return obj;
      });
    }

    if (orderByClause) {
      const orders = splitSqlColumns(orderByClause).map((o) => {
        const m = o.trim().match(/^([\w.]+)(?:\s+(ASC|DESC))?$/i);
        return { field: m ? m[1] : o.trim(), desc: m && m[2] ? m[2].toUpperCase() === 'DESC' : false };
      });
      projected.sort((a, b) => {
        for (const ord of orders) {
          const av = getField(a, ord.field);
          const bv = getField(b, ord.field);
          if (av === bv) continue;
          const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av ?? '').localeCompare(String(bv ?? ''));
          return ord.desc ? -cmp : cmp;
        }
        return 0;
      });
    }

    if (limit !== null && limit >= 0) {
      projected = projected.slice(0, limit);
    }
    return projected;
  }

  // --- Record Store Helper ---
  const RECORD_TO_TABLE = {
    customer: 'customer',
    vendor: 'vendor',
    item: 'item',
    inventoryitem: 'item',
    noninventoryitem: 'item',
    serviceitem: 'item',
    salesorder: 'transaction',
    purchaseorder: 'transaction',
    invoice: 'transaction',
    vendorbill: 'transaction',
    itemfulfillment: 'transaction',
    inventorytransfer: 'transaction',
    journalentry: 'transaction',
    supportcase: 'supportcase'
  };

  function getTableForRecordType(recType) {
    const t = String(recType || '').toLowerCase();
    if (RECORD_TO_TABLE[t]) return RECORD_TO_TABLE[t];
    if (t.startsWith('customrecord_')) {
      if (!state.customRecords[t]) state.customRecords[t] = [];
      return t;
    }
    return t;
  }

  function getStore(recType) {
    const key = getTableForRecordType(recType);
    if (key === 'savedsearch') return state.savedSearches;
    if (state.tables[key]) return state.tables[key];
    if (!state.customRecords[key]) state.customRecords[key] = [];
    return state.customRecords[key];
  }

  function wrapRecord(type, data, isNew = false) {
    const working = JSON.parse(JSON.stringify(data || {}));
    const sublists = working._sublists || {};
    if (!sublists.item && Array.isArray(working.items)) {
      sublists.item = working.items.map((it) => ({ ...it }));
    }
    let currentSublist = null;
    let currentLineIdx = -1;
    let currentLineObj = null;

    const rec = {
      id: working.id || null,
      type: String(type).toLowerCase(),
      isNew,
      getValue: ({ fieldId }) => working[fieldId] !== undefined ? working[fieldId] : null,
      getText: ({ fieldId }) => working[fieldId] !== undefined ? String(working[fieldId] ?? '') : '',
      setValue: ({ fieldId, value }) => {
        working[fieldId] = value;
        if (fieldId === 'entity' && getTableForRecordType(type) === 'transaction' && !working.subsidiary) {
          const ent = [...(state.tables.customer || []), ...(state.tables.vendor || [])]
            .find((e) => String(e.id) === String(value));
          if (ent && ent.subsidiary !== undefined) working.subsidiary = ent.subsidiary;
        }
        return rec;
      },
      getField: ({ fieldId }) => {
        const txnTypes = new Set(['salesorder', 'purchaseorder', 'invoice', 'vendorbill', 'cashsale', 'estimate', 'inventorytransfer']);
        if (fieldId === 'location' && txnTypes.has(rec.type)) {
          const active = (state.tables.location || []).filter((l) => l.isinactive !== 'T');
          const scoped = working.subsidiary !== undefined && working.subsidiary !== null
            ? active.filter((l) => String(l.subsidiary) === String(working.subsidiary))
            : active;
          const optsSource = scoped.length > 0 ? scoped : active;
          return {
            id: 'location',
            label: 'Location',
            isMandatory: rec.type === 'salesorder',
            getSelectOptions: () => [{ value: '', text: '' }, ...optsSource.map((l) => ({ value: String(l.id), text: l.name }))]
          };
        }
        return {
          id: fieldId,
          label: fieldId,
          isMandatory: false,
          getSelectOptions: () => []
        };
      },
      setText: ({ fieldId, text }) => { working[fieldId] = text; return rec; },
      getLineCount: ({ sublistId }) => (sublists[sublistId] || []).length,
      getSublistValue: ({ sublistId, fieldId, line }) => {
        const list = sublists[sublistId] || [];
        return list[line] ? list[line][fieldId] : null;
      },
      setSublistValue: ({ sublistId, fieldId, line, value }) => {
        if (!sublists[sublistId]) sublists[sublistId] = [];
        if (!sublists[sublistId][line]) sublists[sublistId][line] = {};
        sublists[sublistId][line][fieldId] = value;
        return rec;
      },
      selectNewLine: ({ sublistId }) => {
        currentSublist = sublistId;
        currentLineIdx = -1;
        currentLineObj = {};
        return rec;
      },
      selectLine: ({ sublistId, line }) => {
        currentSublist = sublistId;
        currentLineIdx = line;
        currentLineObj = { ...(sublists[sublistId]?.[line] || {}) };
        return rec;
      },
      setCurrentSublistValue: ({ sublistId, fieldId, value }) => {
        if (currentSublist !== sublistId || !currentLineObj) currentLineObj = {};
        currentLineObj[fieldId] = value;
        return rec;
      },
      getCurrentSublistValue: ({ fieldId }) => currentLineObj ? currentLineObj[fieldId] : null,
      commitLine: ({ sublistId }) => {
        if (!sublists[sublistId]) sublists[sublistId] = [];
        if (currentLineIdx >= 0) sublists[sublistId][currentLineIdx] = currentLineObj;
        else sublists[sublistId].push(currentLineObj);
        currentLineObj = null;
        currentLineIdx = -1;
        return rec;
      },
      removeLine: ({ sublistId, line }) => {
        if (sublists[sublistId]) sublists[sublistId].splice(line, 1);
        return rec;
      },
      getCurrentSublistSubrecord: () => {
        throw makeNsError('UNSUPPORTED_SUBRECORD', 'inventorydetail subrecords are disabled in Ask NetSuite v1');
      },
      getSublistSubrecord: () => {
        throw makeNsError('UNSUPPORTED_SUBRECORD', 'inventorydetail subrecords are disabled in Ask NetSuite v1');
      },
      getFields: () => Object.keys(working).filter((k) => !k.startsWith('_')),
      save: () => {
        consumeGov(String(type).startsWith('customrecord_') ? 4 : 20, `record.save(${type})`);
        const store = getStore(type);
        working._sublists = sublists;
        if (sublists.item) working.items = sublists.item;
        if (!working.id) {
          working.id = String(type).startsWith('customrecord_') ? state.nextIds.customRecord++ : state.nextIds.record++;
        }
        if (getTableForRecordType(type) === 'transaction') {
          working.recordtype = String(type).toLowerCase();
          if (!working.tranid) {
            const prefix = { salesorder: 'SO', invoice: 'INV', purchaseorder: 'PO', vendorbill: 'BILL', itemfulfillment: 'IF', inventorytransfer: 'IT', journalentry: 'JE' }[working.recordtype] || 'TX';
            working.tranid = `${prefix}-2026-${working.id}`;
          }
          if (!working.trandate) working.trandate = '2026-12-25';
          if (working.entity && !working.entityname) {
            const ent = [...state.tables.customer, ...state.tables.vendor].find((e) => String(e.id) === String(working.entity));
            if (ent) working.entityname = ent.companyname;
          }
          if (Array.isArray(working.items) && !working.total) {
            working.total = working.items.reduce((sum, l) => sum + Number(l.amount || Number(l.quantity || 0) * Number(l.rate || 0)), 0);
          }
        }
        const existingIdx = store.findIndex((r) => String(r.id) === String(working.id));
        if (existingIdx >= 0) store[existingIdx] = working;
        else store.push(working);
        rec.id = working.id;
        rec.isNew = false;
        return working.id;
      },
      _raw: working
    };
    return rec;
  }

  // --- N/search helpers ---
  function matchFilter(row, filter) {
    if (!Array.isArray(filter) || filter.length < 3) return true;
    const field = filter[0];
    const op = filter[1];
    const rawVals = filter.slice(2);
    const vals = rawVals.reduce((acc, v) => acc.concat(Array.isArray(v) ? v : [v]), []);
    const firstVal = vals[0];
    const rv = getField(row, field);
    const o = String(op).toLowerCase();
    if (o === 'is' || o === 'anyof' || o === 'equalto') {
      return vals.some((v) => String(rv ?? '').toLowerCase() === String(v ?? '').toLowerCase());
    }
    if (o === 'isnot' || o === 'noneof') {
      return !vals.some((v) => String(rv ?? '').toLowerCase() === String(v ?? '').toLowerCase());
    }
    if (o === 'contains') return String(rv ?? '').toLowerCase().includes(String(firstVal ?? '').toLowerCase());
    if (o === 'startswith') return String(rv ?? '').toLowerCase().startsWith(String(firstVal ?? '').toLowerCase());
    if (o === 'greaterthan') return Number(rv) > Number(firstVal);
    if (o === 'lessthan') return Number(rv) < Number(firstVal);
    return true;
  }

  function evalSearchFilters(row, filters) {
    if (!Array.isArray(filters) || filters.length === 0) return true;
    // Flat array of filter objects or filter expressions joined by 'AND'/'OR'
    if (typeof filters[0] === 'object' && !Array.isArray(filters[0])) {
      return filters.every((f) => matchFilter(row, [f.name, f.operator, f.values]));
    }
    if (typeof filters[0] === 'string') return matchFilter(row, filters);
    let result = null;
    let pendingOp = 'AND';
    for (const part of filters) {
      if (typeof part === 'string') {
        pendingOp = part.toUpperCase();
        continue;
      }
      const matched = Array.isArray(part) && part.length >= 3 && typeof part[0] === 'string'
        ? matchFilter(row, part)
        : evalSearchFilters(row, part);
      result = result === null ? matched : (pendingOp === 'OR' ? result || matched : result && matched);
    }
    return result === null ? true : result;
  }

  function makeSearchObject(opts = {}) {
    const searchObj = {
      searchType: opts.type,
      title: opts.title || '',
      id: opts.id || '',
      isPublic: Boolean(opts.isPublic),
      filters: opts.filters ? JSON.parse(JSON.stringify(opts.filters)) : [],
      columns: opts.columns ? JSON.parse(JSON.stringify(opts.columns)) : [],
      run() {
        const getRows = () => {
          consumeGov(10, 'search.run');
          const store = getStore(searchObj.searchType);
          return store.filter((r) => evalSearchFilters(r, searchObj.filters)).map((row) => {
            const colList = (searchObj.columns || []).map((c) => typeof c === 'string' ? c : c.name);
            return {
              id: String(row.id),
              recordType: searchObj.searchType,
              getValue: (c) => {
                const name = typeof c === 'string' ? c : c.name;
                return row[name] !== undefined ? row[name] : null;
              },
              getText: (c) => {
                const name = typeof c === 'string' ? c : c.name;
                return row[name] !== undefined ? String(row[name] ?? '') : '';
              },
              columns: colList
            };
          });
        };
        return {
          each(cb) {
            const rows = getRows();
            for (const r of rows) {
              if (cb(r) === false) break;
            }
          },
          getRange({ start = 0, end = 1000 }) {
            return getRows().slice(start, end);
          }
        };
      },
      runPaged({ pageSize = 50 } = {}) {
        const all = searchObj.run().getRange({ start: 0, end: 10000 });
        const pages = [];
        for (let i = 0; i < all.length; i += pageSize) {
          pages.push(all.slice(i, i + pageSize));
        }
        return {
          count: all.length,
          pageRanges: pages.map((_, idx) => ({ index: idx })),
          fetch: ({ index }) => ({ data: pages[index] || [] })
        };
      },
      save() {
        consumeGov(10, 'search.save');
        if (!searchObj.id) {
          searchObj.id = `customsearch_askns_${state.nextIds.search++}`;
        }
        const saved = {
          id: searchObj.id,
          title: searchObj.title,
          type: searchObj.searchType,
          columns: searchObj.columns.map((c) => typeof c === 'string' ? c : c.name),
          filters: searchObj.filters,
          isPublic: searchObj.isPublic
        };
        const idx = state.savedSearches.findIndex((s) => s.id === saved.id);
        if (idx >= 0) state.savedSearches[idx] = saved;
        else state.savedSearches.push(saved);
        return saved.id;
      }
    };
    return searchObj;
  }

  // --- Built-in mock HTTP request helper (optional real HTTPS passthrough for simulator) ---
  function realHttpsRequest(reqOpts) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(reqOpts.url);
      const payload = reqOpts.body ? (typeof reqOpts.body === 'string' ? reqOpts.body : JSON.stringify(reqOpts.body)) : '';
      const headers = {};
      for (const [k, v] of Object.entries(reqOpts.headers || {})) {
        headers[k] = (v && v._secure) ? v._raw : String(v);
      }
      if (payload && !headers['Content-Length']) headers['Content-Length'] = Buffer.byteLength(payload);
      const req = https.request({
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method: reqOpts.method || 'POST',
        headers,
        timeout: reqOpts.timeout || 30000
      }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({ code: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(new Error('HTTP_TIMEOUT')); });
      if (payload) req.write(payload);
      req.end();
    });
  }

  const N_llm = {
    ChatRole: { USER: 'USER', CHATBOT: 'CHATBOT', SYSTEM: 'SYSTEM' },
    ModelFamily: {
      COHERE_COMMAND: 'cohere.command-a-03-2025',
      COHERE_COMMAND_LATEST: 'cohere.command-a-03-2025',
      COHERE_COMMAND_VISION: 'cohere.command-a-vision',
      COHERE_COMMAND_VISION_LATEST: 'cohere.command-a-vision',
      GPT_OSS: 'openai.gpt-oss-120b',
      GPT_OSS_LATEST: 'openai.gpt-oss-120b',
      GEMINI_FLASH: 'google.gemini-3.8-flash',
      GEMINI_FLASH_LATEST: 'google.gemini-3.8-flash',
      GEMINI_FLASH_LITE: 'google.gemini-3.1-flash-lite',
      GEMINI_FLASH_LITE_LATEST: 'google.gemini-3.1-flash-lite'
    },
    EmbedModelFamily: { COHERE_EMBED: 'cohere.embed-v4.0' },
    ReRankModelFamily: { COHERE_RERANK: 'cohere.rerank-v3.5' },
    ReasoningEffort: { LOW: 'LOW', MEDIUM: 'MEDIUM', HIGH: 'HIGH' },
    SafetyMode: { STRICT: 'STRICT', CONTEXTUAL: 'CONTEXTUAL', OFF: 'OFF' },
    ToolParameterType: { STRING: 'STRING', INTEGER: 'INTEGER', NUMBER: 'NUMBER', BOOLEAN: 'BOOLEAN' },
    Truncate: { START: 'START', END: 'END', NONE: 'NONE' },
    createChatMessage: (opts) => ({ role: opts.role, text: opts.text }),
    createDocument: (opts) => ({ id: String(opts.id), data: String(opts.data) }),
    createTool: (opts) => ({ name: opts.name, description: opts.description, parameters: opts.parameters || [] }),
    createToolParameter: (opts) => ({ name: opts.name, description: opts.description, type: opts.type }),
    createToolResult: (opts) => ({ call: opts.call, outputs: opts.outputs || [] }),
    getRemainingUsage: () => state.aiUnitsRemaining,
    getRemainingFreeUsage: () => state.aiUnitsRemaining,
    getRemainingFreeEmbedUsage: () => state.aiUnitsRemaining,
    generateText(opts) {
      consumeGov(100, 'llm.generateText');
      if (forceParallelError || activeGenerateCalls >= 5) {
        throw makeNsError('MAXIMUM_PARALLEL_REQUESTS_LIMIT_EXCEEDED', 'More than 5 parallel generate calls');
      }
      // Enforce documented Cohere mutual exclusion rules
      if (opts.responseFormat && (opts.documents?.length || opts.tools?.length || opts.toolResults?.length)) {
        throw makeNsError('MUTUALLY_EXCLUSIVE_ARGUMENTS', 'responseFormat cannot be combined with documents, tools, or toolResults');
      }
      const model = opts.modelFamily || N_llm.ModelFamily.COHERE_COMMAND;
      if (opts.documents?.length && model !== N_llm.ModelFamily.COHERE_COMMAND) {
        throw makeNsError('MODEL_1_DOES_NOT_ACCEPT_DOCUMENTS', `Model ${model} does not accept documents`);
      }
      if (opts.image && model !== N_llm.ModelFamily.COHERE_COMMAND_VISION) {
        throw makeNsError('MODEL_1_DOES_NOT_ACCEPT_IMAGE', `Model ${model} does not accept image`);
      }
      if ((opts.image || model === N_llm.ModelFamily.COHERE_COMMAND_VISION) && (opts.tools?.length || opts.toolResults?.length)) {
        throw makeNsError('COHERE_VISION_DOES_NOT_SUPPORT_TOOLING', 'Vision model does not support tooling');
      }
      if (opts.modelParameters?.reasoningEffort && model !== N_llm.ModelFamily.GPT_OSS) {
        throw makeNsError('REASONING_EFFORT_PARAMETER_NOT_AVAILABLE', `Model ${model} does not support reasoningEffort`);
      }
      if (opts.modelParameters?.maxTokens !== undefined) {
        const mt = Number(opts.modelParameters.maxTokens);
        const isVisionOrCohere = model === N_llm.ModelFamily.COHERE_COMMAND || model === N_llm.ModelFamily.COHERE_COMMAND_VISION;
        if (mt < 1 || (isVisionOrCohere && mt > 4000) || (model === N_llm.ModelFamily.GPT_OSS && mt > 16000)) {
          throw makeNsError('INVALID_MAX_TOKENS_VALUE', `Invalid maxTokens ${mt} for model ${model}`);
        }
      }
      activeGenerateCalls++;
      try {
        state.aiUnitsRemaining = Math.max(0, state.aiUnitsRemaining - 12);
        if (llmHandler) {
          return llmHandler(opts, state);
        }
        return {
          text: `Simulated response for: ${opts.prompt || '(tool follow-up)'}`,
          model,
          citations: [],
          toolCalls: [],
          chatHistory: [...(opts.chatHistory || []), { role: 'USER', text: opts.prompt || '' }, { role: 'CHATBOT', text: 'Simulated response' }],
          usage: { promptTokens: 120, completionTokens: 48, totalTokens: 168 }
        };
      } finally {
        activeGenerateCalls--;
      }
    },
    embed(opts) {
      consumeGov(50, 'llm.embed');
      if (activeEmbedCalls >= 5) {
        throw makeNsError('MAXIMUM_PARALLEL_REQUESTS_LIMIT_EXCEEDED', 'More than 5 parallel embed calls');
      }
      if (!opts.inputs || opts.inputs.length === 0) throw makeNsError('NO_INPUTS_TO_EMBED', 'Empty inputs');
      if (opts.inputs.length > 96) throw makeNsError('CAN_EMBED_1_INPUTS_AT_MAXIMUM', 'Max 96 inputs');
      activeEmbedCalls++;
      try {
        state.aiUnitsRemaining = Math.max(0, state.aiUnitsRemaining - 4);
        const dims = Math.min(1536, Math.max(1, opts.dimensions || 8));
        const embeddings = opts.inputs.map((txt) => {
          const vec = new Array(dims).fill(0);
          const s = String(txt || '');
          for (let i = 0; i < s.length; i++) vec[i % dims] += (s.charCodeAt(i) % 31) / 31;
          return vec;
        });
        return { embeddings, inputs: opts.inputs, model: N_llm.EmbedModelFamily.COHERE_EMBED };
      } finally {
        activeEmbedCalls--;
      }
    },
    reRank(opts) {
      consumeGov(50, 'llm.reRank');
      const docs = opts.documents || [];
      if (!docs.length) throw makeNsError('NO_DOCUMENTS_TO_RERANK', 'Empty documents');
      if (docs.length > 1000) throw makeNsError('CAN_RERANK_1_DOCUMENTS_AT_MAXIMUM', 'Max 1000 documents');
      const qTokens = String(opts.prompt || '').toLowerCase().split(/\s+/).filter(Boolean);
      const ranks = docs.map((d, index) => {
        const lower = String(d || '').toLowerCase();
        const score = qTokens.reduce((acc, tok) => acc + (lower.includes(tok) ? 1 : 0), 0) / Math.max(1, qTokens.length);
        return { index, relevance: Number((0.1 + score * 0.9).toFixed(4)) };
      }).sort((a, b) => b.relevance - a.relevance).slice(0, opts.topN || 1);
      return { documentRanks: ranks, model: N_llm.ReRankModelFamily.COHERE_RERANK };
    }
  };

  const N_runtime = {
    EnvType: { SANDBOX: 'SANDBOX', PRODUCTION: 'PRODUCTION', BETA: 'BETA', INTERNAL: 'INTERNAL' },
    get envType() { return state.envType; },
    getCurrentUser: () => ({
      ...state.currentUser,
      getPreference: ({ name }) => name === 'LANGUAGE' ? (state.currentUser.language || 'zh_CN') : ''
    }),
    getCurrentScript: () => ({
      id: 'customscript_askns_sl_api',
      deploymentId: 'customdeploy_askns_sl_api',
      getRemainingUsage: () => state.governanceRemaining,
      getParameter: () => null
    }),
    isFeatureInEffect: ({ feature }) => Boolean(state.features[String(feature).toUpperCase()]),
    accountId: 'TSTDRV_LOCAL_SIM'
  };

  const N_query = {
    runSuiteQL({ query, params = [] }) {
      consumeGov(10, 'query.runSuiteQL');
      const rows = runInMemorySql(query, params);
      return { asMappedResults: () => rows };
    }
  };

  const N_record = {
    Type: {
      SALES_ORDER: 'salesorder',
      PURCHASE_ORDER: 'purchaseorder',
      INVOICE: 'invoice',
      VENDOR_BILL: 'vendorbill',
      ITEM_FULFILLMENT: 'itemfulfillment',
      INVENTORY_TRANSFER: 'inventorytransfer',
      JOURNAL_ENTRY: 'journalentry',
      CUSTOMER: 'customer',
      VENDOR: 'vendor',
      INVENTORY_ITEM: 'inventoryitem',
      SUPPORT_CASE: 'supportcase'
    },
    create({ type }) {
      const t = String(type).toLowerCase();
      consumeGov(t.startsWith('customrecord_') ? 2 : 10, `record.create(${t})`);
      if (t === 'itemfulfillment') {
        throw makeNsError('INVALID_RCRD_TYPE', 'itemfulfillment cannot be created directly; use record.transform from salesorder.');
      }
      return wrapRecord(t, {}, true);
    },
    load({ type, id }) {
      const t = String(type).toLowerCase();
      consumeGov(t.startsWith('customrecord_') ? 2 : 5, `record.load(${t})`);
      const store = getStore(t);
      const found = store.find((r) => String(r.id) === String(id));
      if (!found) {
        throw makeNsError('RCRD_DSNT_EXIST', `Record ${t} #${id} does not exist`);
      }
      return wrapRecord(t, found, false);
    },
    transform({ fromType, fromId, toType }) {
      consumeGov(10, `record.transform(${fromType}->${toType})`);
      const ft = String(fromType).toLowerCase();
      const tt = String(toType).toLowerCase();
      const allowed = { 'salesorder->itemfulfillment': true, 'salesorder->invoice': true, 'purchaseorder->vendorbill': true };
      if (!allowed[`${ft}->${tt}`]) {
        throw makeNsError('INVALID_TRANSFORM', `Transform ${ft}->${tt} is not supported`);
      }
      const src = getStore(ft).find((r) => String(r.id) === String(fromId));
      if (!src) throw makeNsError('RCRD_DSNT_EXIST', `Source record ${ft} #${fromId} not found`);
      return wrapRecord(tt, {
        entity: src.entity,
        entityname: src.entityname,
        subsidiary: src.subsidiary,
        currency: src.currency,
        createdfrom: src.id,
        memo: `Transformed from ${src.tranid}`,
        status: tt === 'itemfulfillment' ? 'Shipped' : 'Open',
        items: JSON.parse(JSON.stringify(src.items || []))
      }, true);
    },
    submitFields({ type, id, values }) {
      consumeGov(String(type).startsWith('customrecord_') ? 2 : 5, `record.submitFields(${type})`);
      const store = getStore(type);
      const found = store.find((r) => String(r.id) === String(id));
      if (!found) throw makeNsError('RCRD_DSNT_EXIST', `Record ${type} #${id} not found`);
      Object.assign(found, values);
      return found.id;
    },
    delete({ type, id }) {
      consumeGov(10, `record.delete(${type})`);
      const store = getStore(type);
      const idx = store.findIndex((r) => String(r.id) === String(id));
      if (idx >= 0) store.splice(idx, 1);
      return id;
    }
  };

  const N_search = {
    Type: {
      TRANSACTION: 'transaction',
      SALES_ORDER: 'salesorder',
      PURCHASE_ORDER: 'purchaseorder',
      INVOICE: 'invoice',
      CUSTOMER: 'customer',
      VENDOR: 'vendor',
      ITEM: 'item',
      LOCATION: 'location',
      SUBSIDIARY: 'subsidiary',
      DEPARTMENT: 'department',
      CLASSIFICATION: 'classification',
      SAVED_SEARCH: 'savedsearch'
    },
    createColumn: (o) => (typeof o === 'string' ? { name: o } : { ...o }),
    create: (opts) => makeSearchObject(opts),
    load: ({ id }) => {
      consumeGov(5, 'search.load');
      const s = state.savedSearches.find((x) => x.id === id);
      if (!s) throw makeNsError('SEARCH_NOT_FOUND', `Saved search ${id} not found`);
      return makeSearchObject(s);
    },
    lookupFields: ({ type, id, columns }) => {
      consumeGov(1, 'search.lookupFields');
      const store = getStore(type);
      const found = store.find((r) => String(r.id) === String(id)) || {};
      const out = {};
      for (const col of columns || []) out[col] = found[col] !== undefined ? found[col] : null;
      return out;
    }
  };

  const N_file = {
    Type: { PLAINTEXT: 'PLAINTEXT', JAVASCRIPT: 'JAVASCRIPT', XMLDOC: 'XMLDOC', JSON: 'JSON', CSV: 'CSV', PNGIMAGE: 'PNGIMAGE', JPGIMAGE: 'JPGIMAGE', PDF: 'PDF' },
    create(opts) {
      const f = {
        id: null,
        name: opts.name,
        fileType: opts.fileType || 'PLAINTEXT',
        contents: opts.contents || '',
        folder: opts.folder || -15,
        description: opts.description || '',
        path: opts.path || `/SuiteScripts/${opts.name}`,
        get size() { return Buffer.byteLength(String(f.contents || ''), 'utf8'); },
        getContents: () => String(f.contents || ''),
        save: () => {
          consumeGov(20, 'file.save');
          if (!f.id) f.id = state.nextIds.file++;
          state.files.set(f.id, { ...f });
          return f.id;
        }
      };
      return f;
    },
    load({ id }) {
      consumeGov(10, 'file.load');
      let found = null;
      if (typeof id === 'number' || /^\d+$/.test(String(id))) {
        found = state.files.get(Number(id));
      } else {
        for (const item of state.files.values()) {
          if (item.path === id || item.name === id || (item.path && item.path.endsWith(id))) {
            found = item;
            break;
          }
        }
      }
      if (!found) throw makeNsError('RCRD_DSNT_EXIST', `File not found: ${id}`);
      return {
        ...found,
        get size() { return Buffer.byteLength(String(found.contents || ''), 'utf8'); },
        getContents: () => String(found.contents || '')
      };
    },
    delete({ id }) {
      consumeGov(20, 'file.delete');
      state.files.delete(Number(id));
    }
  };

  const N_https = {
    Method: { GET: 'GET', POST: 'POST', PUT: 'PUT', DELETE: 'DELETE' },
    createSecureString({ input }) {
      return { _secure: true, _raw: input, replaceEncoding: () => {} };
    },
    post(opts) {
      consumeGov(10, 'https.post');
      if (httpsHandler) return httpsHandler('POST', opts);
      if (allowRealHttp) {
        // Synchronous wrapper is not possible in pure Node; server.js intercepts async calls via custom async handler
        throw makeNsError('ASYNC_REQUIRED', 'Use simulator async HTTPS bridge for live external LLM requests');
      }
      throw makeNsError('MOCK_HTTPS_NOT_CONFIGURED', `No mock handler for ${opts.url}`);
    },
    get(opts) {
      consumeGov(10, 'https.get');
      if (httpsHandler) return httpsHandler('GET', opts);
      throw makeNsError('MOCK_HTTPS_NOT_CONFIGURED', `No mock handler for ${opts.url}`);
    }
  };

  const N_cache = {
    Scope: { PUBLIC: 'PUBLIC', PROTECTED: 'PROTECTED', PRIVATE: 'PRIVATE' },
    getCache({ name }) {
      if (!state.cache.has(name)) state.cache.set(name, new Map());
      const bucket = state.cache.get(name);
      return {
        get: ({ key, loader }) => {
          if (bucket.has(key)) return bucket.get(key);
          if (loader) {
            const val = loader();
            bucket.set(key, val);
            return val;
          }
          return null;
        },
        put: ({ key, value }) => { bucket.set(key, String(value)); },
        remove: ({ key }) => { bucket.delete(key); }
      };
    }
  };

  const N_url = {
    resolveScript: ({ scriptId, deploymentId, params }) => {
      const qs = params ? '?' + new URLSearchParams(params).toString() : '';
      if (scriptId === 'customscript_askns_sl_workbench') return `/workbench${qs}`;
      if (scriptId === 'customscript_askns_sl_api') return `/api${qs}`;
      return `/app/site/hosting/scriptlet.nl?script=${encodeURIComponent(scriptId)}&deploy=${encodeURIComponent(deploymentId || '1')}${qs ? '&' + qs.slice(1) : ''}`;
    },
    resolveRecord: ({ recordType, recordId }) => `/record-demo?rectype=${encodeURIComponent(recordType)}&recid=${encodeURIComponent(recordId || '')}`
  };

  const N_log = {
    debug: (title, details) => state.logs.push({ level: 'DEBUG', title, details, ts: new Date().toISOString() }),
    audit: (title, details) => state.logs.push({ level: 'AUDIT', title, details, ts: new Date().toISOString() }),
    error: (title, details) => state.logs.push({ level: 'ERROR', title, details, ts: new Date().toISOString() })
  };

  const N_encode = {
    Encoding: { BASE_64: 'BASE_64', UTF_8: 'UTF_8', HEX: 'HEX' },
    convert({ string, inputEncoding, outputEncoding }) {
      const from = inputEncoding === 'BASE_64' ? 'base64' : inputEncoding === 'HEX' ? 'hex' : 'utf8';
      const to = outputEncoding === 'BASE_64' ? 'base64' : outputEncoding === 'HEX' ? 'hex' : 'utf8';
      return Buffer.from(String(string || ''), from).toString(to);
    }
  };

  const N_compress = {
    Type: { GZIP: 'GZIP' },
    archiver: () => ({ add() {}, archive: () => N_file.create({ name: 'bundle.zip', contents: '' }) })
  };

  const N_documentCapture = {
    documentToText: ({ file }) => {
      consumeGov(50, 'documentCapture.documentToText');
      if (!state.features.DOCUMENTCAPTURE) {
        throw makeNsError('FEATURE_DISABLED', 'Document Capture not enabled in this account');
      }
      return `Extracted PDF text from ${file}`;
    }
  };

  const N_crypto = {
    HashAlg: { SHA256: 'SHA256' },
    createHash: () => {
      const h = crypto.createHash('sha256');
      return { update: ({ input }) => h.update(String(input || '')), digest: () => h.digest('hex') };
    }
  };

  const N_ui_serverWidget = {
    FieldType: { INLINEHTML: 'INLINEHTML', TEXT: 'TEXT' }
  };

  const modules = {
    'N/llm': N_llm,
    'N/runtime': N_runtime,
    'N/query': N_query,
    'N/record': N_record,
    'N/search': N_search,
    'N/file': N_file,
    'N/https': N_https,
    'N/cache': N_cache,
    'N/url': N_url,
    'N/log': N_log,
    'N/encode': N_encode,
    'N/compress': N_compress,
    'N/documentCapture': N_documentCapture,
    'N/crypto': N_crypto,
    'N/ui/serverWidget': N_ui_serverWidget
  };

  return {
    modules,
    state,
    realHttpsRequest,
    setCurrentUser: (user) => { state.currentUser = user; },
    setEnvType: (envType) => { state.envType = envType; },
    setFeature: (name, enabled) => { state.features[String(name).toUpperCase()] = Boolean(enabled); },
    setLlmHandler: (fn) => { llmHandler = fn; },
    setHttpsHandler: (fn) => { httpsHandler = fn; },
    setForceParallelError: (val) => { forceParallelError = Boolean(val); },
    getGovernanceRemaining: () => state.governanceRemaining,
    resetGovernance: (budget = 1000) => {
      state.governanceBudget = budget;
      state.governanceRemaining = budget;
    }
  };
}

module.exports = { createMockNsEnv };
