/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/query', 'N/search', 'N/runtime', '../core/sql_guard', '../core/canvas_builder', '../core/config_service'], (query, search, runtime, sqlGuard, canvasBuilder, configService) => {
  const REAL_NS_SUITEQL_HINT = 'Real NetSuite SuiteQL columns: customer(id, entityid, companyname, altname, email, phone, creditlimit, balance, overduebalance, unbilledorders, BUILTIN.DF(terms)); transaction(id, tranid, type, entity, BUILTIN.DF(entity), trandate, duedate, BUILTIN.DF(status), foreigntotal, foreignamountunpaid, memo). Prefer get_customer_360 or search_records.';

  function getFeatureFlags() {
    return {
      oneWorld: runtime.isFeatureInEffect({ feature: 'SUBSIDIARIES' }),
      inventory: runtime.isFeatureInEffect({ feature: 'INVENTORY' }),
      purchaseOrders: runtime.isFeatureInEffect({ feature: 'PURCHASEORDERS' }),
      support: runtime.isFeatureInEffect({ feature: 'SUPPORT' })
    };
  }

  function escapeSqlLiteral(str) {
    return String(str || '').replace(/'/g, "''");
  }

  function extractSearchCandidates(keyword) {
    const raw = String(keyword || '').trim();
    if (!raw) return [];
    const seen = new Set();
    const out = [];
    const push = (val) => {
      const s = String(val || '').trim();
      if (!s || s.length < 2) return;
      const key = s.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(s);
    };

    push(raw);
    const beforeParen = raw.replace(/[\(（].*[\)）]\s*$/, '').trim();
    if (beforeParen && beforeParen !== raw) push(beforeParen);

    const parenMatches = raw.matchAll(/[\(（]([^()（）]+)[\)）]/g);
    for (const m of parenMatches) {
      push(m[1]);
    }

    const stripped = (beforeParen || raw).replace(/(有限责任公司|股份有限公司|有限公司|公司|客户)$/, '').trim();
    if (stripped.length >= 2) push(stripped);

    return out.slice(0, 6);
  }

  function trySuiteQl(sql) {
    const res = query.runSuiteQL({ query: sql });
    return res && res.asMappedResults ? res.asMappedResults() : [];
  }

  function buildLikeOrClause(candidates, columns) {
    if (!candidates.length) return '';
    const parts = [];
    for (const cand of candidates) {
      const esc = escapeSqlLiteral(cand);
      for (const col of columns) {
        parts.push(`UPPER(${col}) LIKE UPPER('%${esc}%')`);
      }
    }
    return `(${parts.join(' OR ')})`;
  }

  function runSearchFallback(searchType, filters, columnNames, maxRows) {
    const s = search.create({ type: searchType, filters: filters || [], columns: columnNames });
    const limit = Math.min(100, Math.max(1, Number(maxRows || 20)));
    const rows = [];
    const range = s.run().getRange({ start: 0, end: limit });
    for (const r of range) {
      const obj = { id: r.id };
      for (const col of columnNames) {
        let val = null;
        try { val = r.getValue(col); } catch (_) { val = null; }
        let txt = '';
        try { txt = r.getText ? r.getText(col) : ''; } catch (_) { txt = ''; }
        obj[col] = txt && (col === 'status' || col === 'terms' || col === 'entity' || col === 'currency') ? txt : val;
      }
      rows.push(obj);
    }
    return rows;
  }

  function discoverSchema({ topic } = {}) {
    const flags = getFeatureFlags();
    const isSim = configService.isLocalSimulator();
    const tables = isSim ? {
      transaction: ['id', 'tranid', 'type', 'recordtype', 'entity', 'entityname', 'trandate', 'duedate', 'postingperiod', ...(flags.oneWorld ? ['subsidiary'] : []), 'currency', 'total', 'amountremaining', 'status', 'days_overdue', 'memo'],
      customer: ['id', 'entityid', 'companyname', 'email', 'phone', ...(flags.oneWorld ? ['subsidiary'] : []), 'terms', 'creditlimit', 'balance', 'overduebalance', 'category', 'status'],
      vendor: ['id', 'entityid', 'companyname', 'email', ...(flags.oneWorld ? ['subsidiary'] : []), 'terms', 'balance', 'category'],
      item: ['id', 'itemid', 'displayname', 'itemtype', 'baseprice', 'averagecost', 'reorderpoint', 'quantityonhand', 'quantityavailable'],
      accountingperiod: ['id', 'periodname', 'startdate', 'enddate', 'closed'],
      customfield: ['scriptid', 'label', 'fieldtype', 'appliestype'],
      scriptnote: ['id', 'scriptid', 'type', 'date', 'title', 'detail']
    } : {
      transaction: ['id', 'tranid', 'type', 'entity', 'BUILTIN.DF(entity)', 'trandate', 'duedate', 'postingperiod', 'BUILTIN.DF(status)', 'foreigntotal', 'foreignamountunpaid', 'memo'],
      customer: ['id', 'entityid', 'companyname', 'altname', 'email', 'phone', 'creditlimit', 'balance', 'overduebalance', 'unbilledorders', 'BUILTIN.DF(terms)'],
      vendor: ['id', 'entityid', 'companyname', 'altname', 'email', 'balance', 'BUILTIN.DF(terms)'],
      item: ['id', 'itemid', 'displayname', 'itemtype', 'description'],
      accountingperiod: ['id', 'periodname', 'startdate', 'enddate', 'closed'],
      employee: ['id', 'entityid', 'firstname', 'lastname', 'email', 'title'],
      customfield: ['scriptid', 'label', 'fieldtype', 'appliestype'],
      scriptnote: ['id', 'scriptid', 'type', 'date', 'title', 'detail']
    };
    if (flags.oneWorld) tables.subsidiary = ['id', 'name', 'currency', 'country'];
    if (flags.inventory) {
      tables.inventorybalance = isSim
        ? ['id', 'item', 'itemid', 'itemname', 'location', 'locationname', 'quantityonhand', 'quantityavailable', 'quantitycommitted', 'status']
        : ['item', 'location', 'quantityonhand', 'quantityavailable'];
    }

    let customFields = [];
    try {
      customFields = trySuiteQl('SELECT scriptid, label, fieldtype, appliestype FROM customfield FETCH FIRST 50 ROWS ONLY');
    } catch (_) {
      customFields = [];
    }
    return { features: flags, isSimulator: isSim, topic: topic || 'all', tables, customFields };
  }

  function runSuiteQl({ sql, maxRows, purpose }) {
    const check = sqlGuard.validateAndNormalizeSql(sql, { maxRows: maxRows || 200 });
    if (!check.ok) {
      return { ok: false, error: check.error, code: check.code };
    }
    try {
      const results = trySuiteQl(check.sql);
      const columns = results.length ? Object.keys(results[0]) : [];
      return {
        ok: true,
        purpose: purpose || '',
        sql: check.sql,
        rowCount: results.length,
        columns,
        rows: results,
        csvPreview: canvasBuilder.rowsToCsv(columns, results.slice(0, 50))
      };
    } catch (err) {
      return {
        ok: false,
        code: err.name || 'SUITEQL_ERROR',
        error: err.message || String(err),
        sql: check.sql,
        hint: REAL_NS_SUITEQL_HINT
      };
    }
  }

  function getCustomer360({ keyword, customerId } = {}) {
    const cleanId = customerId !== undefined && customerId !== null && String(customerId).trim() !== ''
      ? parseInt(String(customerId).trim(), 10)
      : NaN;
    const candidates = extractSearchCandidates(keyword);
    const errors = [];
    let matches = [];
    let usedSql = '';

    const whereReal = !isNaN(cleanId)
      ? `WHERE id = ${cleanId}`
      : (candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'altname', 'entityid'])}` : '');
    const whereCore = !isNaN(cleanId)
      ? `WHERE id = ${cleanId}`
      : (candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'entityid'])}` : '');

    // Step A: Match customer (real SuiteQL -> core SuiteQL -> N/search)
    const custSqlReal = `SELECT id, entityid, companyname, altname, email, phone, creditlimit, balance, overduebalance, unbilledorders, BUILTIN.DF(terms) AS terms, BUILTIN.DF(currency) AS currency FROM customer ${whereReal} ORDER BY overduebalance DESC, balance DESC FETCH FIRST 10 ROWS ONLY`;
    const custSqlCore = `SELECT id, entityid, companyname, email, phone, terms, creditlimit, balance, overduebalance, status FROM customer ${whereCore} ORDER BY overduebalance DESC, balance DESC FETCH FIRST 10 ROWS ONLY`;

    try {
      usedSql = custSqlReal;
      matches = trySuiteQl(custSqlReal);
    } catch (e1) {
      errors.push(`cust_real_sql: ${e1.message}`);
      try {
        usedSql = custSqlCore;
        matches = trySuiteQl(custSqlCore);
      } catch (e2) {
        errors.push(`cust_core_sql: ${e2.message}`);
        try {
          const filters = [];
          if (!isNaN(cleanId)) {
            filters.push(['internalid', 'anyof', String(cleanId)]);
          } else if (candidates.length) {
            const orParts = [];
            for (const c of candidates) {
              if (orParts.length) orParts.push('OR');
              orParts.push(['companyname', 'contains', c]);
              orParts.push('OR');
              orParts.push(['entityid', 'contains', c]);
            }
            filters.push(orParts);
          }
          usedSql = 'N/search(customer)';
          matches = runSearchFallback(
            (search.Type && search.Type.CUSTOMER) || 'customer',
            filters,
            ['entityid', 'companyname', 'altname', 'email', 'phone', 'creditlimit', 'balance', 'overduebalance', 'terms'],
            10
          );
        } catch (e3) {
          errors.push(`cust_search: ${e3.message}`);
        }
      }
    }

    // If keyword returned 0 matches, fetch up to 10 sample customers so user sees real options
    if (matches.length === 0 && (candidates.length > 0 || !isNaN(cleanId))) {
      let sampleCustomers = [];
      try {
        sampleCustomers = trySuiteQl('SELECT id, entityid, companyname, balance, overduebalance, creditlimit FROM customer ORDER BY id DESC FETCH FIRST 10 ROWS ONLY');
      } catch (_) {
        try {
          sampleCustomers = runSearchFallback(
            (search.Type && search.Type.CUSTOMER) || 'customer',
            [],
            ['entityid', 'companyname', 'balance', 'overduebalance', 'creditlimit'],
            10
          );
        } catch (__) {
          sampleCustomers = [];
        }
      }
      return {
        ok: true,
        matched: false,
        keyword: keyword || String(customerId || ''),
        title: '客户列表参考（未精确匹配）',
        purpose: `未找到「${keyword || customerId}」，返回系统部分客户供核对`,
        message: '未精确匹配到该客户名称，返回系统中部分客户供核对',
        rows: sampleCustomers,
        rowCount: sampleCustomers.length,
        sql: usedSql,
        lookupErrors: errors.length ? errors : undefined
      };
    }

    if (matches.length === 0) {
      return {
        ok: errors.length === 0,
        matched: false,
        keyword: keyword || '',
        title: '客户 360',
        purpose: '客户 360 查询',
        message: errors.length ? `客户查询失败：${errors.join(' | ')}` : '系统中暂无客户记录。',
        rows: [],
        rowCount: 0,
        sql: usedSql,
        error: errors.length ? errors.join(' | ') : undefined
      };
    }

    // Step B: Fetch up to 30 recent transactions for the top matched customer
    const cust = matches[0];
    const custId = parseInt(String(cust.id), 10);
    let txns = [];
    if (!isNaN(custId)) {
      const txnSqlReal = `SELECT t.id, t.tranid, t.type, t.trandate, t.duedate, BUILTIN.DF(t.status) AS status, t.foreigntotal AS total, t.foreignamountunpaid AS amountremaining, t.memo FROM transaction t WHERE t.entity = ${custId} ORDER BY t.trandate DESC, t.id DESC FETCH FIRST 30 ROWS ONLY`;
      const txnSqlCore = `SELECT id, tranid, type, trandate, duedate, status, total, amountremaining, days_overdue, memo FROM transaction WHERE entity = ${custId} ORDER BY trandate DESC, id DESC FETCH FIRST 30 ROWS ONLY`;
      try {
        txns = trySuiteQl(txnSqlReal);
        usedSql = `${usedSql} ; ${txnSqlReal}`;
      } catch (te1) {
        errors.push(`txn_real_sql: ${te1.message}`);
        try {
          txns = trySuiteQl(txnSqlCore);
          usedSql = `${usedSql} ; ${txnSqlCore}`;
        } catch (te2) {
          errors.push(`txn_core_sql: ${te2.message}`);
          try {
            txns = runSearchFallback(
              'transaction',
              [['entity', 'anyof', String(custId)], 'AND', ['mainline', 'is', 'T']],
              ['tranid', 'type', 'trandate', 'duedate', 'status', 'total', 'amountremaining', 'memo'],
              30
            );
            usedSql = `${usedSql} ; N/search(transaction)`;
          } catch (te3) {
            errors.push(`txn_search: ${te3.message}`);
          }
        }
      }
    }

    // Step C: Compute 360 metrics
    const displayName = cust.companyname || cust.altname || cust.entityid || `Customer #${cust.id}`;
    const creditLimit = Number(cust.creditlimit || 0);
    const balance = Number(cust.balance || 0);
    const overdueBalance = Number(cust.overduebalance || 0);
    const unbilledOrders = Number(cust.unbilledorders || 0);
    const creditUtilizationPct = creditLimit > 0 ? Math.round((balance / creditLimit) * 1000) / 10 : null;
    const todayStr = new Date().toISOString().slice(0, 10);

    let salesOrderCount = 0;
    let invoiceCount = 0;
    let openInvoiceCount = 0;
    let overdueInvoiceCount = 0;
    for (const r of txns) {
      const tp = String(r.type || '');
      const statusStr = String(r.status || '');
      const rem = Number(r.amountremaining || 0);
      const due = String(r.duedate || '').slice(0, 10);
      if (/salesord/i.test(tp)) salesOrderCount++;
      if (/custinvc|invoice/i.test(tp)) {
        invoiceCount++;
        const isOpen = rem > 0 || /open/i.test(statusStr);
        if (isOpen) {
          openInvoiceCount++;
          if (Number(r.days_overdue || 0) > 0 || (due && /^\d{4}-\d{2}-\d{2}$/.test(due) && due < todayStr)) {
            overdueInvoiceCount++;
          }
        }
      }
    }

    const fallbackRow = [{
      entityid: cust.entityid || cust.id,
      companyname: displayName,
      creditlimit: creditLimit,
      balance,
      overduebalance: overdueBalance,
      unbilledorders: unbilledOrders,
      terms: cust.terms || ''
    }];
    const rows = txns.length ? txns : fallbackRow;

    return {
      ok: true,
      matched: true,
      title: `客户 360: ${displayName}`,
      purpose: `客户 360 全景 (${displayName})`,
      customer: cust,
      otherMatches: matches.slice(1).map((m) => ({
        id: m.id,
        entityid: m.entityid,
        companyname: m.companyname || m.altname
      })),
      summary: {
        displayName,
        creditLimit,
        balance,
        overdueBalance,
        unbilledOrders,
        creditUtilizationPct,
        transactionCount: txns.length,
        salesOrderCount,
        invoiceCount,
        openInvoiceCount,
        overdueInvoiceCount
      },
      rows,
      rowCount: rows.length,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function searchRecords({ recordType, keyword, limit } = {}) {
    const rt = String(recordType || 'customer').toLowerCase().trim();
    const maxRows = Math.min(100, Math.max(1, Number(limit || 20)));
    const candidates = extractSearchCandidates(keyword);
    const txnTypeMap = {
      salesorder: 'SalesOrd',
      invoice: 'CustInvc',
      purchaseorder: 'PurchOrd',
      vendorbill: 'VendBill',
      itemfulfillment: 'ItemShip',
      journalentry: 'Journal'
    };

    let sqlReal = '';
    let sqlCore = '';
    let searchType = rt;
    let searchCols = ['entityid', 'companyname'];
    let searchFilters = [];

    if (rt === 'customer' || rt === 'vendor') {
      const wReal = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'altname', 'entityid'])}` : '';
      const wCore = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'entityid'])}` : '';
      sqlReal = rt === 'customer'
        ? `SELECT id, entityid, companyname, altname, email, creditlimit, balance, overduebalance FROM customer ${wReal} ORDER BY balance DESC FETCH FIRST ${maxRows} ROWS ONLY`
        : `SELECT id, entityid, companyname, altname, email, balance FROM vendor ${wReal} ORDER BY balance DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = rt === 'customer'
        ? `SELECT id, entityid, companyname, email, creditlimit, balance, overduebalance FROM customer ${wCore} ORDER BY balance DESC FETCH FIRST ${maxRows} ROWS ONLY`
        : `SELECT id, entityid, companyname, email, balance FROM vendor ${wCore} ORDER BY balance DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      searchCols = rt === 'customer' ? ['entityid', 'companyname', 'email', 'creditlimit', 'balance', 'overduebalance'] : ['entityid', 'companyname', 'email', 'balance'];
      if (candidates.length) searchFilters = [[['companyname', 'contains', candidates[0]], 'OR', ['entityid', 'contains', candidates[0]]]];
    } else if (rt === 'item') {
      const w = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['itemid', 'displayname'])}` : '';
      sqlReal = `SELECT id, itemid, displayname, itemtype, description FROM item ${w} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = `SELECT id, itemid, displayname, itemtype, baseprice, quantityonhand, quantityavailable FROM item ${w} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      searchCols = ['itemid', 'displayname', 'itemtype'];
      if (candidates.length) searchFilters = [[['itemid', 'contains', candidates[0]], 'OR', ['displayname', 'contains', candidates[0]]]];
    } else if (rt === 'employee') {
      const w = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['entityid', 'firstname', 'lastname', 'email'])}` : '';
      sqlReal = `SELECT id, entityid, firstname, lastname, email, title FROM employee ${w} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = sqlReal;
      searchCols = ['entityid', 'firstname', 'lastname', 'email'];
      if (candidates.length) searchFilters = [['entityid', 'contains', candidates[0]]];
    } else {
      // transaction or specific transaction subtype
      const mappedType = txnTypeMap[rt];
      const condsReal = [];
      const condsCore = [];
      if (mappedType) {
        condsReal.push(`type = '${mappedType}'`);
        condsCore.push(`type = '${mappedType}'`);
        searchFilters.push(['type', 'anyof', mappedType]);
      }
      if (candidates.length) {
        condsReal.push(buildLikeOrClause(candidates, ['tranid', 'memo']));
        condsCore.push(buildLikeOrClause(candidates, ['tranid', 'entityname', 'memo']));
        if (searchFilters.length) searchFilters.push('AND');
        searchFilters.push([['tranid', 'contains', candidates[0]], 'OR', ['memo', 'contains', candidates[0]]]);
      }
      const wReal = condsReal.length ? `WHERE ${condsReal.join(' AND ')}` : '';
      const wCore = condsCore.length ? `WHERE ${condsCore.join(' AND ')}` : '';
      sqlReal = `SELECT id, tranid, type, BUILTIN.DF(entity) AS entityname, trandate, duedate, BUILTIN.DF(status) AS status, foreigntotal AS total, foreignamountunpaid AS amountremaining, memo FROM transaction ${wReal} ORDER BY trandate DESC, id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = `SELECT id, tranid, type, entityname, trandate, duedate, status, total, amountremaining, days_overdue, memo FROM transaction ${wCore} ORDER BY trandate DESC, id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      searchType = 'transaction';
      searchCols = ['tranid', 'type', 'entity', 'trandate', 'status', 'total', 'memo'];
    }

    const errors = [];
    let rows = [];
    let usedSql = sqlReal;
    try {
      rows = trySuiteQl(sqlReal);
    } catch (e1) {
      errors.push(`real_sql: ${e1.message}`);
      try {
        usedSql = sqlCore;
        rows = trySuiteQl(sqlCore);
      } catch (e2) {
        errors.push(`core_sql: ${e2.message}`);
        try {
          usedSql = `N/search(${searchType})`;
          rows = runSearchFallback(searchType, searchFilters, searchCols, maxRows);
        } catch (e3) {
          errors.push(`search: ${e3.message}`);
          return {
            ok: false,
            recordType: rt,
            keyword: keyword || '',
            rowCount: 0,
            rows: [],
            error: errors.join(' | '),
            sql: usedSql
          };
        }
      }
    }

    return {
      ok: true,
      recordType: rt,
      keyword: keyword || '',
      purpose: `${rt} 查询${keyword ? ` (${keyword})` : ''}`,
      title: `${rt} 搜索结果`,
      rowCount: rows.length,
      rows,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function listSavedSearches({ keyword, type } = {}) {
    // Fallback list via N/search if savedsearch table is unavailable in account
    const out = [];
    try {
      const results = trySuiteQl('SELECT id, title, type FROM savedsearch FETCH FIRST 50 ROWS ONLY');
      for (const r of results) out.push(r);
    } catch (_) {
      // ignore
    }
    const kw = String(keyword || '').toLowerCase();
    const tp = String(type || '').toLowerCase();
    return out.filter((s) => (!kw || String(s.title || '').toLowerCase().includes(kw) || String(s.id || '').toLowerCase().includes(kw)) && (!tp || String(s.type || '').toLowerCase() === tp));
  }

  function runSavedSearch({ searchId, maxRows = 100 }) {
    const s = search.load({ id: String(searchId) });
    const limit = Math.min(200, Math.max(1, Number(maxRows || 100)));
    const rows = [];
    let colNames = [];
    const range = s.run().getRange({ start: 0, end: limit });
    for (const r of range) {
      if (!colNames.length) {
        colNames = (r.columns || s.columns || []).map((c) => typeof c === 'string' ? c : c.name);
      }
      const obj = { id: r.id };
      for (const c of colNames) obj[c] = r.getValue(c);
      rows.push(obj);
    }
    return {
      ok: true,
      searchId: String(searchId),
      title: s.title || searchId,
      rowCount: rows.length,
      columns: ['id', ...colNames.filter((c) => c !== 'id')],
      rows
    };
  }

  return {
    getFeatureFlags,
    discoverSchema,
    runSuiteQl,
    getCustomer360,
    searchRecords,
    listSavedSearches,
    runSavedSearch
  };
});
