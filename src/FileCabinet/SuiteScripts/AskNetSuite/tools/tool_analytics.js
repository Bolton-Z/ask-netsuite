/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/query', 'N/search', 'N/record', 'N/runtime', '../core/sql_guard', '../core/canvas_builder', '../core/config_service'], (query, search, record, runtime, sqlGuard, canvasBuilder, configService) => {
  const REAL_NS_SUITEQL_HINT = "Real NetSuite SuiteQL columns: customer(id, entityid, companyname, altname, email, phone, creditlimit, balancesearch, overduebalancesearch, unbilledorderssearch, oncredithold, BUILTIN.DF(terms)); vendor(id, entityid, companyname, altname, email, balancesearch, BUILTIN.DF(terms)); transaction(id, tranid, type, entity, BUILTIN.DF(entity), trandate, duedate, BUILTIN.DF(status), foreigntotal, foreignamountunpaid, memo); location(id, name, fullname, isinactive); subsidiary(id, name, currency, country, isinactive); department(id, name, isinactive); classification(id, name, isinactive); booleans MUST be 'T'/'F' (NEVER TRUE/FALSE); never use LIMIT; link Sales Order to Item Fulfillment via PreviousTransactionLink(previousdoc, nextdoc). Prefer get_customer_360, get_order_fulfillment_status, or search_records.";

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

  function parseNumericId(val) {
    if (val === undefined || val === null) return NaN;
    const s = String(val).trim();
    const m = s.match(/^#?\s*(\d+)\s*$/);
    if (!m) return NaN;
    const n = parseInt(m[1], 10);
    return n > 0 ? n : NaN;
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
    // Always clone string names into search.Column objects so NetSuite's in-place mutation never turns keys into "search.Column"
    const safeNames = (columnNames || []).map((c) => (typeof c === 'string' ? c : c.name));
    const searchCols = safeNames.map((n) => (search.createColumn ? search.createColumn({ name: n }) : n));
    const s = search.create({ type: searchType, filters: filters || [], columns: searchCols });
    const limit = Math.min(100, Math.max(1, Number(maxRows || 20)));
    const rows = [];
    const range = s.run().getRange({ start: 0, end: limit });
    for (const r of range) {
      const obj = { id: r.id };
      for (let i = 0; i < safeNames.length; i++) {
        const colName = safeNames[i];
        const colRef = searchCols[i];
        let val = null;
        try { val = r.getValue(colRef); } catch (_) {
          try { val = r.getValue(colName); } catch (__) { val = null; }
        }
        let txt = '';
        try { txt = r.getText ? r.getText(colRef) : ''; } catch (_) {
          try { txt = r.getText ? r.getText(colName) : ''; } catch (__) { txt = ''; }
        }
        obj[colName] = txt && (colName === 'status' || colName === 'terms' || colName === 'entity' || colName === 'currency') ? txt : val;
      }
      rows.push(obj);
    }
    return rows;
  }

  function safeReadRecField(rec, fnName, fieldId) {
    try {
      if (rec && typeof rec[fnName] === 'function') {
        const v = rec[fnName]({ fieldId });
        return v !== undefined && v !== null ? v : '';
      }
    } catch (_) {}
    return '';
  }

  function discoverSchema({ topic } = {}) {
    const flags = getFeatureFlags();
    const isSim = configService.isLocalSimulator();
    const tables = isSim ? {
      transaction: ['id', 'tranid', 'type', 'recordtype', 'entity', 'entityname', 'trandate', 'duedate', 'postingperiod', ...(flags.oneWorld ? ['subsidiary'] : []), 'currency', 'total', 'amountremaining', 'status', 'days_overdue', 'memo'],
      customer: ['id', 'entityid', 'companyname', 'email', 'phone', ...(flags.oneWorld ? ['subsidiary'] : []), 'terms', 'creditlimit', 'balance', 'overduebalance', 'category', 'status'],
      vendor: ['id', 'entityid', 'companyname', 'email', ...(flags.oneWorld ? ['subsidiary'] : []), 'terms', 'balance', 'category'],
      item: ['id', 'itemid', 'displayname', 'itemtype', 'baseprice', 'averagecost', 'reorderpoint', 'quantityonhand', 'quantityavailable'],
      location: ['id', 'name', 'fullname', 'isinactive'],
      department: ['id', 'name', 'fullname', 'isinactive'],
      classification: ['id', 'name', 'fullname', 'isinactive'],
      currency: ['id', 'name', 'symbol', 'isinactive'],
      term: ['id', 'name', 'daysuntilnetdue', 'isinactive'],
      accountingperiod: ['id', 'periodname', 'startdate', 'enddate', 'closed'],
      customfield: ['scriptid', 'label', 'fieldtype', 'appliestype'],
      scriptnote: ['id', 'scriptid', 'type', 'date', 'title', 'detail']
    } : {
      transaction: ['id', 'tranid', 'type', 'entity', 'BUILTIN.DF(entity)', 'trandate', 'duedate', 'postingperiod', 'BUILTIN.DF(status)', 'foreigntotal', 'foreignamountunpaid', 'memo'],
      transactionline: ['transaction', 'linesequencenumber', 'mainline', 'item', 'BUILTIN.DF(item)', 'quantity', 'quantityshiprecv', 'quantitybilled', 'BUILTIN.DF(location)'],
      PreviousTransactionLink: ['previousdoc', 'nextdoc', 'linktype'],
      customer: ['id', 'entityid', 'companyname', 'altname', 'email', 'phone', 'creditlimit', 'balancesearch', 'overduebalancesearch', 'unbilledorderssearch', 'oncredithold', 'BUILTIN.DF(terms)', 'BUILTIN.DF(currency)'],
      vendor: ['id', 'entityid', 'companyname', 'altname', 'email', 'balancesearch', 'BUILTIN.DF(terms)'],
      item: ['id', 'itemid', 'displayname', 'itemtype', 'description'],
      location: ['id', 'name', 'fullname', 'isinactive'],
      department: ['id', 'name', 'fullname', 'isinactive'],
      classification: ['id', 'name', 'fullname', 'isinactive'],
      currency: ['id', 'name', 'symbol', 'isinactive'],
      term: ['id', 'name', 'daysuntilnetdue', 'isinactive'],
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
      const hasTrailingFetch = /\s+FETCH\s+(?:FIRST|NEXT)\s+\d+\s+ROWS?\s+ONLY\s*$/i.test(check.sql);
      if (hasTrailingFetch && /near:\s*FETCH|syntax error/i.test(err.message || '')) {
        const fallbackSql = check.sql.replace(/\s+FETCH\s+(?:FIRST|NEXT)\s+\d+\s+ROWS?\s+ONLY\s*$/i, '').trim();
        try {
          const rawResults = trySuiteQl(fallbackSql);
          const sliced = rawResults.slice(0, check.maxRows);
          const columns = sliced.length ? Object.keys(sliced[0]) : [];
          return {
            ok: true,
            purpose: purpose || '',
            sql: fallbackSql,
            rowCount: sliced.length,
            columns,
            rows: sliced,
            csvPreview: canvasBuilder.rowsToCsv(columns, sliced.slice(0, 50))
          };
        } catch (err2) {
          return {
            ok: false,
            code: err2.name || err.name || 'SUITEQL_ERROR',
            error: err2.message || err.message || String(err2),
            sql: fallbackSql,
            hint: REAL_NS_SUITEQL_HINT
          };
        }
      }
      return {
        ok: false,
        code: err.name || 'SUITEQL_ERROR',
        error: err.message || String(err),
        sql: check.sql,
        hint: REAL_NS_SUITEQL_HINT
      };
    }
  }

  function buildCustomerSearchFilters(cleanId, candidates) {
    if (!isNaN(cleanId)) {
      return [['internalid', 'anyof', String(cleanId)]];
    }
    if (!candidates.length) return [];
    const orParts = [];
    for (const c of candidates.slice(0, 3)) {
      if (orParts.length) orParts.push('OR');
      orParts.push(['companyname', 'contains', c]);
      orParts.push('OR');
      orParts.push(['entityid', 'contains', c]);
    }
    return orParts;
  }

  function getCustomer360({ keyword, customerId } = {}) {
    let cleanId = parseNumericId(customerId);
    if (isNaN(cleanId)) cleanId = parseNumericId(keyword);
    const candidates = isNaN(cleanId) ? extractSearchCandidates(keyword) : [];
    const errors = [];
    let matches = [];
    let usedSql = '';

    const whereReal = !isNaN(cleanId)
      ? `WHERE id = ${cleanId}`
      : (candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'altname', 'entityid'])}` : '');
    const whereCore = !isNaN(cleanId)
      ? `WHERE id = ${cleanId}`
      : (candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'entityid'])}` : '');

    // Step A: Match customer using real NetSuite OneWorld SuiteQL (*search balance columns) -> minimal SuiteQL -> N/search -> record.load
    const custSqlReal = `SELECT id, entityid, companyname, altname, email, phone, creditlimit, balancesearch AS balance, overduebalancesearch AS overduebalance, unbilledorderssearch AS unbilledorders, oncredithold, BUILTIN.DF(terms) AS terms, BUILTIN.DF(currency) AS currency FROM customer ${whereReal} ORDER BY balancesearch DESC, id DESC FETCH FIRST 10 ROWS ONLY`;
    const custSqlMinimal = `SELECT id, entityid, companyname, altname, email, phone, creditlimit FROM customer ${whereReal} ORDER BY id DESC FETCH FIRST 10 ROWS ONLY`;
    const custSqlSim = `SELECT id, entityid, companyname, email, phone, terms, creditlimit, balance, overduebalance, status FROM customer ${whereCore} ORDER BY overduebalance DESC, balance DESC FETCH FIRST 10 ROWS ONLY`;

    try {
      usedSql = custSqlReal;
      matches = trySuiteQl(custSqlReal);
    } catch (e1) {
      errors.push(`cust_real_sql: ${e1.message}`);
      try {
        usedSql = custSqlMinimal;
        matches = trySuiteQl(custSqlMinimal);
      } catch (e2) {
        errors.push(`cust_min_sql: ${e2.message}`);
        try {
          usedSql = custSqlSim;
          matches = trySuiteQl(custSqlSim);
        } catch (e3) {
          errors.push(`cust_sim_sql: ${e3.message}`);
          try {
            const filters = buildCustomerSearchFilters(cleanId, candidates);
            usedSql = 'N/search(customer)';
            matches = runSearchFallback(
              (search.Type && search.Type.CUSTOMER) || 'customer',
              filters,
              ['entityid', 'companyname', 'altname', 'email', 'phone', 'creditlimit', 'balance', 'overduebalance', 'terms'],
              10
            );
          } catch (e4) {
            errors.push(`cust_search: ${e4.message}`);
          }
        }
      }
    }

    // Direct record.load fallback when numeric ID is known
    if (matches.length === 0 && !isNaN(cleanId)) {
      try {
        const rec = record.load({ type: (record.Type && record.Type.CUSTOMER) || 'customer', id: cleanId });
        const comp = safeReadRecField(rec, 'getValue', 'companyname') || safeReadRecField(rec, 'getValue', 'altname') || safeReadRecField(rec, 'getValue', 'entityid');
        matches = [{
          id: String(cleanId),
          entityid: safeReadRecField(rec, 'getValue', 'entityid') || String(cleanId),
          companyname: comp,
          altname: safeReadRecField(rec, 'getValue', 'altname') || comp,
          email: safeReadRecField(rec, 'getValue', 'email'),
          phone: safeReadRecField(rec, 'getValue', 'phone'),
          creditlimit: Number(safeReadRecField(rec, 'getValue', 'creditlimit') || 0),
          balance: Number(safeReadRecField(rec, 'getValue', 'balance') || 0),
          overduebalance: Number(safeReadRecField(rec, 'getValue', 'overduebalance') || 0),
          unbilledorders: Number(safeReadRecField(rec, 'getValue', 'unbilledorders') || 0),
          terms: safeReadRecField(rec, 'getText', 'terms') || safeReadRecField(rec, 'getValue', 'terms')
        }];
        usedSql = `${usedSql} ; record.load(customer#${cleanId})`;
      } catch (eLoad) {
        errors.push(`cust_load: ${eLoad.message}`);
      }
    }

    // If keyword returned 0 matches, fetch up to 10 sample customers cleanly (OneWorld columns -> minimal -> N/search)
    if (matches.length === 0 && (candidates.length > 0 || !isNaN(cleanId))) {
      let sampleCustomers = [];
      try {
        sampleCustomers = trySuiteQl('SELECT id, entityid, companyname, altname, creditlimit, balancesearch AS balance, overduebalancesearch AS overduebalance FROM customer ORDER BY id DESC FETCH FIRST 10 ROWS ONLY');
      } catch (_) {
        try {
          sampleCustomers = trySuiteQl('SELECT id, entityid, companyname, creditlimit FROM customer ORDER BY id DESC FETCH FIRST 10 ROWS ONLY');
        } catch (__) {
          try {
            sampleCustomers = runSearchFallback(
              (search.Type && search.Type.CUSTOMER) || 'customer',
              [],
              ['entityid', 'companyname', 'balance', 'overduebalance', 'creditlimit'],
              10
            );
          } catch (___) {
            sampleCustomers = [];
          }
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
      const txnSqlSafe = `SELECT id, tranid, type, trandate, BUILTIN.DF(status) AS status, foreigntotal AS total, memo FROM transaction WHERE entity = ${custId} ORDER BY trandate DESC, id DESC FETCH FIRST 30 ROWS ONLY`;
      const txnSqlSim = `SELECT id, tranid, type, trandate, duedate, status, total, amountremaining, days_overdue, memo FROM transaction WHERE entity = ${custId} ORDER BY trandate DESC, id DESC FETCH FIRST 30 ROWS ONLY`;
      try {
        txns = trySuiteQl(txnSqlReal);
        usedSql = `${usedSql} ; ${txnSqlReal}`;
      } catch (te1) {
        errors.push(`txn_real_sql: ${te1.message}`);
        try {
          txns = trySuiteQl(txnSqlSafe);
          usedSql = `${usedSql} ; ${txnSqlSafe}`;
        } catch (te2) {
          errors.push(`txn_safe_sql: ${te2.message}`);
          try {
            txns = trySuiteQl(txnSqlSim);
            usedSql = `${usedSql} ; ${txnSqlSim}`;
          } catch (te3) {
            errors.push(`txn_sim_sql: ${te3.message}`);
            try {
              txns = runSearchFallback(
                'transaction',
                [['entity', 'anyof', String(custId)], 'AND', ['mainline', 'is', 'T']],
                ['tranid', 'type', 'trandate', 'status', 'total', 'memo'],
                30
              );
              usedSql = `${usedSql} ; N/search(transaction)`;
            } catch (te4) {
              errors.push(`txn_search: ${te4.message}`);
            }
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
    let pendingFulfillmentCount = 0;
    let invoiceCount = 0;
    let openInvoiceCount = 0;
    let overdueInvoiceCount = 0;
    for (const r of txns) {
      const tp = String(r.type || '');
      const statusStr = String(r.status || '');
      const rem = Number(r.amountremaining || 0);
      const due = String(r.duedate || '').slice(0, 10);
      if (/salesord/i.test(tp)) {
        salesOrderCount++;
        if (/pending\s*fulfill|待履行|部分履行|pending\s*billing/i.test(statusStr)) {
          pendingFulfillmentCount++;
        }
      }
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
        pendingFulfillmentCount,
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

  function getOrderFulfillmentStatus({ tranId, orderId, customerKeyword } = {}) {
    let cleanOrderId = parseNumericId(orderId);
    const rawTranId = String(tranId || '').trim();
    if (isNaN(cleanOrderId) && /^\d+$/.test(rawTranId)) {
      cleanOrderId = parseNumericId(rawTranId);
    }
    const cleanTranId = rawTranId && !/^\d+$/.test(rawTranId) ? rawTranId : '';
    const custCands = extractSearchCandidates(customerKeyword);
    const errors = [];
    let orders = [];
    let usedSql = '';

    // Step A: Locate Sales Order(s)
    const selectOrderReal = 'SELECT t.id, t.tranid, t.type, t.entity, BUILTIN.DF(t.entity) AS entityname, t.trandate, BUILTIN.DF(t.status) AS status, t.foreigntotal AS total, t.memo FROM transaction t';
    const selectOrderSim = 'SELECT id, tranid, type, entity, entityname, trandate, status, total, memo FROM transaction';

    const whereParts = ["t.type = 'SalesOrd'"];
    const wherePartsSim = ["type = 'SalesOrd'"];
    let joinCustomer = '';

    if (!isNaN(cleanOrderId)) {
      whereParts.push(`t.id = ${cleanOrderId}`);
      wherePartsSim.push(`id = ${cleanOrderId}`);
    } else if (cleanTranId) {
      const esc = escapeSqlLiteral(cleanTranId);
      whereParts.push(`UPPER(t.tranid) LIKE UPPER('%${esc}%')`);
      wherePartsSim.push(`UPPER(tranid) LIKE UPPER('%${esc}%')`);
    } else if (custCands.length) {
      joinCustomer = ' INNER JOIN customer c ON c.id = t.entity';
      whereParts.push(buildLikeOrClause(custCands, ['c.companyname', 'c.altname', 'c.entityid']));
      wherePartsSim.push(buildLikeOrClause(custCands, ['entityname']));
    }

    const orderSqlReal = `${selectOrderReal}${joinCustomer} WHERE ${whereParts.join(' AND ')} ORDER BY t.trandate DESC, t.id DESC FETCH FIRST 10 ROWS ONLY`;
    const orderSqlSim = `${selectOrderSim} WHERE ${wherePartsSim.join(' AND ')} ORDER BY trandate DESC, id DESC FETCH FIRST 10 ROWS ONLY`;

    try {
      usedSql = orderSqlReal;
      orders = trySuiteQl(orderSqlReal);
    } catch (e1) {
      errors.push(`order_real_sql: ${e1.message}`);
      try {
        usedSql = orderSqlSim;
        orders = trySuiteQl(orderSqlSim);
      } catch (e2) {
        errors.push(`order_sim_sql: ${e2.message}`);
        try {
          const filters = [['mainline', 'is', 'T']];
          if (!isNaN(cleanOrderId)) filters.push('AND', ['internalid', 'anyof', String(cleanOrderId)]);
          else if (cleanTranId) filters.push('AND', ['tranid', 'contains', cleanTranId]);
          else if (custCands.length) filters.push('AND', ['customer.companyname', 'contains', custCands[0]]);
          usedSql = 'N/search(salesorder)';
          orders = runSearchFallback(
            (search.Type && search.Type.SALES_ORDER) || 'salesorder',
            filters,
            ['tranid', 'entity', 'trandate', 'status', 'total', 'memo'],
            10
          );
        } catch (e3) {
          errors.push(`order_search: ${e3.message}`);
        }
      }
    }

    // Direct record.load fallback for known numeric orderId
    if (orders.length === 0 && !isNaN(cleanOrderId)) {
      try {
        const rec = record.load({ type: (record.Type && record.Type.SALES_ORDER) || 'salesorder', id: cleanOrderId });
        orders = [{
          id: String(cleanOrderId),
          tranid: safeReadRecField(rec, 'getValue', 'tranid') || `SO#${cleanOrderId}`,
          type: 'SalesOrd',
          entity: safeReadRecField(rec, 'getValue', 'entity'),
          entityname: safeReadRecField(rec, 'getText', 'entity') || safeReadRecField(rec, 'getValue', 'entityname'),
          trandate: safeReadRecField(rec, 'getValue', 'trandate'),
          status: safeReadRecField(rec, 'getText', 'status') || safeReadRecField(rec, 'getValue', 'status'),
          total: Number(safeReadRecField(rec, 'getValue', 'total') || 0),
          memo: safeReadRecField(rec, 'getValue', 'memo')
        }];
        usedSql = `${usedSql} ; record.load(salesorder#${cleanOrderId})`;
      } catch (eLoad) {
        errors.push(`order_load: ${eLoad.message}`);
      }
    }

    if (orders.length === 0) {
      return {
        ok: true,
        matched: false,
        title: '销售订单发货状态',
        purpose: `未找到匹配的销售订单 (${cleanTranId || orderId || customerKeyword || ''})`,
        message: '未找到匹配的销售订单，请核对订单号（如 SO1168）或客户名称。',
        orders: [],
        lines: [],
        fulfillments: [],
        rows: [],
        rowCount: 0,
        sql: usedSql,
        lookupErrors: errors.length ? errors : undefined
      };
    }

    // Step B: Query lines & linked Item Fulfillments for top matched order
    const topOrder = orders[0];
    const soId = parseInt(String(topOrder.id), 10);
    let lines = [];
    let fulfillments = [];
    if (!isNaN(soId)) {
      const lineSql = `SELECT tl.linesequencenumber AS line, tl.item, BUILTIN.DF(tl.item) AS itemname, ABS(tl.quantity) AS qty_ordered, ABS(tl.quantityshiprecv) AS qty_fulfilled, ABS(tl.quantitybilled) AS qty_billed, BUILTIN.DF(tl.location) AS location FROM transactionline tl WHERE tl.transaction = ${soId} AND tl.mainline = 'F' AND tl.item IS NOT NULL ORDER BY tl.linesequencenumber FETCH FIRST 50 ROWS ONLY`;
      try {
        if (!configService.isLocalSimulator()) {
          lines = trySuiteQl(lineSql);
          usedSql = `${usedSql} ; ${lineSql}`;
        }
      } catch (le1) {
        errors.push(`order_lines_sql: ${le1.message}`);
      }
      if (!lines.length) {
        try {
          const rec = record.load({ type: (record.Type && record.Type.SALES_ORDER) || 'salesorder', id: soId });
          const count = rec.getLineCount ? rec.getLineCount({ sublistId: 'item' }) : 0;
          for (let i = 0; i < Math.min(count, 50); i++) {
            const qOrd = Number(rec.getSublistValue({ sublistId: 'item', fieldId: 'quantity', line: i }) || 0);
            const qFul = Number(rec.getSublistValue({ sublistId: 'item', fieldId: 'quantityfulfilled', line: i }) || 0);
            const qBil = Number(rec.getSublistValue({ sublistId: 'item', fieldId: 'quantitybilled', line: i }) || 0);
            lines.push({
              line: i + 1,
              item: rec.getSublistValue({ sublistId: 'item', fieldId: 'item', line: i }),
              itemname: rec.getSublistValue({ sublistId: 'item', fieldId: 'itemname', line: i }) || rec.getSublistText && rec.getSublistText({ sublistId: 'item', fieldId: 'item', line: i }) || '',
              qty_ordered: Math.abs(qOrd),
              qty_fulfilled: Math.abs(qFul),
              qty_billed: Math.abs(qBil),
              location: ''
            });
          }
        } catch (le2) {
          errors.push(`order_lines_load: ${le2.message}`);
        }
      }

      if (!configService.isLocalSimulator()) {
        const fulSql = `SELECT DISTINCT f.id, f.tranid, f.trandate, BUILTIN.DF(f.status) AS status, f.memo FROM PreviousTransactionLink ptl INNER JOIN transaction f ON f.id = ptl.nextdoc WHERE ptl.previousdoc = ${soId} AND f.type = 'ItemShip' ORDER BY f.trandate DESC FETCH FIRST 20 ROWS ONLY`;
        try {
          fulfillments = trySuiteQl(fulSql);
          usedSql = `${usedSql} ; ${fulSql}`;
        } catch (_) {
          fulfillments = [];
        }
      }
    }

    const totalOrderedQty = lines.reduce((s, l) => s + Number(l.qty_ordered || 0), 0);
    const totalFulfilledQty = lines.reduce((s, l) => s + Number(l.qty_fulfilled || 0), 0);
    const remainingToFulfillQty = Math.max(0, totalOrderedQty - totalFulfilledQty);
    const orderRows = orders.map((o) => ({
      tranid: o.tranid,
      entityname: o.entityname || o.entity || '',
      trandate: o.trandate || '',
      status: o.status || '',
      total: o.total,
      memo: o.memo || ''
    }));
    const rows = lines.length ? lines : orderRows;

    return {
      ok: true,
      matched: true,
      title: `订单发货状态: ${topOrder.tranid || '#' + topOrder.id}`,
      purpose: `销售订单发货与履行追踪 (${topOrder.tranid || topOrder.id})`,
      orders,
      lines,
      fulfillments,
      summary: {
        orderCount: orders.length,
        matchedOrder: topOrder.tranid || String(topOrder.id),
        customer: topOrder.entityname || '',
        status: topOrder.status || '',
        totalOrderedQty,
        totalFulfilledQty,
        remainingToFulfillQty,
        fulfillmentCount: fulfillments.length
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
    let sqlFallback = '';
    let sqlCore = '';
    let searchType = rt;
    let searchCols = ['entityid', 'companyname'];
    let searchFilters = [];

    if (rt === 'customer' || rt === 'vendor') {
      const wReal = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'altname', 'entityid'])}` : '';
      const wCore = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'entityid'])}` : '';
      sqlReal = rt === 'customer'
        ? `SELECT id, entityid, companyname, altname, email, creditlimit, balancesearch AS balance, overduebalancesearch AS overduebalance FROM customer ${wReal} ORDER BY balancesearch DESC, id DESC FETCH FIRST ${maxRows} ROWS ONLY`
        : `SELECT id, entityid, companyname, altname, email, balancesearch AS balance FROM vendor ${wReal} ORDER BY balancesearch DESC, id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = rt === 'customer'
        ? `SELECT id, entityid, companyname, altname, email, creditlimit FROM customer ${wReal} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`
        : `SELECT id, entityid, companyname, altname, email FROM vendor ${wReal} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = rt === 'customer'
        ? `SELECT id, entityid, companyname, email, creditlimit, balance, overduebalance FROM customer ${wCore} ORDER BY balance DESC FETCH FIRST ${maxRows} ROWS ONLY`
        : `SELECT id, entityid, companyname, email, balance FROM vendor ${wCore} ORDER BY balance DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      searchCols = rt === 'customer' ? ['entityid', 'companyname', 'email', 'creditlimit', 'balance', 'overduebalance'] : ['entityid', 'companyname', 'email', 'balance'];
      if (candidates.length) searchFilters = [['companyname', 'contains', candidates[0]], 'OR', ['entityid', 'contains', candidates[0]]];
    } else if (rt === 'item') {
      const w = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['itemid', 'displayname'])}` : '';
      sqlReal = `SELECT id, itemid, displayname, itemtype, description FROM item ${w} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = sqlReal;
      sqlCore = `SELECT id, itemid, displayname, itemtype, baseprice, quantityonhand, quantityavailable FROM item ${w} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      searchCols = ['itemid', 'displayname', 'itemtype'];
      if (candidates.length) searchFilters = [['itemid', 'contains', candidates[0]], 'OR', ['displayname', 'contains', candidates[0]]];
    } else if (rt === 'employee') {
      const w = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['entityid', 'firstname', 'lastname', 'email'])}` : '';
      sqlReal = `SELECT id, entityid, firstname, lastname, email, title FROM employee ${w} ORDER BY id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = sqlReal;
      sqlCore = sqlReal;
      searchCols = ['entityid', 'firstname', 'lastname', 'email'];
      if (candidates.length) searchFilters = [['entityid', 'contains', candidates[0]]];
    } else if (rt === 'location') {
      const w = candidates.length ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['name', 'fullname'])}` : "WHERE isinactive = 'F'";
      const wSimple = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['name'])}` : '';
      sqlReal = `SELECT id, name, fullname, isinactive FROM location ${w} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, name FROM location ${wSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = sqlReal;
      searchType = 'location';
      searchCols = ['name', 'isinactive'];
      searchFilters = candidates.length ? [['isinactive', 'is', 'F'], 'AND', ['name', 'contains', candidates[0]]] : [['isinactive', 'is', 'F']];
    } else if (rt === 'subsidiary') {
      const w = candidates.length ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['name', 'fullname'])}` : "WHERE isinactive = 'F'";
      const wSimple = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['name'])}` : '';
      sqlReal = `SELECT id, name, fullname, currency, country, isinactive FROM subsidiary ${w} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, name FROM subsidiary ${wSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = `SELECT id, name, currency, country FROM subsidiary ${wSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      searchType = 'subsidiary';
      searchCols = ['name', 'currency', 'country'];
      searchFilters = candidates.length ? [['name', 'contains', candidates[0]]] : [];
    } else if (rt === 'department') {
      const w = candidates.length ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['name', 'fullname'])}` : "WHERE isinactive = 'F'";
      const wSimple = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['name'])}` : '';
      sqlReal = `SELECT id, name, fullname, isinactive FROM department ${w} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, name FROM department ${wSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = sqlFallback;
      searchType = 'department';
      searchCols = ['name', 'isinactive'];
      searchFilters = candidates.length ? [['isinactive', 'is', 'F'], 'AND', ['name', 'contains', candidates[0]]] : [['isinactive', 'is', 'F']];
    } else if (rt === 'class' || rt === 'classification') {
      const w = candidates.length ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['name', 'fullname'])}` : "WHERE isinactive = 'F'";
      const wSimple = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['name'])}` : '';
      sqlReal = `SELECT id, name, fullname, isinactive FROM classification ${w} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, name FROM classification ${wSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = sqlFallback;
      searchType = 'classification';
      searchCols = ['name', 'isinactive'];
      searchFilters = candidates.length ? [['isinactive', 'is', 'F'], 'AND', ['name', 'contains', candidates[0]]] : [['isinactive', 'is', 'F']];
    } else if (rt === 'currency') {
      const wCur = candidates.length ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['name', 'symbol'])}` : "WHERE isinactive = 'F'";
      const wCurSimple = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['name', 'symbol'])}` : '';
      sqlReal = `SELECT id, name, symbol, isinactive FROM currency ${wCur} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, name, symbol FROM currency ${wCurSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = sqlFallback;
      searchType = 'currency';
      searchCols = ['name', 'symbol'];
      searchFilters = candidates.length ? [['name', 'contains', candidates[0]]] : [];
    } else if (rt === 'account') {
      const wAcct = candidates.length ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['acctnumber', 'acctname'])}` : "WHERE isinactive = 'F'";
      const wAcctSimple = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['acctnumber', 'acctname'])}` : '';
      sqlReal = `SELECT id, acctnumber, acctname, accttype, isinactive FROM account ${wAcct} ORDER BY acctnumber ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, acctnumber, acctname FROM account ${wAcctSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = sqlFallback;
      searchType = 'account';
      searchCols = ['number', 'name', 'type'];
      searchFilters = candidates.length ? [['name', 'contains', candidates[0]]] : [];
    } else if (rt === 'term' || rt === 'terms') {
      const wTerm = candidates.length ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['name'])}` : "WHERE isinactive = 'F'";
      const wSimple = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['name'])}` : '';
      sqlReal = `SELECT id, name, daysuntilnetdue, isinactive FROM term ${wTerm} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, name FROM term ${wSimple} ORDER BY id ASC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlCore = sqlFallback;
      searchType = 'term';
      searchCols = ['name', 'daysuntilnetdue'];
      searchFilters = candidates.length ? [['name', 'contains', candidates[0]]] : [];
    } else {
      const mappedType = txnTypeMap[rt];
      const condsJoin = [];
      const condsNoJoin = [];
      const condsCore = [];
      if (mappedType) {
        condsJoin.push(`t.type = '${mappedType}'`);
        condsNoJoin.push(`type = '${mappedType}'`);
        condsCore.push(`type = '${mappedType}'`);
        searchFilters.push(['type', 'anyof', mappedType]);
      }
      if (candidates.length) {
        condsJoin.push(buildLikeOrClause(candidates, ['t.tranid', 't.memo', 'e.altname', 'e.entityid']));
        condsNoJoin.push(buildLikeOrClause(candidates, ['tranid', 'memo']));
        condsCore.push(buildLikeOrClause(candidates, ['tranid', 'entityname', 'memo']));
        if (searchFilters.length) searchFilters.push('AND');
        searchFilters.push([['tranid', 'contains', candidates[0]], 'OR', ['memo', 'contains', candidates[0]]]);
      }
      const wJoin = condsJoin.length ? `WHERE ${condsJoin.join(' AND ')}` : '';
      const wNoJoin = condsNoJoin.length ? `WHERE ${condsNoJoin.join(' AND ')}` : '';
      const wCore = condsCore.length ? `WHERE ${condsCore.join(' AND ')}` : '';
      sqlReal = `SELECT t.id, t.tranid, t.type, BUILTIN.DF(t.entity) AS entityname, t.trandate, t.duedate, BUILTIN.DF(t.status) AS status, t.foreigntotal AS total, t.foreignamountunpaid AS amountremaining, t.memo FROM transaction t LEFT JOIN entity e ON e.id = t.entity ${wJoin} ORDER BY t.trandate DESC, t.id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
      sqlFallback = `SELECT id, tranid, type, BUILTIN.DF(entity) AS entityname, trandate, BUILTIN.DF(status) AS status, foreigntotal AS total, memo FROM transaction ${wNoJoin} ORDER BY trandate DESC, id DESC FETCH FIRST ${maxRows} ROWS ONLY`;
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
        usedSql = sqlFallback;
        rows = trySuiteQl(sqlFallback);
      } catch (e2) {
        errors.push(`fallback_sql: ${e2.message}`);
        try {
          usedSql = sqlCore;
          rows = trySuiteQl(sqlCore);
        } catch (e3) {
          errors.push(`core_sql: ${e3.message}`);
          try {
            usedSql = `N/search(${searchType})`;
            rows = runSearchFallback(searchType, searchFilters, searchCols, maxRows);
          } catch (e4) {
            errors.push(`search: ${e4.message}`);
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
    getOrderFulfillmentStatus,
    searchRecords,
    listSavedSearches,
    runSavedSearch
  };
});
