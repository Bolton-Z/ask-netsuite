/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/query', 'N/search', 'N/record', 'N/runtime', '../core/sql_guard', '../core/canvas_builder', '../core/config_service'], (query, search, record, runtime, sqlGuard, canvasBuilder, configService) => {
  const REAL_NS_SUITEQL_HINT = "Real NetSuite SuiteQL columns: customer(id, entityid, companyname, altname, email, phone, creditlimit, balancesearch, overduebalancesearch, unbilledorderssearch, oncredithold, BUILTIN.DF(terms)); vendor(id, entityid, companyname, altname, email, balancesearch, BUILTIN.DF(terms)); transaction(id, tranid, type, entity, BUILTIN.DF(entity), trandate, duedate, BUILTIN.DF(status), foreigntotal, foreignamountunpaid, memo); location(id, name, fullname, isinactive); subsidiary(id, name, currency, country, isinactive); department(id, name, isinactive); classification(id, name, isinactive); booleans MUST be 'T'/'F' (NEVER TRUE/FALSE); never use LIMIT; link Sales Order to Item Fulfillment via PreviousTransactionLink(previousdoc, nextdoc). WHERE filters on transaction.status MUST use BUILTIN.CF(status) with composite Type:Code values (e.g. BUILTIN.CF(status) IN ('SalesOrd:E','SalesOrd:F'), BUILTIN.CF(status) = 'CustInvc:A'), NEVER bare single-letter codes like 'A' or 'F'. Prefer get_customer_360, get_order_fulfillment_status, get_pending_orders, or search_records.";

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
      accountingperiod: ['id', 'periodname', 'startdate', 'enddate', 'closed', 'alllocked', 'arlocked', 'aplocked'],
      employee: ['id', 'entityid', 'firstname', 'lastname', 'email', 'title'],
      customfield: ['scriptid', 'label', 'fieldtype', 'appliestype'],
      script: ['id', 'scriptid', 'name', 'scripttype', 'apiversion'],
      scriptnote: ['internalid', 'scripttype', 'type', 'date', 'title', 'detail']
    };
    if (flags.oneWorld) tables.subsidiary = ['id', 'name', 'currency', 'country'];
    if (flags.inventory) {
      tables.inventorybalance = isSim
        ? ['id', 'item', 'itemid', 'itemname', 'location', 'locationname', 'quantityonhand', 'quantityavailable', 'quantitycommitted', 'status']
        : ['item', 'location', 'quantityonhand', 'quantityavailable'];
      if (!isSim) {
        tables.aggregateitemlocation = ['item', 'location', 'quantityonhand', 'quantityavailable', 'quantitycommitted', 'quantityonorder', 'reorderpoint', 'preferredstocklevel'];
      }
    }

    let customFields = [];
    try {
      customFields = trySuiteQl('SELECT scriptid, label, fieldtype, appliestype FROM customfield FETCH FIRST 50 ROWS ONLY');
    } catch (_) {
      customFields = [];
    }
    return { features: flags, isSimulator: isSim, topic: topic || 'all', tables, customFields };
  }

  function buildSuiteQlRemediationHint(errMsg, sqlText) {
    const msg = String(errMsg || '').toLowerCase();
    const sql = String(sqlText || '').toLowerCase();
    const tips = [];
    if ((sql.includes('inventorybalance') && msg.includes('status')) || sql.includes('inventorybalance')) {
      tips.push('inventorybalance has no status column on real NetSuite. Call get_inventory_exceptions instead, or query AggregateItemLocation(item, location, quantityonhand, quantityavailable, reorderpoint).');
    }
    if (msg.includes('days_overdue') || msg.includes('amountremaining') || sql.includes('days_overdue') || sql.includes('amountremaining')) {
      tips.push('transaction has no days_overdue/amountremaining in SuiteQL. Call get_ar_aging or get_ap_aging, or use foreignamountunpaid and duedate.');
    }
    if (msg.includes('entityname') || sql.includes('entityname')) {
      tips.push('transaction has no entityname column; use BUILTIN.DF(entity) AS entityname.');
    }
    if ((msg.includes('balance') || msg.includes('overduebalance')) && (sql.includes('customer') || sql.includes('vendor'))) {
      tips.push('Call get_customer_360, or use balancesearch / overduebalancesearch.');
    }
    if (sql.includes('scriptnote') && (msg.includes('scriptid') || sql.includes('scriptid'))) {
      tips.push('Call diagnose_script_logs, or join scriptnote sn LEFT JOIN script s ON s.id = sn.scripttype.');
    }
    tips.push('Fix the query or switch to the recommended built-in tool and retry instead of giving up.');
    return `${tips.join(' ')} ${REAL_NS_SUITEQL_HINT}`;
  }

  function buildEmptyResultHint(sqlText) {
    if (configService.isLocalSimulator()) return undefined;
    const sql = String(sqlText || '');
    if (/\bFROM\s+transaction\b/i.test(sql) && /\bstatus\s*(?:=|IN)\s*\(?\s*'[A-Z]'/i.test(sql) && !/\bBUILTIN\.CF\s*\(/i.test(sql)) {
      return "Query returned 0 rows. In real NetSuite SuiteQL, transaction.status in WHERE clauses is a composite key — you MUST use BUILTIN.CF(status) with Type:Code values (e.g. BUILTIN.CF(t.status) IN ('SalesOrd:E','SalesOrd:F') or BUILTIN.CF(t.status) = 'CustInvc:A'), NOT bare single letters like 'F' or 'A'. Prefer get_pending_orders / get_ar_aging / get_ap_aging or rewrite with BUILTIN.CF(status).";
    }
    return undefined;
  }

  function runSuiteQl({ sql, maxRows, purpose }) {
    const check = sqlGuard.validateAndNormalizeSql(sql, { maxRows: maxRows || 200 });
    if (!check.ok) {
      return { ok: false, error: check.error, code: check.code };
    }
    try {
      const results = trySuiteQl(check.sql);
      const columns = results.length ? Object.keys(results[0]) : [];
      const emptyHint = results.length === 0 ? buildEmptyResultHint(check.sql) : undefined;
      return Object.assign({
        ok: true,
        purpose: purpose || '',
        sql: check.sql,
        rowCount: results.length,
        columns,
        rows: results,
        csvPreview: canvasBuilder.rowsToCsv(columns, results.slice(0, 50))
      }, emptyHint ? { hint: emptyHint } : {});
    } catch (err) {
      const hasTrailingFetch = /\s+FETCH\s+(?:FIRST|NEXT)\s+\d+\s+ROWS?\s+ONLY\s*$/i.test(check.sql);
      if (hasTrailingFetch && /near:\s*FETCH|syntax error/i.test(err.message || '')) {
        const fallbackSql = check.sql.replace(/\s+FETCH\s+(?:FIRST|NEXT)\s+\d+\s+ROWS?\s+ONLY\s*$/i, '').trim();
        try {
          const rawResults = trySuiteQl(fallbackSql);
          const sliced = rawResults.slice(0, check.maxRows);
          const columns = sliced.length ? Object.keys(sliced[0]) : [];
          const emptyHint = sliced.length === 0 ? buildEmptyResultHint(fallbackSql) : undefined;
          return Object.assign({
            ok: true,
            purpose: purpose || '',
            sql: fallbackSql,
            rowCount: sliced.length,
            columns,
            rows: sliced,
            csvPreview: canvasBuilder.rowsToCsv(columns, sliced.slice(0, 50))
          }, emptyHint ? { hint: emptyHint } : {});
        } catch (err2) {
          const msg2 = err2.message || err.message || String(err2);
          return {
            ok: false,
            code: err2.name || err.name || 'SUITEQL_ERROR',
            error: msg2,
            sql: fallbackSql,
            hint: buildSuiteQlRemediationHint(msg2, fallbackSql)
          };
        }
      }
      const msg = err.message || String(err);
      return {
        ok: false,
        code: err.name || 'SUITEQL_ERROR',
        error: msg,
        sql: check.sql,
        hint: buildSuiteQlRemediationHint(msg, check.sql)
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
        if (/pending\s*fulfill|待履行|部分履行|pending\s*billing|待开票|待审批|pending\s*approval/i.test(statusStr)) {
          pendingFulfillmentCount++;
        }
      }
      if (/custinvc|invoice/i.test(tp)) {
        invoiceCount++;
        const isOpen = rem > 0 || /open|未结|待付/i.test(statusStr);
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

  function parseDateMs(val) {
    if (!val) return NaN;
    if (val instanceof Date) return val.getTime();
    const s = String(val).trim();
    const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    const slashYmd = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
    if (slashYmd) return Date.UTC(Number(slashYmd[1]), Number(slashYmd[2]) - 1, Number(slashYmd[3]));
    const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (mdy) return Date.UTC(Number(mdy[3]), Number(mdy[1]) - 1, Number(mdy[2]));
    const parsed = Date.parse(s);
    return isNaN(parsed) ? NaN : parsed;
  }

  function computeOverdueDays(row) {
    if (row.days_overdue !== undefined && row.days_overdue !== null && row.days_overdue !== '' && !isNaN(Number(row.days_overdue))) {
      return Math.max(0, Number(row.days_overdue));
    }
    const dueMs = parseDateMs(row.duedate);
    if (isNaN(dueMs)) return 0;
    return Math.max(0, Math.floor((Date.now() - dueMs) / 86400000));
  }

  function agingBucket(days) {
    if (days <= 0) return '未逾期';
    if (days <= 30) return '1-30天';
    if (days <= 60) return '31-60天';
    if (days <= 90) return '61-90天';
    return '90天+';
  }

  function classifyStock(raw) {
    const qoh = raw.quantityonhand !== undefined && raw.quantityonhand !== null && raw.quantityonhand !== '' ? Number(raw.quantityonhand) : 0;
    const qav = raw.quantityavailable !== undefined && raw.quantityavailable !== null && raw.quantityavailable !== '' ? Number(raw.quantityavailable) : qoh;
    const qcm = raw.quantitycommitted !== undefined && raw.quantitycommitted !== null && raw.quantitycommitted !== '' ? Number(raw.quantitycommitted) : 0;
    const rp = raw.reorderpoint !== undefined && raw.reorderpoint !== null && raw.reorderpoint !== '' ? Number(raw.reorderpoint) : null;
    let status = 'NORMAL';
    if (qoh < 0 || qav < 0) status = 'NEGATIVE';
    else if (qav <= 0) status = 'OUT_OF_STOCK';
    else if (rp !== null && qav <= rp) status = 'LOW';
    else if (raw.status === 'NEGATIVE' || raw.status === 'LOW') status = raw.status;
    return {
      id: raw.id !== undefined ? String(raw.id) : '',
      itemid: raw.itemid || '',
      itemname: raw.itemname || raw.displayname || raw.itemid || '',
      location: raw.location !== undefined && raw.location !== null ? raw.location : '',
      locationname: raw.locationname || (raw.location !== undefined && raw.location !== null ? String(raw.location) : ''),
      quantityonhand: qoh,
      quantityavailable: qav,
      quantitycommitted: qcm,
      reorderpoint: rp,
      status
    };
  }

  function getInventoryExceptions({ keyword, locationId, maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const limit = Math.min(100, Math.max(1, Number(maxRows || 50)));
    const candidates = extractSearchCandidates(keyword);
    const locNum = parseNumericId(locationId);
    const errors = [];
    let rows = [];
    let usedSql = '';
    let hasExceptions = true;

    if (isSim) {
      const conds = ["(status IN ('NEGATIVE', 'LOW') OR quantityonhand < 0 OR quantityavailable <= 0)"];
      if (!isNaN(locNum)) conds.push(`location = ${locNum}`);
      if (candidates.length) conds.push(buildLikeOrClause(candidates, ['itemid', 'itemname', 'locationname']));
      usedSql = `SELECT id, item, itemid, itemname, location, locationname, quantityonhand, quantityavailable, quantitycommitted, status FROM inventorybalance WHERE ${conds.join(' AND ')} ORDER BY quantityonhand ASC FETCH FIRST ${limit} ROWS ONLY`;
      try {
        rows = trySuiteQl(usedSql).map(classifyStock);
      } catch (e) {
        errors.push(`sim_sql: ${e.message}`);
      }
    } else {
      const extraConds = [];
      if (!isNaN(locNum)) extraConds.push(`ail.location = ${locNum}`);
      if (candidates.length) extraConds.push(buildLikeOrClause(candidates, ['i.itemid', 'i.displayname']));
      const extraSql = extraConds.length ? ` AND ${extraConds.join(' AND ')}` : '';
      const sqlTier1 = `SELECT i.id, i.itemid, i.displayname AS itemname, ail.location, BUILTIN.DF(ail.location) AS locationname, ail.quantityonhand, ail.quantityavailable, ail.quantitycommitted, ail.reorderpoint FROM AggregateItemLocation ail INNER JOIN item i ON i.id = ail.item WHERE i.isinactive = 'F' AND (ail.quantityonhand < 0 OR ail.quantityavailable <= 0 OR (ail.reorderpoint IS NOT NULL AND ail.quantityavailable <= ail.reorderpoint))${extraSql} ORDER BY ail.quantityonhand ASC, ail.quantityavailable ASC FETCH FIRST ${limit} ROWS ONLY`;
      const sqlTier1Overview = `SELECT i.id, i.itemid, i.displayname AS itemname, ail.location, BUILTIN.DF(ail.location) AS locationname, ail.quantityonhand, ail.quantityavailable, ail.quantitycommitted, ail.reorderpoint FROM AggregateItemLocation ail INNER JOIN item i ON i.id = ail.item WHERE i.isinactive = 'F' AND ail.quantityonhand IS NOT NULL${extraSql} ORDER BY ail.quantityavailable ASC FETCH FIRST 25 ROWS ONLY`;

      const ibConds = [];
      if (!isNaN(locNum)) ibConds.push(`ib.location = ${locNum}`);
      if (candidates.length) ibConds.push(buildLikeOrClause(candidates, ['i.itemid', 'i.displayname']));
      const ibExtra = ibConds.length ? ` AND ${ibConds.join(' AND ')}` : '';
      const sqlTier2 = `SELECT i.id, i.itemid, i.displayname AS itemname, ib.location, BUILTIN.DF(ib.location) AS locationname, ib.quantityonhand, ib.quantityavailable FROM inventorybalance ib INNER JOIN item i ON i.id = ib.item WHERE i.isinactive = 'F' AND (ib.quantityonhand < 0 OR ib.quantityavailable <= 0)${ibExtra} ORDER BY ib.quantityonhand ASC, ib.quantityavailable ASC FETCH FIRST ${limit} ROWS ONLY`;
      const sqlTier2Overview = `SELECT i.id, i.itemid, i.displayname AS itemname, ib.location, BUILTIN.DF(ib.location) AS locationname, ib.quantityonhand, ib.quantityavailable FROM inventorybalance ib INNER JOIN item i ON i.id = ib.item WHERE i.isinactive = 'F'${ibExtra} ORDER BY ib.quantityavailable ASC FETCH FIRST 25 ROWS ONLY`;

      try {
        usedSql = sqlTier1;
        rows = trySuiteQl(sqlTier1).map(classifyStock);
        if (!rows.length) {
          usedSql = sqlTier1Overview;
          const overview = trySuiteQl(sqlTier1Overview).map(classifyStock);
          if (overview.length) {
            rows = overview;
            hasExceptions = false;
          }
        }
      } catch (e1) {
        errors.push(`tier1_ail: ${e1.message}`);
        try {
          usedSql = sqlTier2;
          rows = trySuiteQl(sqlTier2).map(classifyStock);
          if (!rows.length) {
            usedSql = sqlTier2Overview;
            const overview = trySuiteQl(sqlTier2Overview).map(classifyStock);
            if (overview.length) {
              rows = overview;
              hasExceptions = false;
            }
          }
        } catch (e2) {
          errors.push(`tier2_ib: ${e2.message}`);
          try {
            usedSql = 'N/search(item)';
            const filters = [['isinactive', 'is', 'F']];
            const rawItems = runSearchFallback('item', filters, ['itemid', 'displayname', 'quantityonhand', 'quantityavailable', 'reorderpoint'], Math.max(limit, 80));
            let classified = rawItems.map(classifyStock);
            if (candidates.length) {
              classified = classified.filter((r) => candidates.some((c) => `${r.itemid} ${r.itemname}`.toLowerCase().includes(c.toLowerCase())));
            }
            const exceptions = classified.filter((r) => r.status !== 'NORMAL');
            if (exceptions.length) {
              rows = exceptions.sort((a, b) => a.quantityonhand - b.quantityonhand).slice(0, limit);
            } else {
              rows = classified.sort((a, b) => a.quantityavailable - b.quantityavailable).slice(0, 25);
              hasExceptions = false;
            }
          } catch (e3) {
            errors.push(`tier3_search: ${e3.message}`);
            return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
          }
        }
      }
    }

    const negativeCount = rows.filter((r) => r.status === 'NEGATIVE').length;
    const outOfStockCount = rows.filter((r) => r.status === 'OUT_OF_STOCK').length;
    const lowStockCount = rows.filter((r) => r.status === 'LOW').length;
    if (rows.length > 0 && negativeCount === 0 && outOfStockCount === 0 && lowStockCount === 0) {
      hasExceptions = false;
    }

    return {
      ok: true,
      matched: rows.length > 0,
      hasExceptions,
      title: '库存预警与负库存排查',
      purpose: hasExceptions ? '负库存 / 缺货 / 低库存预警商品排查' : '未发现异常库存，已返回可用库存最低商品概览',
      summary: {
        totalCount: rows.length,
        negativeCount,
        outOfStockCount,
        lowStockCount,
        hasExceptions
      },
      rows,
      rowCount: rows.length,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function buildAgingResult({ kind, entityKeyword, minDaysOverdue, maxRows } = {}) {
    const isAr = kind === 'AR';
    const isSim = configService.isLocalSimulator();
    const limit = Math.min(100, Math.max(1, Number(maxRows || 50)));
    const fetchLimit = Math.min(200, Math.max(limit, 100));
    const minDays = Number(minDaysOverdue || 0);
    const candidates = extractSearchCandidates(entityKeyword);
    const sqlType = isAr ? 'CustInvc' : 'VendBill';
    const searchType = isAr ? 'invoice' : 'vendorbill';
    const statusFilterCode = isAr ? 'CustInvc:A' : 'VendBill:A';
    const entityAlias = isAr ? 'customer' : 'vendor';
    const errors = [];
    let rawRows = [];
    let usedSql = '';

    if (isSim) {
      usedSql = `SELECT id, tranid, entityname AS ${entityAlias}, trandate, duedate, currency, total, amountremaining AS amount_unpaid, days_overdue, status, memo FROM transaction WHERE type = '${sqlType}' AND status = 'Open' ORDER BY days_overdue DESC, amountremaining DESC FETCH FIRST ${fetchLimit} ROWS ONLY`;
      try {
        rawRows = trySuiteQl(usedSql);
      } catch (e) {
        errors.push(`sim_sql: ${e.message}`);
        return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
      }
    } else {
      const sql1 = `SELECT t.id, t.tranid, BUILTIN.DF(t.entity) AS ${entityAlias}, t.trandate, t.duedate, BUILTIN.DF(t.currency) AS currency, t.foreigntotal AS total, t.foreignamountunpaid AS amount_unpaid, BUILTIN.DF(t.status) AS status, t.memo FROM transaction t LEFT JOIN entity e ON e.id = t.entity WHERE t.type = '${sqlType}' AND BUILTIN.CF(t.status) = '${statusFilterCode}' ORDER BY t.foreignamountunpaid DESC, t.duedate ASC FETCH FIRST ${fetchLimit} ROWS ONLY`;
      const sql2 = `SELECT id, tranid, BUILTIN.DF(entity) AS ${entityAlias}, trandate, duedate, foreigntotal AS total, foreignamountunpaid AS amount_unpaid, BUILTIN.DF(status) AS status, memo FROM transaction WHERE type = '${sqlType}' AND BUILTIN.CF(status) = '${statusFilterCode}' ORDER BY duedate ASC FETCH FIRST ${fetchLimit} ROWS ONLY`;
      const fetchViaSearch = () => runSearchFallback(
        searchType,
        [['mainline', 'is', 'T'], 'AND', ['status', 'anyof', statusFilterCode]],
        ['tranid', 'entity', 'trandate', 'duedate', 'total', 'amountremaining', 'status', 'memo'],
        fetchLimit
      ).map((r) => ({
        id: r.id,
        tranid: r.tranid,
        [entityAlias]: r.entity || '',
        trandate: r.trandate,
        duedate: r.duedate,
        total: Number(r.total || 0),
        amount_unpaid: Number(r.amountremaining ?? r.total ?? 0),
        status: r.status || 'Open',
        memo: r.memo || ''
      }));
      try {
        usedSql = sql1;
        rawRows = trySuiteQl(sql1);
      } catch (e1) {
        errors.push(`tier1_sql: ${e1.message}`);
        try {
          usedSql = sql2;
          rawRows = trySuiteQl(sql2);
        } catch (e2) {
          errors.push(`tier2_sql: ${e2.message}`);
          try {
            usedSql = `N/search(${searchType})`;
            rawRows = fetchViaSearch();
          } catch (e3) {
            errors.push(`tier3_search: ${e3.message}`);
            return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
          }
        }
      }
      if (!rawRows.length && !usedSql.includes('N/search(')) {
        try {
          const searchRows = fetchViaSearch();
          if (searchRows.length) {
            rawRows = searchRows;
            usedSql = `${usedSql} -> N/search(${searchType})`;
          }
        } catch (es) {
          errors.push(`zero_row_search: ${es.message}`);
        }
      }
    }

    let rows = rawRows.map((r) => {
      const days = computeOverdueDays(r);
      const unpaid = Number(r.amount_unpaid ?? r.foreignamountunpaid ?? r.amountremaining ?? r.total ?? 0) || 0;
      const entName = r[entityAlias] || r.entityname || r.entity || '';
      return {
        id: r.id !== undefined ? String(r.id) : '',
        tranid: r.tranid || '',
        [entityAlias]: entName,
        entityname: entName,
        trandate: r.trandate || '',
        duedate: r.duedate || '',
        currency: r.currency || '',
        total: Number(r.total || 0) || 0,
        amount_unpaid: unpaid,
        days_overdue: days,
        aging_bucket: agingBucket(days),
        status: r.status || 'Open',
        memo: r.memo || ''
      };
    });

    if (candidates.length) {
      rows = rows.filter((r) => candidates.some((c) => `${r[entityAlias]} ${r.tranid} ${r.memo}`.toLowerCase().includes(c.toLowerCase())));
    }
    if (minDays > 0) {
      rows = rows.filter((r) => r.days_overdue >= minDays);
    }

    rows.sort((a, b) => (b.days_overdue - a.days_overdue) || (b.amount_unpaid - a.amount_unpaid));
    rows = rows.slice(0, limit);

    const buckets = { '未逾期': 0, '1-30天': 0, '31-60天': 0, '61-90天': 0, '90天+': 0 };
    const byEntity = new Map();
    let totalUnpaidAmount = 0;
    let overdueAmount = 0;
    let overdueCount = 0;
    let maxDaysOverdue = 0;
    for (const r of rows) {
      totalUnpaidAmount += r.amount_unpaid;
      buckets[r.aging_bucket] = (buckets[r.aging_bucket] || 0) + r.amount_unpaid;
      if (r.days_overdue > 0) {
        overdueCount++;
        overdueAmount += r.amount_unpaid;
      }
      if (r.days_overdue > maxDaysOverdue) maxDaysOverdue = r.days_overdue;
      const key = r[entityAlias] || '未命名';
      byEntity.set(key, (byEntity.get(key) || 0) + r.amount_unpaid);
    }

    const topEntities = Array.from(byEntity.entries())
      .map(([name, amount]) => ({ name, amount: Number(amount.toFixed(2)) }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);

    const summary = isAr ? {
      openInvoiceCount: rows.length,
      overdueInvoiceCount: overdueCount,
      totalUnpaidAmount: Number(totalUnpaidAmount.toFixed(2)),
      overdueAmount: Number(overdueAmount.toFixed(2)),
      maxDaysOverdue,
      buckets,
      topCustomers: topEntities
    } : {
      openBillCount: rows.length,
      overdueBillCount: overdueCount,
      totalUnpaidAmount: Number(totalUnpaidAmount.toFixed(2)),
      overdueAmount: Number(overdueAmount.toFixed(2)),
      maxDaysOverdue,
      buckets,
      topVendors: topEntities
    };

    return {
      ok: true,
      matched: rows.length > 0,
      title: isAr ? '应收账款账龄与逾期分析' : '应付账款账龄与付款优先级',
      purpose: isAr ? '未结应收发票账龄分析' : '待付供应商账单账龄分析',
      summary,
      rows,
      rowCount: rows.length,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function getArAging({ customerKeyword, minDaysOverdue, maxRows } = {}) {
    return buildAgingResult({ kind: 'AR', entityKeyword: customerKeyword, minDaysOverdue, maxRows });
  }

  function getApAging({ vendorKeyword, minDaysOverdue, maxRows } = {}) {
    return buildAgingResult({ kind: 'AP', entityKeyword: vendorKeyword, minDaysOverdue, maxRows });
  }

  function getPeriodCloseStatus({ maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const flags = getFeatureFlags();
    const limit = Math.min(50, Math.max(1, Number(maxRows || 20)));
    const errors = [];
    const usedSqls = [];
    let openPeriods = [];
    let pendingJournals = [];
    let pendingBillingOrders = [];
    let unpostedTransactions = [];
    let eliminationEntries = [];

    // 1. Open accounting periods
    try {
      const pSql = isSim
        ? `SELECT id, periodname, startdate, enddate, closed FROM accountingperiod WHERE closed = 'F' ORDER BY id DESC FETCH FIRST 12 ROWS ONLY`
        : `SELECT id, periodname, startdate, enddate, closed, alllocked, arlocked, aplocked FROM accountingperiod WHERE closed = 'F' AND isquarter = 'F' AND isyear = 'F' ORDER BY startdate DESC FETCH FIRST 12 ROWS ONLY`;
      usedSqls.push(pSql);
      openPeriods = trySuiteQl(pSql);
    } catch (e1) {
      errors.push(`periods_t1: ${e1.message}`);
      try {
        const pSqlFb = `SELECT id, periodname, startdate, enddate, closed FROM accountingperiod WHERE closed = 'F' ORDER BY id DESC FETCH FIRST 12 ROWS ONLY`;
        usedSqls.push(pSqlFb);
        openPeriods = trySuiteQl(pSqlFb);
      } catch (e2) {
        errors.push(`periods_t2: ${e2.message}`);
      }
    }

    // 2. Pending approval journals
    try {
      const jSql = isSim
        ? `SELECT id, tranid, trandate, status, total, memo FROM transaction WHERE type = 'Journal' AND status = 'Pending Approval' ORDER BY trandate DESC FETCH FIRST ${limit} ROWS ONLY`
        : `SELECT id, tranid, trandate, BUILTIN.DF(status) AS status, foreigntotal AS total, memo FROM transaction WHERE type = 'Journal' AND BUILTIN.CF(status) = 'Journal:A' ORDER BY trandate DESC FETCH FIRST ${limit} ROWS ONLY`;
      usedSqls.push(jSql);
      pendingJournals = trySuiteQl(jSql);
    } catch (e) {
      errors.push(`journals: ${e.message}`);
    }

    // 3. Pending billing / unbilled orders
    try {
      const oSql = isSim
        ? `SELECT id, tranid, type, entityname, trandate, status, total, memo FROM transaction WHERE type = 'SalesOrd' AND status = 'Pending Billing' ORDER BY trandate DESC FETCH FIRST ${limit} ROWS ONLY`
        : `SELECT id, tranid, type, BUILTIN.DF(entity) AS entityname, trandate, BUILTIN.DF(status) AS status, foreigntotal AS total, memo FROM transaction WHERE (type = 'SalesOrd' OR type = 'PurchOrd') AND BUILTIN.CF(status) IN ('SalesOrd:E', 'SalesOrd:F', 'PurchOrd:E', 'PurchOrd:F') ORDER BY trandate DESC FETCH FIRST ${limit} ROWS ONLY`;
      usedSqls.push(oSql);
      pendingBillingOrders = trySuiteQl(oSql);
    } catch (e) {
      errors.push(`billing_orders: ${e.message}`);
    }

    // 4. Unposted transactions (Oracle netsuite-finance-analyst check)
    try {
      const uSql = isSim
        ? `SELECT id, tranid, type, entityname, trandate, status, total, memo FROM transaction WHERE status = 'Pending Approval' ORDER BY trandate DESC FETCH FIRST ${limit} ROWS ONLY`
        : `SELECT id, tranid, type, BUILTIN.DF(entity) AS entityname, trandate, BUILTIN.DF(status) AS status, foreigntotal AS total, memo FROM transaction WHERE posting = 'F' AND void = 'F' AND type IN ('Journal', 'CustInvc', 'VendBill', 'CustCred', 'VendCred') ORDER BY trandate DESC FETCH FIRST ${limit} ROWS ONLY`;
      usedSqls.push(uSql);
      unpostedTransactions = trySuiteQl(uSql);
    } catch (e) {
      errors.push(`unposted: ${e.message}`);
    }

    // 5. Elimination subsidiary activity (OneWorld real NetSuite)
    if (flags.oneWorld && !isSim) {
      try {
        const elSql = `SELECT t.id, t.tranid, t.type, t.trandate, sub.name AS subsidiaryname, t.foreigntotal AS total, t.memo FROM transaction t INNER JOIN transactionline tl ON tl.transaction = t.id INNER JOIN subsidiary sub ON sub.id = tl.subsidiary WHERE sub.iselimination = 'T' AND tl.mainline = 'T' ORDER BY t.trandate DESC FETCH FIRST 10 ROWS ONLY`;
        usedSqls.push(elSql);
        eliminationEntries = trySuiteQl(elSql);
      } catch (e) {
        errors.push(`elimination: ${e.message}`);
        eliminationEntries = [];
      }
    }

    const rows = [
      ...pendingJournals.map((j) => ({
        id: j.id !== undefined ? String(j.id) : '',
        type: 'Journal',
        category: '待审批日记账',
        tranid: j.tranid || `#${j.id}`,
        name: j.memo || 'Journal Entry',
        trandate: j.trandate || '',
        status: j.status || 'Pending Approval',
        total: Number(j.total || 0) || 0
      })),
      ...pendingBillingOrders.map((o) => ({
        id: o.id !== undefined ? String(o.id) : '',
        type: o.type || 'SalesOrd',
        category: o.type === 'PurchOrd' ? '待收票采购单' : '待开票销售单',
        tranid: o.tranid || `#${o.id}`,
        name: o.entityname || o.memo || '',
        trandate: o.trandate || '',
        status: o.status || '',
        total: Number(o.total || 0) || 0
      })),
      ...unpostedTransactions.map((u) => ({
        id: u.id !== undefined ? String(u.id) : '',
        type: u.type || '',
        category: '未过账凭证',
        tranid: u.tranid || `#${u.id}`,
        name: u.entityname || u.memo || u.type || '',
        trandate: u.trandate || '',
        status: u.status || 'Unposted',
        total: Number(u.total || 0) || 0
      })),
      ...openPeriods.map((p) => ({
        id: p.id !== undefined ? String(p.id) : '',
        type: 'accountingperiod',
        category: '未关闭会计期间',
        tranid: p.periodname || String(p.id),
        name: `${p.startdate || ''} ~ ${p.enddate || ''}`.trim(),
        trandate: p.enddate || p.startdate || '',
        status: p.alllocked === 'T' ? 'Locked(未关闭)' : 'Open',
        total: 0
      }))
    ];

    return {
      ok: true,
      matched: true,
      title: '月结关账检查',
      purpose: '未关闭会计期间、待审批日记账、未过账凭证、抵消分录及待开票/收票订单核查',
      summary: {
        openPeriodCount: openPeriods.length,
        pendingJournalCount: pendingJournals.length,
        pendingBillingOrderCount: pendingBillingOrders.length,
        unpostedTxnCount: unpostedTransactions.length,
        eliminationEntryCount: eliminationEntries.length
      },
      openPeriods,
      pendingJournals,
      pendingBillingOrders,
      unpostedTransactions,
      eliminationEntries,
      rows,
      rowCount: rows.length,
      sql: usedSqls.join(' ; '),
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function isIsoDate(str) {
    return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str.trim());
  }

  function formatUtcIsoDate(dateObj) {
    const y = dateObj.getUTCFullYear();
    const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const CREDIT_NORMAL_TYPES = /^(Income|OthIncome|AcctPay|CredCard|OthCurrLiab|LongTermLiab|DeferRevenue|Equity)$/i;
  const PNL_ACCT_TYPES = ['Income', 'OthIncome', 'COGS', 'Expense', 'OthExpense'];
  const BS_ACCT_TYPES = ['Bank', 'AcctRec', 'OthCurrAsset', 'FixedAsset', 'OthAsset', 'DeferExpense', 'UnbilledRec', 'AcctPay', 'CredCard', 'OthCurrLiab', 'LongTermLiab', 'DeferRevenue', 'Equity'];
  const CURRENT_ASSET_TYPES = /^(Bank|AcctRec|OthCurrAsset|DeferExpense|UnbilledRec)$/i;
  const CURRENT_LIAB_TYPES = /^(AcctPay|CredCard|OthCurrLiab|DeferRevenue)$/i;
  const PNL_SECTION_ORDER = {
    '1. 营业收入': 1,
    '2. 营业成本': 2,
    '3. 营业费用': 3,
    '4. 其他收入': 4,
    '5. 其他费用': 5
  };
  const BS_SECTION_ORDER = {
    '1. 流动资产': 1,
    '2. 非流动资产': 2,
    '3. 流动负债': 3,
    '4. 非流动负债': 4,
    '5. 所有者权益': 5
  };
  const NATIVE_REPORT_URLS = {
    income_statement: '/app/reporting/reportrunner.nl?cr=-200',
    comparative_income_statement: '/app/reporting/reportrunner.nl?cr=-200',
    balance_sheet: '/app/reporting/reportrunner.nl?cr=-202',
    trial_balance: '/app/reporting/reportrunner.nl?cr=-205'
  };

  function parseSinglePeriodBound(raw) {
    if (typeof raw !== 'string' && typeof raw !== 'number') return null;
    const s = String(raw).trim();
    if (!s) return null;
    if (isIsoDate(s)) {
      return { start: s, end: s, isFullYear: false, isSpan: false };
    }
    const yMatch = s.match(/^(\d{4})\s*年?$/);
    if (yMatch) {
      const y = yMatch[1];
      return { start: `${y}-01-01`, end: `${y}-12-31`, isFullYear: true, isSpan: true };
    }
    const mMatch = s.match(/^(\d{4})-(\d{1,2})$/);
    if (mMatch) {
      const y = Number(mMatch[1]);
      const m = Number(mMatch[2]);
      if (m >= 1 && m <= 12) {
        const mm = String(m).padStart(2, '0');
        const lastDay = formatUtcIsoDate(new Date(Date.UTC(y, m, 0)));
        return { start: `${y}-${mm}-01`, end: lastDay, isFullYear: false, isSpan: true };
      }
    }
    const qMatch = s.match(/^(\d{4})-?Q([1-4])$/i);
    if (qMatch) {
      const y = Number(qMatch[1]);
      const q = Number(qMatch[2]);
      const sm = (q - 1) * 3 + 1;
      const em = q * 3;
      const lastDay = formatUtcIsoDate(new Date(Date.UTC(y, em, 0)));
      return {
        start: `${y}-${String(sm).padStart(2, '0')}-01`,
        end: lastDay,
        isFullYear: false,
        isSpan: true
      };
    }
    return null;
  }

  function normalizePeriodRange(startIn, endIn) {
    const pStart = parseSinglePeriodBound(startIn);
    const pEnd = parseSinglePeriodBound(endIn);
    let start = '';
    let end = '';
    let isFullYear = false;
    if (pStart && pEnd) {
      start = pStart.start;
      end = pEnd.end;
      const ys = start.match(/^(\d{4})-01-01$/);
      isFullYear = Boolean(ys && end === `${ys[1]}-12-31`);
    } else if (pStart) {
      start = pStart.start;
      end = pStart.isSpan ? pStart.end : pStart.start;
      isFullYear = pStart.isFullYear;
    } else if (pEnd) {
      start = pEnd.isSpan ? pEnd.start : pEnd.end;
      end = pEnd.end;
      isFullYear = pEnd.isFullYear;
    }
    return { start, end, isFullYear, matchedStart: Boolean(pStart), matchedEnd: Boolean(pEnd) };
  }

  function shiftYearRange(startIso, endIso, deltaYears) {
    const sm = String(startIso || '').match(/^(\d{4})-(\d{2}-\d{2})$/);
    const em = String(endIso || '').match(/^(\d{4})-(\d{2}-\d{2})$/);
    if (!sm || !em) return null;
    const sy = Number(sm[1]) + deltaYears;
    const ey = Number(em[1]) + deltaYears;
    let endMd = em[2];
    if (endMd === '02-29' && !((ey % 4 === 0 && ey % 100 !== 0) || ey % 400 === 0)) {
      endMd = '02-28';
    }
    let startMd = sm[2];
    if (startMd === '02-29' && !((sy % 4 === 0 && sy % 100 !== 0) || sy % 400 === 0)) {
      startMd = '02-28';
    }
    return { start: `${sy}-${startMd}`, end: `${ey}-${endMd}` };
  }

  function resolveVarianceDates(startDate, endDate, priorStartDate, priorEndDate) {
    const now = new Date();
    const todayIso = formatUtcIsoDate(now);
    const curMonthStart = formatUtcIsoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
    const primary = normalizePeriodRange(startDate, endDate);
    const start = primary.start || curMonthStart;
    const end = primary.end || todayIso;

    const priorNorm = normalizePeriodRange(priorStartDate, priorEndDate);
    let priorStart = priorNorm.start;
    let priorEnd = priorNorm.end;
    if (!priorStart || !priorEnd) {
      const fyMatch = start.match(/^(\d{4})-01-01$/);
      if (fyMatch && end === `${fyMatch[1]}-12-31`) {
        const py = Number(fyMatch[1]) - 1;
        priorStart = `${py}-01-01`;
        priorEnd = `${py}-12-31`;
      } else {
        const parts = start.split('-').map(Number);
        const prevStartDt = new Date(Date.UTC(parts[0], parts[1] - 2, 1));
        const prevEndDt = new Date(Date.UTC(parts[0], parts[1] - 1, 0));
        priorStart = formatUtcIsoDate(prevStartDt);
        priorEnd = formatUtcIsoDate(prevEndDt);
      }
    }
    return { start, end, priorStart, priorEnd };
  }

  function round2(n) {
    return Math.round((Number(n || 0) || 0) * 100) / 100;
  }

  function pctChange(curr, prev) {
    const p = Number(prev || 0) || 0;
    if (p === 0) return null;
    return Math.round((((Number(curr || 0) || 0) - p) / Math.abs(p)) * 1000) / 10;
  }

  function computeNormalBalance(acctType, row) {
    const isCredit = CREDIT_NORMAL_TYPES.test(String(acctType || ''));
    const hasDebit = row && row.debit_amt !== undefined && row.debit_amt !== null;
    const hasCredit = row && row.credit_amt !== undefined && row.credit_amt !== null;
    if (hasDebit || hasCredit) {
      const dr = Number(row.debit_amt || 0) || 0;
      const cr = Number(row.credit_amt || 0) || 0;
      return round2(isCredit ? (cr - dr) : (dr - cr));
    }
    const raw = Number((row && row.raw_amount) || 0) || 0;
    return round2(isCredit ? -raw : raw);
  }

  function resolveRootSubsidiary(flags, subNum, usedSqls, errors) {
    if (!flags || !flags.oneWorld || !isNaN(subNum)) return null;
    const sql = "SELECT id, name, currency, parent, iselimination FROM subsidiary WHERE isinactive = 'F' FETCH FIRST 50 ROWS ONLY";
    try {
      if (usedSqls) usedSqls.push(sql);
      const rows = trySuiteQl(sql);
      const valid = (rows || []).filter((r) => r && r.id !== undefined && r.id !== null && r.id !== '' && !isNaN(Number(r.id)) && r.account_id === undefined);
      if (!valid.length) return null;
      const nonElim = valid.filter((r) => String(r.iselimination || 'F').toUpperCase() !== 'T');
      const root = nonElim.find((r) => r.parent === null || r.parent === undefined || String(r.parent).trim() === '') || nonElim[0] || null;
      if (!root) return null;
      return { id: Number(root.id), name: String(root.name || ''), currency: root.currency };
    } catch (e) {
      if (errors) errors.push(`root_subsidiary: ${e.message}`);
      return null;
    }
  }

  function queryGlAccountBalances({
    startDate,
    endDate,
    asOfDate,
    acctTypes,
    subsidiaryId,
    rateColumn = 'averagerate',
    fetchLimit = 200,
    flags,
    rootSub,
    errors,
    usedSqls,
    label = 'gl'
  }) {
    const subNum = parseNumericId(subsidiaryId);
    const typeClause = Array.isArray(acctTypes) && acctTypes.length
      ? `AND a.accttype IN (${acctTypes.map((t) => `'${String(t).replace(/'/g, '')}'`).join(', ')})`
      : '';
    const subFilterPlain = !isNaN(subNum) ? `AND tl.subsidiary = ${subNum}` : '';
    const periodDateWhere = asOfDate
      ? `ap.isquarter = 'F' AND ap.isyear = 'F' AND ap.enddate <= TO_DATE('${asOfDate}', 'YYYY-MM-DD')`
      : `ap.isquarter = 'F' AND ap.isyear = 'F' AND ap.startdate >= TO_DATE('${startDate}', 'YYYY-MM-DD') AND ap.enddate <= TO_DATE('${endDate}', 'YYYY-MM-DD')`;
    const txnDateWhere = asOfDate
      ? `t.trandate <= TO_DATE('${asOfDate}', 'YYYY-MM-DD')`
      : `t.trandate >= TO_DATE('${startDate}', 'YYYY-MM-DD') AND t.trandate <= TO_DATE('${endDate}', 'YYYY-MM-DD')`;

    const safeRateCol = rateColumn === 'currentrate' ? 'currentrate' : 'averagerate';
    const useCer = Boolean(rootSub && rootSub.id && isNaN(subNum));
    const cerJoin = useCer
      ? ` LEFT JOIN consolidatedexchangerate cer ON cer.postingperiod = t.postingperiod AND cer.fromsubsidiary = tl.subsidiary AND cer.tosubsidiary = ${rootSub.id}`
      : '';
    const sumColsTier1 = useCer
      ? `SUM(COALESCE(tal.debit, 0) * COALESCE(cer.${safeRateCol}, 1)) AS debit_amt, SUM(COALESCE(tal.credit, 0) * COALESCE(cer.${safeRateCol}, 1)) AS credit_amt, SUM(COALESCE(tal.amount, 0) * COALESCE(cer.${safeRateCol}, 1)) AS raw_amount`
      : 'SUM(COALESCE(tal.debit, 0)) AS debit_amt, SUM(COALESCE(tal.credit, 0)) AS credit_amt, SUM(COALESCE(tal.amount, 0)) AS raw_amount';

    const baseJoinTier1 = `FROM transaction t INNER JOIN transactionline tl ON tl.transaction = t.id INNER JOIN transactionaccountingline tal ON tal.transaction = t.id AND tal.transactionline = tl.id INNER JOIN account a ON a.id = tal.account INNER JOIN accountingperiod ap ON ap.id = t.postingperiod${cerJoin}`;
    const baseWhereTier1 = `WHERE tal.posting = 'T' AND t.voided = 'F' AND (a.issummary = 'F' OR a.issummary IS NULL) AND tal.accountingbook = (SELECT id FROM accountingbook WHERE isprimary = 'T') ${typeClause} ${subFilterPlain}`;
    const sqlTier1Period = `SELECT a.id AS account_id, a.acctnumber, a.acctname, a.accttype, ${sumColsTier1} ${baseJoinTier1} ${baseWhereTier1} AND ${periodDateWhere} GROUP BY a.id, a.acctnumber, a.acctname, a.accttype ORDER BY a.acctnumber ASC FETCH FIRST ${fetchLimit} ROWS ONLY`;
    const sqlTier1Date = `SELECT a.id AS account_id, a.acctnumber, a.acctname, a.accttype, ${sumColsTier1} ${baseJoinTier1} ${baseWhereTier1} AND ${txnDateWhere} GROUP BY a.id, a.acctnumber, a.acctname, a.accttype ORDER BY a.acctnumber ASC FETCH FIRST ${fetchLimit} ROWS ONLY`;

    const subJoinTier2 = flags && flags.oneWorld && isNaN(subNum) ? ' LEFT JOIN subsidiary sub ON sub.id = tl.subsidiary' : '';
    const subFilterTier2 = !isNaN(subNum)
      ? `AND tl.subsidiary = ${subNum}`
      : (flags && flags.oneWorld ? "AND (sub.iselimination = 'F' OR sub.iselimination IS NULL)" : '');
    const sqlTier2 = `SELECT a.id AS account_id, a.acctnumber, a.acctname, a.accttype, SUM(COALESCE(tal.debit, 0)) AS debit_amt, SUM(COALESCE(tal.credit, 0)) AS credit_amt, SUM(COALESCE(tal.amount, 0)) AS raw_amount FROM transaction t INNER JOIN transactionline tl ON tl.transaction = t.id INNER JOIN transactionaccountingline tal ON tal.transaction = t.id AND tal.transactionline = tl.id INNER JOIN account a ON a.id = tal.account${subJoinTier2} WHERE tal.posting = 'T' AND t.voided = 'F' ${typeClause} AND ${txnDateWhere} ${subFilterTier2} GROUP BY a.id, a.acctnumber, a.acctname, a.accttype ORDER BY a.acctnumber ASC FETCH FIRST ${fetchLimit} ROWS ONLY`;

    const sqlTier3 = `SELECT a.id AS account_id, a.acctnumber, a.acctname, a.accttype, SUM(tal.amount) AS raw_amount FROM transactionaccountingline tal INNER JOIN transaction t ON t.id = tal.transaction INNER JOIN account a ON a.id = tal.account WHERE tal.posting = 'T' ${typeClause} AND ${txnDateWhere} GROUP BY a.id, a.acctnumber, a.acctname, a.accttype ORDER BY a.acctnumber ASC FETCH FIRST ${fetchLimit} ROWS ONLY`;

    try {
      usedSqls.push(sqlTier1Period);
      const periodRows = trySuiteQl(sqlTier1Period);
      if (Array.isArray(periodRows) && periodRows.length > 0) {
        return { rows: periodRows, consolidatedUsed: useCer, dateFilterMode: 'accountingperiod' };
      }
      // Retry Tier 1 with trandate bounds for mid-month windows or accounts with non-standard period dates
      usedSqls.push(sqlTier1Date);
      const dateRows = trySuiteQl(sqlTier1Date);
      return { rows: dateRows || [], consolidatedUsed: useCer, dateFilterMode: 'trandate' };
    } catch (e1) {
      errors.push(`${label}_t1: ${e1.message}`);
      try {
        usedSqls.push(sqlTier2);
        const rows2 = trySuiteQl(sqlTier2);
        return { rows: rows2 || [], consolidatedUsed: false, dateFilterMode: 'trandate_t2' };
      } catch (e2) {
        errors.push(`${label}_t2: ${e2.message}`);
        try {
          usedSqls.push(sqlTier3);
          const rows3 = trySuiteQl(sqlTier3);
          return { rows: rows3 || [], consolidatedUsed: false, dateFilterMode: 'trandate_t3' };
        } catch (e3) {
          errors.push(`${label}_t3: ${e3.message}`);
          return { rows: [], consolidatedUsed: false, dateFilterMode: 'error' };
        }
      }
    }
  }

  function discoverAvailableGlYears(usedSqls, errors) {
    const sql1 = "SELECT TO_CHAR(t.trandate, 'YYYY') AS fiscal_year, COUNT(DISTINCT t.id) AS txn_count, MIN(TO_CHAR(t.trandate, 'YYYY-MM-DD')) AS min_date, MAX(TO_CHAR(t.trandate, 'YYYY-MM-DD')) AS max_date FROM transactionaccountingline tal INNER JOIN transaction t ON t.id = tal.transaction INNER JOIN account a ON a.id = tal.account WHERE tal.posting = 'T' AND t.voided = 'F' AND a.accttype IN ('Income', 'OthIncome', 'COGS', 'Expense', 'OthExpense') GROUP BY TO_CHAR(t.trandate, 'YYYY') ORDER BY fiscal_year DESC FETCH FIRST 10 ROWS ONLY";
    const sql2 = "SELECT ap.periodname, TO_CHAR(ap.startdate, 'YYYY-MM-DD') AS startdate, TO_CHAR(ap.enddate, 'YYYY-MM-DD') AS enddate, COUNT(DISTINCT t.id) AS txn_count FROM transaction t INNER JOIN accountingperiod ap ON ap.id = t.postingperiod WHERE t.posting = 'T' AND ap.isquarter = 'F' AND ap.isyear = 'F' GROUP BY ap.periodname, ap.startdate, ap.enddate ORDER BY ap.startdate DESC FETCH FIRST 12 ROWS ONLY";
    try {
      if (usedSqls) usedSqls.push(sql1);
      const rows = trySuiteQl(sql1);
      const valid = (rows || []).filter((r) => r && (r.fiscal_year !== undefined && r.fiscal_year !== null && String(r.fiscal_year).trim() !== ''));
      if (valid.length > 0) return valid;
    } catch (e1) {
      if (errors) errors.push(`discover_years_t1: ${e1.message}`);
    }
    try {
      if (usedSqls) usedSqls.push(sql2);
      const rows2 = trySuiteQl(sql2);
      return (rows2 || []).filter((r) => r && r.periodname);
    } catch (e2) {
      if (errors) errors.push(`discover_years_t2: ${e2.message}`);
      return [];
    }
  }

  function pnlSectionForType(acctType) {
    const t = String(acctType || '').toLowerCase();
    if (t === 'income') return '1. 营业收入';
    if (t === 'cogs') return '2. 营业成本';
    if (t === 'expense') return '3. 营业费用';
    if (t === 'othincome') return '4. 其他收入';
    if (t === 'othexpense') return '5. 其他费用';
    return '3. 营业费用';
  }

  function bsSectionForType(acctType) {
    const t = String(acctType || '');
    if (CURRENT_ASSET_TYPES.test(t)) return '1. 流动资产';
    if (/^(FixedAsset|OthAsset)$/i.test(t)) return '2. 非流动资产';
    if (CURRENT_LIAB_TYPES.test(t)) return '3. 流动负债';
    if (/^LongTermLiab$/i.test(t)) return '4. 非流动负债';
    return '5. 所有者权益';
  }

  function getFinancialVariance({ mode, startDate, endDate, priorStartDate, priorEndDate, subsidiaryId, maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const flags = getFeatureFlags();
    const limit = Math.min(100, Math.max(1, Number(maxRows || 50)));
    const fetchLimit = Math.min(200, Math.max(limit, 100));
    const reqMode = String(mode || 'prior_period').toLowerCase() === 'budget' ? 'budget' : 'prior_period';
    const subNum = parseNumericId(subsidiaryId);
    let { start, end, priorStart, priorEnd } = resolveVarianceDates(startDate, endDate, priorStartDate, priorEndDate);
    const errors = [];
    const usedSqls = [];
    let effectiveMode = reqMode;
    let budgetFallbackUsed = false;
    let isPreliminary = false;
    let consolidatedUsed = false;
    let availablePeriods = [];
    let rows = [];

    const buildRowFromBalances = (acctNum, acctName, acctType, actualBal, compareBal) => {
      const isRevenue = /^(Income|OthIncome)$/i.test(String(acctType || ''));
      const actual = round2(actualBal);
      const compare = round2(compareBal);
      const varianceAmount = round2(actual - compare);
      const variancePct = compare !== 0 ? Math.round((varianceAmount / Math.abs(compare)) * 1000) / 10 : null;
      let direction = '持平';
      if (varianceAmount !== 0) {
        direction = isRevenue
          ? (varianceAmount > 0 ? '有利' : '不利')
          : (varianceAmount < 0 ? '有利' : '不利');
      }
      return {
        acctnumber: String(acctNum || ''),
        acctname: String(acctName || acctNum || ''),
        accttype: String(acctType || ''),
        actual_amount: actual,
        compare_amount: compare,
        variance_amount: varianceAmount,
        variance_pct: variancePct,
        direction
      };
    };

    if (isSim) {
      const simSql = 'SELECT * FROM transaction FETCH FIRST 200 ROWS ONLY';
      usedSqls.push(simSql);
      let allTxns = [];
      try {
        allTxns = trySuiteQl(simSql);
      } catch (e) {
        return { ok: false, error: e.message || String(e), sql: simSql, rowCount: 0, rows: [] };
      }
      if (!isNaN(subNum)) {
        allTxns = allTxns.filter((t) => Number(t.subsidiary) === subNum);
      }
      const inWindow = (t, s, e) => {
        const dt = String(t.trandate || '').slice(0, 10);
        return dt >= s && dt <= e;
      };
      let curTxns = allTxns.filter((t) => inWindow(t, start, end) && /^(CustInvc|VendBill|Journal)$/i.test(String(t.type || '')));
      let prevTxns = allTxns.filter((t) => inWindow(t, priorStart, priorEnd) && /^(CustInvc|VendBill|Journal)$/i.test(String(t.type || '')));

      // When default calendar window misses seeded 2026 dataset dates, compare the latest 2 periods in data
      if (curTxns.length === 0 && !parseSinglePeriodBound(startDate) && !parseSinglePeriodBound(endDate)) {
        const months = Array.from(new Set(
          allTxns
            .filter((t) => /^(CustInvc|VendBill|Journal)$/i.test(String(t.type || '')) && /^\d{4}-\d{2}/.test(String(t.trandate || '')))
            .map((t) => String(t.trandate).slice(0, 7))
        )).sort();
        if (months.length >= 1) {
          const curMonth = months[months.length - 1];
          const prevMonth = months.length >= 2 ? months[months.length - 2] : '';
          start = `${curMonth}-01`;
          end = `${curMonth}-31`;
          curTxns = allTxns.filter((t) => String(t.trandate || '').startsWith(curMonth) && /^(CustInvc|VendBill|Journal)$/i.test(String(t.type || '')));
          if (prevMonth) {
            priorStart = `${prevMonth}-01`;
            priorEnd = `${prevMonth}-31`;
            prevTxns = allTxns.filter((t) => String(t.trandate || '').startsWith(prevMonth) && /^(CustInvc|VendBill|Journal)$/i.test(String(t.type || '')));
          }
        }
      }

      if (reqMode === 'budget') {
        effectiveMode = 'prior_period';
        budgetFallbackUsed = true;
      }

      const sumByType = (list, typeCode) => list
        .filter((t) => String(t.type || '').toLowerCase() === typeCode.toLowerCase())
        .reduce((s, t) => s + (Number(t.total || 0) || 0), 0);

      rows = [
        buildRowFromBalances('4000', '主营业务收入 (CustInvc)', 'Income', sumByType(curTxns, 'CustInvc'), sumByType(prevTxns, 'CustInvc')),
        buildRowFromBalances('5000', '采购与营业成本 (VendBill)', 'COGS', sumByType(curTxns, 'VendBill'), sumByType(prevTxns, 'VendBill')),
        buildRowFromBalances('6000', '期间费用与调整 (Journal)', 'Expense', sumByType(curTxns, 'Journal'), sumByType(prevTxns, 'Journal'))
      ].filter((r) => r.actual_amount !== 0 || r.compare_amount !== 0);

      try {
        const openCheck = trySuiteQl("SELECT periodname FROM accountingperiod WHERE closed = 'F' FETCH FIRST 5 ROWS ONLY");
        isPreliminary = openCheck.length > 0;
      } catch (_) {
        isPreliminary = false;
      }
    } else {
      const rootSub = resolveRootSubsidiary(flags, subNum, usedSqls, errors);
      const curRes = queryGlAccountBalances({
        startDate: start,
        endDate: end,
        acctTypes: PNL_ACCT_TYPES,
        subsidiaryId,
        rateColumn: 'averagerate',
        fetchLimit,
        flags,
        rootSub,
        errors,
        usedSqls,
        label: 'actual'
      });
      const curRows = curRes.rows;
      consolidatedUsed = curRes.consolidatedUsed;
      let cmpRows = [];
      let isBudgetCompare = false;

      if (reqMode === 'budget') {
        const subBudget = !isNaN(subNum) ? `AND b.subsidiary = ${subNum}` : '';
        const bSql = `SELECT a.id AS account_id, a.acctnumber, a.acctname, a.accttype, SUM(b.amount) AS raw_amount FROM budget b INNER JOIN account a ON a.id = b.account INNER JOIN accountingperiod ap ON ap.id = b.period WHERE a.accttype IN ('Income', 'OthIncome', 'COGS', 'Expense', 'OthExpense') AND ap.startdate >= TO_DATE('${start}', 'YYYY-MM-DD') AND ap.enddate <= TO_DATE('${end}', 'YYYY-MM-DD') ${subBudget} GROUP BY a.id, a.acctnumber, a.acctname, a.accttype ORDER BY a.acctnumber ASC FETCH FIRST ${fetchLimit} ROWS ONLY`;
        try {
          usedSqls.push(bSql);
          cmpRows = trySuiteQl(bSql);
          if (cmpRows.length > 0) {
            isBudgetCompare = true;
          } else {
            budgetFallbackUsed = true;
            effectiveMode = 'prior_period';
            const pr = queryGlAccountBalances({
              startDate: priorStart,
              endDate: priorEnd,
              acctTypes: PNL_ACCT_TYPES,
              subsidiaryId,
              rateColumn: 'averagerate',
              fetchLimit,
              flags,
              rootSub,
              errors,
              usedSqls,
              label: 'prior_fallback'
            });
            cmpRows = pr.rows;
          }
        } catch (eb) {
          errors.push(`budget: ${eb.message}`);
          budgetFallbackUsed = true;
          effectiveMode = 'prior_period';
          const pr = queryGlAccountBalances({
            startDate: priorStart,
            endDate: priorEnd,
            acctTypes: PNL_ACCT_TYPES,
            subsidiaryId,
            rateColumn: 'averagerate',
            fetchLimit,
            flags,
            rootSub,
            errors,
            usedSqls,
            label: 'prior_fallback'
          });
          cmpRows = pr.rows;
        }
      } else {
        const pr = queryGlAccountBalances({
          startDate: priorStart,
          endDate: priorEnd,
          acctTypes: PNL_ACCT_TYPES,
          subsidiaryId,
          rateColumn: 'averagerate',
          fetchLimit,
          flags,
          rootSub,
          errors,
          usedSqls,
          label: 'prior'
        });
        cmpRows = pr.rows;
        consolidatedUsed = consolidatedUsed || pr.consolidatedUsed;
      }

      // Open-period check (non-fatal)
      try {
        const opSql = `SELECT periodname FROM accountingperiod WHERE closed = 'F' AND isquarter = 'F' AND isyear = 'F' AND startdate <= TO_DATE('${end}', 'YYYY-MM-DD') AND enddate >= TO_DATE('${start}', 'YYYY-MM-DD') FETCH FIRST 5 ROWS ONLY`;
        usedSqls.push(opSql);
        const openHits = trySuiteQl(opSql);
        isPreliminary = openHits.length > 0;
      } catch (_) {
        isPreliminary = false;
      }

      const acctMap = new Map();
      const upsert = (r, isActual) => {
        const key = String(r.account_id || r.acctnumber || r.acctname || '');
        if (!key) return;
        if (!acctMap.has(key)) {
          acctMap.set(key, {
            acctnumber: r.acctnumber || '',
            acctname: r.acctname || r.acctnumber || key,
            accttype: r.accttype || '',
            actualBal: 0,
            compareBal: 0
          });
        }
        const entry = acctMap.get(key);
        if (isActual) {
          entry.actualBal += computeNormalBalance(r.accttype || entry.accttype, r);
        } else if (isBudgetCompare) {
          const isRev = /^(Income|OthIncome)$/i.test(String(r.accttype || entry.accttype || ''));
          const rawCmp = Number(r.raw_amount || 0) || 0;
          entry.compareBal += isRev ? (rawCmp < 0 ? -rawCmp : rawCmp) : rawCmp;
        } else {
          entry.compareBal += computeNormalBalance(r.accttype || entry.accttype, r);
        }
      };
      for (const r of curRows) upsert(r, true);
      for (const r of cmpRows) upsert(r, false);

      rows = Array.from(acctMap.values()).map((a) => buildRowFromBalances(a.acctnumber, a.acctname, a.accttype, a.actualBal, a.compareBal));
      if (rows.length === 0) {
        availablePeriods = discoverAvailableGlYears(usedSqls, errors);
      }
    }

    rows.sort((a, b) => Math.abs(b.variance_amount) - Math.abs(a.variance_amount));

    let totalRevenueActual = 0;
    let totalRevenueCompare = 0;
    let totalExpenseActual = 0;
    let totalExpenseCompare = 0;
    for (const r of rows) {
      if (/^(Income|OthIncome)$/i.test(r.accttype)) {
        totalRevenueActual += r.actual_amount;
        totalRevenueCompare += r.compare_amount;
      } else {
        totalExpenseActual += r.actual_amount;
        totalExpenseCompare += r.compare_amount;
      }
    }
    totalRevenueActual = round2(totalRevenueActual);
    totalRevenueCompare = round2(totalRevenueCompare);
    totalExpenseActual = round2(totalExpenseActual);
    totalExpenseCompare = round2(totalExpenseCompare);
    const netIncomeActual = round2(totalRevenueActual - totalExpenseActual);
    const netIncomeCompare = round2(totalRevenueCompare - totalExpenseCompare);

    rows = rows.slice(0, limit);

    const caveats = [];
    const scopeLabel = !isNaN(subNum)
      ? `Subsidiary #${subNum}`
      : (flags.oneWorld
        ? (consolidatedUsed ? '合并折算口径 (Primary Book + Consolidated Rate)' : '未抵消汇总 (Pre-Elimination Aggregate)')
        : '单一公司');
    if (flags.oneWorld && isNaN(subNum) && !consolidatedUsed) {
      caveats.push('多子公司未指定 Subsidiary，金额为未抵消汇总 (Pre-Elimination Aggregate)，不可直接等同于合并报表。');
    } else if (flags.oneWorld && isNaN(subNum) && consolidatedUsed) {
      caveats.push('多子公司已按主账簿与 Consolidated Exchange Rate (Average Rate) 折算，内部抵消规则请以 NetSuite 原生标准利润表为准。');
    }
    if (isPreliminary) {
      caveats.push('包含未关账会计期间，数据为初步值 (Preliminary — Open Period)。');
    }
    if (budgetFallbackUsed) {
      caveats.push('当前账号未配置所选期间的预算表（Budget），已自动切换为上期实际对比（Actuals vs Prior Period）。');
    }

    return {
      ok: true,
      matched: rows.length > 0,
      title: effectiveMode === 'budget' ? '财务差异分析（实际 vs 预算）' : '财务差异分析（实际 vs 上期）',
      purpose: `${start} ~ ${end} ${effectiveMode === 'budget' ? '实际 vs 预算' : `对比 ${priorStart} ~ ${priorEnd}`}`,
      nativeReportUrl: NATIVE_REPORT_URLS.income_statement,
      availablePeriods: availablePeriods.length ? availablePeriods : undefined,
      summary: {
        mode: effectiveMode,
        startDate: start,
        endDate: end,
        priorStartDate: priorStart,
        priorEndDate: priorEnd,
        scopeLabel,
        isPreliminary,
        consolidatedUsed,
        totalRevenueActual,
        totalRevenueCompare,
        totalExpenseActual,
        totalExpenseCompare,
        netIncomeActual,
        netIncomeCompare,
        accountCount: rows.length,
        availablePeriods: availablePeriods.length ? availablePeriods : undefined,
        caveats
      },
      rows,
      rowCount: rows.length,
      sql: usedSqls.join(' ; '),
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function normalizeReportType(rawType, hasCompare) {
    const s = String(rawType || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (s === 'balance_sheet' || s === 'bs' || s === 'balance') return 'balance_sheet';
    if (s === 'trial_balance' || s === 'tb' || s === 'trial') return 'trial_balance';
    if (s === 'comparative_income_statement' || s === 'comparative_pnl' || s === 'compare_income' || s === 'compare_pnl') {
      return 'comparative_income_statement';
    }
    if (hasCompare) return 'comparative_income_statement';
    return 'income_statement';
  }

  function runFinancialReport({ reportType, startDate, endDate, compareStartDate, compareEndDate, subsidiaryId, maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const flags = getFeatureFlags();
    const limit = Math.min(200, Math.max(1, Number(maxRows || 100)));
    const fetchLimit = Math.min(300, Math.max(limit, 200));
    const subNum = parseNumericId(subsidiaryId);
    const hasCompareInput = Boolean((compareStartDate !== undefined && String(compareStartDate).trim()) || (compareEndDate !== undefined && String(compareEndDate).trim()));
    const normType = normalizeReportType(reportType, hasCompareInput);
    const isComparative = normType === 'comparative_income_statement';
    const nativeReportUrl = NATIVE_REPORT_URLS[normType] || NATIVE_REPORT_URLS.income_statement;

    const now = new Date();
    const todayIso = formatUtcIsoDate(now);
    const curYearStart = `${now.getUTCFullYear()}-01-01`;
    const primaryNorm = normalizePeriodRange(startDate, endDate);
    let start = primaryNorm.start || curYearStart;
    let end = primaryNorm.end || todayIso;
    if (normType === 'balance_sheet') {
      end = primaryNorm.end || primaryNorm.start || todayIso;
      start = end;
    }

    let compareStart = '';
    let compareEnd = '';
    if (isComparative) {
      const cmpNorm = normalizePeriodRange(compareStartDate, compareEndDate);
      if (cmpNorm.start && cmpNorm.end) {
        compareStart = cmpNorm.start;
        compareEnd = cmpNorm.end;
      } else {
        const shifted = shiftYearRange(start, end, -1);
        compareStart = shifted ? shifted.start : `${Number(start.slice(0, 4)) - 1}-01-01`;
        compareEnd = shifted ? shifted.end : `${Number(end.slice(0, 4)) - 1}-12-31`;
      }
    }

    const errors = [];
    const usedSqls = [];
    const caveats = [];
    let isPreliminary = false;
    let consolidatedUsed = false;
    let availablePeriods = [];
    let rows = [];
    let summary = {};
    let title = '';
    let purpose = '';

    const summarizePnlTotals = (list, field) => {
      let revenue = 0;
      let cogs = 0;
      let operatingExpense = 0;
      let otherIncome = 0;
      let otherExpense = 0;
      for (const r of list) {
        const val = Number(r[field] || 0) || 0;
        const t = String(r.accttype || '').toLowerCase();
        if (t === 'income') revenue += val;
        else if (t === 'cogs') cogs += val;
        else if (t === 'expense') operatingExpense += val;
        else if (t === 'othincome') otherIncome += val;
        else if (t === 'othexpense') otherExpense += val;
      }
      revenue = round2(revenue);
      cogs = round2(cogs);
      operatingExpense = round2(operatingExpense);
      otherIncome = round2(otherIncome);
      otherExpense = round2(otherExpense);
      const grossProfit = round2(revenue - cogs);
      const operatingIncome = round2(grossProfit - operatingExpense);
      const netIncome = round2(operatingIncome + otherIncome - otherExpense);
      const grossMarginPct = revenue !== 0 ? Math.round((grossProfit / Math.abs(revenue)) * 1000) / 10 : null;
      const netMarginPct = revenue !== 0 ? Math.round((netIncome / Math.abs(revenue)) * 1000) / 10 : null;
      return { revenue, cogs, grossProfit, grossMarginPct, operatingExpense, operatingIncome, otherIncome, otherExpense, netIncome, netMarginPct };
    };

    if (isSim) {
      const simSql = 'SELECT * FROM transaction FETCH FIRST 200 ROWS ONLY';
      usedSqls.push(simSql);
      let allTxns = [];
      try {
        allTxns = trySuiteQl(simSql);
      } catch (e) {
        return { ok: false, reportType: normType, error: e.message || String(e), sql: simSql, rowCount: 0, rows: [] };
      }
      if (!isNaN(subNum)) allTxns = allTxns.filter((t) => Number(t.subsidiary) === subNum);

      const inWin = (t, s, e) => {
        const dt = String(t.trandate || '').slice(0, 10);
        return dt >= s && dt <= e;
      };
      const sumType = (list, tp) => round2(
        list.filter((t) => String(t.type || '').toLowerCase() === tp.toLowerCase())
          .reduce((s, t) => s + (Number(t.total || 0) || 0), 0)
      );

      if (normType === 'balance_sheet') {
        title = '资产负债表 (Balance Sheet)';
        purpose = `截至 ${end}`;
        let arTotal = 0;
        try {
          const cSql = 'SELECT * FROM customer FETCH FIRST 200 ROWS ONLY';
          usedSqls.push(cSql);
          const custs = trySuiteQl(cSql);
          arTotal = round2(custs.reduce((s, c) => s + (Number(c.balance || 0) || 0), 0));
        } catch (_) { arTotal = 0; }
        const upto = allTxns.filter((t) => String(t.trandate || '').slice(0, 10) <= end);
        const apTotal = sumType(upto, 'VendBill');
        const netInc = round2(sumType(upto, 'CustInvc') - sumType(upto, 'VendBill') - sumType(upto, 'Journal'));
        rows = [
          { section: '1. 流动资产', acctnumber: '1120', acctname: '应收账款 (Accounts Receivable)', accttype: 'AcctRec', amount: arTotal },
          { section: '3. 流动负债', acctnumber: '2000', acctname: '应付账款 (Accounts Payable)', accttype: 'AcctPay', amount: apTotal },
          { section: '5. 所有者权益', acctnumber: '3900', acctname: '未分配利润/累计净损益 (Calculated Net Income)', accttype: 'Equity', amount: netInc }
        ];
        const totalAssets = arTotal;
        const totalLiabilities = apTotal;
        const totalEquity = netInc;
        summary = {
          asOfDate: end,
          totalAssets,
          totalLiabilities,
          totalEquity,
          cumulativeNetIncome: netInc,
          balanceCheckDiff: round2(totalAssets - (totalLiabilities + totalEquity)),
          accountCount: rows.length,
          scopeLabel: !isNaN(subNum) ? `Subsidiary #${subNum}` : '本地仿真环境 (Simulator)',
          isPreliminary: true,
          caveats: ['本地仿真数据仅按交易主表模拟生成，不包含完整总账科目分录。']
        };
      } else if (normType === 'trial_balance') {
        title = '试算平衡表 (Trial Balance)';
        purpose = `${start} ~ ${end}`;
        const win = allTxns.filter((t) => inWin(t, start, end));
        const rev = sumType(win, 'CustInvc');
        const cogs = sumType(win, 'VendBill');
        const exp = sumType(win, 'Journal');
        rows = [
          { acctnumber: '4000', acctname: '主营业务收入 (CustInvc)', accttype: 'Income', debit_amount: 0, credit_amount: rev, net_balance: round2(-rev) },
          { acctnumber: '5000', acctname: '采购与营业成本 (VendBill)', accttype: 'COGS', debit_amount: cogs, credit_amount: 0, net_balance: cogs },
          { acctnumber: '6000', acctname: '期间费用与调整 (Journal)', accttype: 'Expense', debit_amount: exp, credit_amount: 0, net_balance: exp }
        ];
        const totalDebit = round2(rows.reduce((s, r) => s + r.debit_amount, 0));
        const totalCredit = round2(rows.reduce((s, r) => s + r.credit_amount, 0));
        summary = {
          startDate: start,
          endDate: end,
          totalDebit,
          totalCredit,
          outOfBalance: round2(totalDebit - totalCredit),
          accountCount: rows.length,
          scopeLabel: !isNaN(subNum) ? `Subsidiary #${subNum}` : '本地仿真环境 (Simulator)',
          isPreliminary: true,
          caveats: ['本地仿真环境未生成复式借贷凭证，借贷合计仅供参考。']
        };
      } else {
        title = isComparative ? '对比利润表 (Comparative Income Statement)' : '利润表 (Income Statement)';
        purpose = isComparative ? `${start} ~ ${end} 对比 ${compareStart} ~ ${compareEnd}` : `${start} ~ ${end}`;
        const curTxns = allTxns.filter((t) => inWin(t, start, end) && /^(CustInvc|VendBill|Journal)$/i.test(String(t.type || '')));
        const cmpTxns = isComparative ? allTxns.filter((t) => inWin(t, compareStart, compareEnd) && /^(CustInvc|VendBill|Journal)$/i.test(String(t.type || ''))) : [];
        const base = [
          { section: '1. 营业收入', acctnumber: '4000', acctname: '主营业务收入 (CustInvc)', accttype: 'Income', cur: sumType(curTxns, 'CustInvc'), cmp: sumType(cmpTxns, 'CustInvc') },
          { section: '2. 营业成本', acctnumber: '5000', acctname: '采购与营业成本 (VendBill)', accttype: 'COGS', cur: sumType(curTxns, 'VendBill'), cmp: sumType(cmpTxns, 'VendBill') },
          { section: '3. 营业费用', acctnumber: '6000', acctname: '期间费用与调整 (Journal)', accttype: 'Expense', cur: sumType(curTxns, 'Journal'), cmp: sumType(cmpTxns, 'Journal') }
        ].filter((r) => r.cur !== 0 || r.cmp !== 0);
        rows = base.map((b) => isComparative
          ? {
            section: b.section,
            acctnumber: b.acctnumber,
            acctname: b.acctname,
            accttype: b.accttype,
            current_amount: b.cur,
            compare_amount: b.cmp,
            variance_amount: round2(b.cur - b.cmp),
            variance_pct: pctChange(b.cur, b.cmp)
          }
          : {
            section: b.section,
            acctnumber: b.acctnumber,
            acctname: b.acctname,
            accttype: b.accttype,
            amount: b.cur
          }
        );
        const curSum = summarizePnlTotals(rows, isComparative ? 'current_amount' : 'amount');
        summary = Object.assign({
          startDate: start,
          endDate: end,
          compareStartDate: isComparative ? compareStart : undefined,
          compareEndDate: isComparative ? compareEnd : undefined,
          scopeLabel: !isNaN(subNum) ? `Subsidiary #${subNum}` : '本地仿真环境 (Simulator)',
          isPreliminary: true,
          accountCount: rows.length
        }, curSum);
        if (isComparative) {
          const cmpSum = summarizePnlTotals(rows, 'compare_amount');
          Object.assign(summary, {
            compareRevenue: cmpSum.revenue,
            compareCogs: cmpSum.cogs,
            compareGrossProfit: cmpSum.grossProfit,
            compareOperatingExpense: cmpSum.operatingExpense,
            compareOperatingIncome: cmpSum.operatingIncome,
            compareOtherIncome: cmpSum.otherIncome,
            compareOtherExpense: cmpSum.otherExpense,
            compareNetIncome: cmpSum.netIncome,
            revenueVariance: round2(curSum.revenue - cmpSum.revenue),
            revenueVariancePct: pctChange(curSum.revenue, cmpSum.revenue),
            grossProfitVariance: round2(curSum.grossProfit - cmpSum.grossProfit),
            grossProfitVariancePct: pctChange(curSum.grossProfit, cmpSum.grossProfit),
            netIncomeVariance: round2(curSum.netIncome - cmpSum.netIncome),
            netIncomeVariancePct: pctChange(curSum.netIncome, cmpSum.netIncome)
          });
        }
        caveats.push('本地仿真模式基于交易主表模拟，生产环境自动切换至 NetSuite 总账表 (transactionaccountingline)。');
        summary.caveats = caveats;
      }
    } else {
      const rootSub = resolveRootSubsidiary(flags, subNum, usedSqls, errors);
      try {
        const opStart = isComparative && compareStart < start ? compareStart : start;
        const opSql = normType === 'balance_sheet'
          ? `SELECT periodname FROM accountingperiod WHERE closed = 'F' AND isquarter = 'F' AND isyear = 'F' AND enddate <= TO_DATE('${end}', 'YYYY-MM-DD') FETCH FIRST 5 ROWS ONLY`
          : `SELECT periodname FROM accountingperiod WHERE closed = 'F' AND isquarter = 'F' AND isyear = 'F' AND startdate <= TO_DATE('${end}', 'YYYY-MM-DD') AND enddate >= TO_DATE('${opStart}', 'YYYY-MM-DD') FETCH FIRST 5 ROWS ONLY`;
        usedSqls.push(opSql);
        const openHits = trySuiteQl(opSql);
        isPreliminary = Array.isArray(openHits) && openHits.length > 0;
      } catch (_) {
        isPreliminary = false;
      }

      if (normType === 'balance_sheet') {
        title = '资产负债表 (Balance Sheet)';
        purpose = `截至 ${end}`;
        const bsRes = queryGlAccountBalances({
          asOfDate: end,
          acctTypes: BS_ACCT_TYPES,
          subsidiaryId,
          rateColumn: 'currentrate',
          fetchLimit,
          flags,
          rootSub,
          errors,
          usedSqls,
          label: 'bs'
        });
        consolidatedUsed = bsRes.consolidatedUsed;
        const pnlRes = queryGlAccountBalances({
          asOfDate: end,
          acctTypes: PNL_ACCT_TYPES,
          subsidiaryId,
          rateColumn: 'averagerate',
          fetchLimit,
          flags,
          rootSub,
          errors,
          usedSqls,
          label: 'bs_net_income'
        });
        const pnlTemp = pnlRes.rows.map((r) => ({
          accttype: r.accttype || '',
          amount: computeNormalBalance(r.accttype, r)
        }));
        const cumulativeNetIncome = summarizePnlTotals(pnlTemp, 'amount').netIncome;

        const acctMap = new Map();
        for (const r of bsRes.rows) {
          const key = String(r.account_id || r.acctnumber || r.acctname || '');
          if (!key) continue;
          if (!acctMap.has(key)) {
            acctMap.set(key, {
              section: bsSectionForType(r.accttype),
              acctnumber: String(r.acctnumber || ''),
              acctname: String(r.acctname || r.acctnumber || key),
              accttype: String(r.accttype || ''),
              amount: 0
            });
          }
          acctMap.get(key).amount += computeNormalBalance(r.accttype, r);
        }
        rows = Array.from(acctMap.values()).map((r) => Object.assign({}, r, { amount: round2(r.amount) }));
        if (cumulativeNetIncome !== 0 || rows.length > 0) {
          rows.push({
            section: '5. 所有者权益',
            acctnumber: 'CALC-NI',
            acctname: '未分配利润/累计净损益 (Calculated Net Income)',
            accttype: 'Equity',
            amount: cumulativeNetIncome
          });
        }
        rows.sort((a, b) => (BS_SECTION_ORDER[a.section] || 9) - (BS_SECTION_ORDER[b.section] || 9) || a.acctnumber.localeCompare(b.acctnumber));
        const totalAssets = round2(rows.filter((r) => r.section === '1. 流动资产' || r.section === '2. 非流动资产').reduce((s, r) => s + r.amount, 0));
        const totalLiabilities = round2(rows.filter((r) => r.section === '3. 流动负债' || r.section === '4. 非流动负债').reduce((s, r) => s + r.amount, 0));
        const totalEquity = round2(rows.filter((r) => r.section === '5. 所有者权益').reduce((s, r) => s + r.amount, 0));
        rows = rows.slice(0, limit);
        if (rows.length === 0) availablePeriods = discoverAvailableGlYears(usedSqls, errors);

        const scopeLabel = !isNaN(subNum)
          ? `Subsidiary #${subNum}`
          : (flags.oneWorld
            ? (consolidatedUsed ? '合并折算口径 (Primary Book + Current Rate)' : '未抵消汇总 (Pre-Elimination Aggregate)')
            : '单一公司');
        if (flags.oneWorld && isNaN(subNum) && !consolidatedUsed) {
          caveats.push('多子公司未指定 Subsidiary，金额为未抵消汇总 (Pre-Elimination Aggregate)，不可直接等同于合并报表。');
        } else if (flags.oneWorld && isNaN(subNum) && consolidatedUsed) {
          caveats.push('资产负债表已按主账簿与 Consolidated Exchange Rate (Current Rate) 折算，内部抵消与留存收益结转请以 NetSuite 原生报表核对。');
        }
        if (isPreliminary) caveats.push('包含未关账会计期间，数据为初步值 (Preliminary — Open Period)。');
        summary = {
          asOfDate: end,
          totalAssets,
          totalLiabilities,
          totalEquity,
          cumulativeNetIncome,
          balanceCheckDiff: round2(totalAssets - (totalLiabilities + totalEquity)),
          accountCount: rows.length,
          scopeLabel,
          isPreliminary,
          consolidatedUsed,
          availablePeriods: availablePeriods.length ? availablePeriods : undefined,
          caveats
        };
      } else if (normType === 'trial_balance') {
        title = '试算平衡表 (Trial Balance)';
        purpose = `${start} ~ ${end}`;
        const tbRes = queryGlAccountBalances({
          startDate: start,
          endDate: end,
          subsidiaryId,
          rateColumn: 'averagerate',
          fetchLimit,
          flags,
          rootSub,
          errors,
          usedSqls,
          label: 'tb'
        });
        consolidatedUsed = tbRes.consolidatedUsed;
        const acctMap = new Map();
        for (const r of tbRes.rows) {
          const key = String(r.account_id || r.acctnumber || r.acctname || '');
          if (!key) continue;
          if (!acctMap.has(key)) {
            acctMap.set(key, {
              acctnumber: String(r.acctnumber || ''),
              acctname: String(r.acctname || r.acctnumber || key),
              accttype: String(r.accttype || ''),
              debit_amount: 0,
              credit_amount: 0
            });
          }
          const e = acctMap.get(key);
          const hasDr = r.debit_amt !== undefined && r.debit_amt !== null;
          const hasCr = r.credit_amt !== undefined && r.credit_amt !== null;
          if (hasDr || hasCr) {
            e.debit_amount += Number(r.debit_amt || 0) || 0;
            e.credit_amount += Number(r.credit_amt || 0) || 0;
          } else {
            const raw = Number(r.raw_amount || 0) || 0;
            if (raw >= 0) e.debit_amount += raw;
            else e.credit_amount += -raw;
          }
        }
        rows = Array.from(acctMap.values()).map((e) => {
          const debit_amount = round2(e.debit_amount);
          const credit_amount = round2(e.credit_amount);
          return {
            acctnumber: e.acctnumber,
            acctname: e.acctname,
            accttype: e.accttype,
            debit_amount,
            credit_amount,
            net_balance: round2(debit_amount - credit_amount)
          };
        }).sort((a, b) => a.acctnumber.localeCompare(b.acctnumber));
        const totalDebit = round2(rows.reduce((s, r) => s + r.debit_amount, 0));
        const totalCredit = round2(rows.reduce((s, r) => s + r.credit_amount, 0));
        rows = rows.slice(0, limit);
        if (rows.length === 0) availablePeriods = discoverAvailableGlYears(usedSqls, errors);

        const scopeLabel = !isNaN(subNum)
          ? `Subsidiary #${subNum}`
          : (flags.oneWorld
            ? (consolidatedUsed ? '合并折算口径 (Primary Book + Average Rate)' : '未抵消汇总 (Pre-Elimination Aggregate)')
            : '单一公司');
        if (flags.oneWorld && isNaN(subNum) && !consolidatedUsed) {
          caveats.push('多子公司未指定 Subsidiary，金额为未抵消汇总 (Pre-Elimination Aggregate)。');
        }
        if (isPreliminary) caveats.push('包含未关账会计期间，数据为初步值 (Preliminary — Open Period)。');
        summary = {
          startDate: start,
          endDate: end,
          totalDebit,
          totalCredit,
          outOfBalance: round2(totalDebit - totalCredit),
          accountCount: rows.length,
          scopeLabel,
          isPreliminary,
          consolidatedUsed,
          availablePeriods: availablePeriods.length ? availablePeriods : undefined,
          caveats
        };
      } else {
        title = isComparative ? '对比利润表 (Comparative Income Statement)' : '利润表 (Income Statement)';
        purpose = isComparative ? `${start} ~ ${end} 对比 ${compareStart} ~ ${compareEnd}` : `${start} ~ ${end}`;
        const curRes = queryGlAccountBalances({
          startDate: start,
          endDate: end,
          acctTypes: PNL_ACCT_TYPES,
          subsidiaryId,
          rateColumn: 'averagerate',
          fetchLimit,
          flags,
          rootSub,
          errors,
          usedSqls,
          label: 'pnl_cur'
        });
        consolidatedUsed = curRes.consolidatedUsed;
        const cmpRes = isComparative
          ? queryGlAccountBalances({
            startDate: compareStart,
            endDate: compareEnd,
            acctTypes: PNL_ACCT_TYPES,
            subsidiaryId,
            rateColumn: 'averagerate',
            fetchLimit,
            flags,
            rootSub,
            errors,
            usedSqls,
            label: 'pnl_cmp'
          })
          : { rows: [], consolidatedUsed: false };
        consolidatedUsed = consolidatedUsed || cmpRes.consolidatedUsed;

        const acctMap = new Map();
        const upsert = (r, isCur) => {
          const key = String(r.account_id || r.acctnumber || r.acctname || '');
          if (!key) return;
          if (!acctMap.has(key)) {
            acctMap.set(key, {
              section: pnlSectionForType(r.accttype),
              acctnumber: String(r.acctnumber || ''),
              acctname: String(r.acctname || r.acctnumber || key),
              accttype: String(r.accttype || ''),
              cur: 0,
              cmp: 0
            });
          }
          const e = acctMap.get(key);
          const bal = computeNormalBalance(r.accttype || e.accttype, r);
          if (isCur) e.cur += bal;
          else e.cmp += bal;
        };
        for (const r of curRes.rows) upsert(r, true);
        for (const r of cmpRes.rows) upsert(r, false);

        const allMapped = Array.from(acctMap.values()).map((e) => {
          const cur = round2(e.cur);
          const cmp = round2(e.cmp);
          if (isComparative) {
            return {
              section: e.section,
              acctnumber: e.acctnumber,
              acctname: e.acctname,
              accttype: e.accttype,
              current_amount: cur,
              compare_amount: cmp,
              variance_amount: round2(cur - cmp),
              variance_pct: pctChange(cur, cmp)
            };
          }
          return {
            section: e.section,
            acctnumber: e.acctnumber,
            acctname: e.acctname,
            accttype: e.accttype,
            amount: cur
          };
        }).sort((a, b) => (PNL_SECTION_ORDER[a.section] || 9) - (PNL_SECTION_ORDER[b.section] || 9) || a.acctnumber.localeCompare(b.acctnumber));

        const curSum = summarizePnlTotals(allMapped, isComparative ? 'current_amount' : 'amount');
        rows = allMapped.slice(0, limit);
        if (allMapped.length === 0) {
          availablePeriods = discoverAvailableGlYears(usedSqls, errors);
        }

        const scopeLabel = !isNaN(subNum)
          ? `Subsidiary #${subNum}`
          : (flags.oneWorld
            ? (consolidatedUsed ? '合并折算口径 (Primary Book + Average Rate)' : '未抵消汇总 (Pre-Elimination Aggregate)')
            : '单一公司');
        if (flags.oneWorld && isNaN(subNum) && !consolidatedUsed) {
          caveats.push('多子公司未指定 Subsidiary，金额为未抵消汇总 (Pre-Elimination Aggregate)，不可直接等同于合并报表。');
        } else if (flags.oneWorld && isNaN(subNum) && consolidatedUsed) {
          caveats.push('已按主账簿与 Consolidated Exchange Rate (Average Rate) 折算，内部抵消规则请以 NetSuite 原生标准利润表核对。');
        }
        if (isPreliminary) caveats.push('包含未关账会计期间，数据为初步值 (Preliminary — Open Period)。');
        if (allMapped.length === 0) {
          caveats.push('所选期间未查询到过账损益分录（可能是该期间无数据或当前角色无总账科目查看权限）。');
        }

        summary = Object.assign({
          startDate: start,
          endDate: end,
          compareStartDate: isComparative ? compareStart : undefined,
          compareEndDate: isComparative ? compareEnd : undefined,
          scopeLabel,
          isPreliminary,
          consolidatedUsed,
          accountCount: allMapped.length,
          availablePeriods: availablePeriods.length ? availablePeriods : undefined,
          caveats
        }, curSum);

        if (isComparative) {
          const cmpSum = summarizePnlTotals(allMapped, 'compare_amount');
          Object.assign(summary, {
            compareRevenue: cmpSum.revenue,
            compareCogs: cmpSum.cogs,
            compareGrossProfit: cmpSum.grossProfit,
            compareOperatingExpense: cmpSum.operatingExpense,
            compareOperatingIncome: cmpSum.operatingIncome,
            compareOtherIncome: cmpSum.otherIncome,
            compareOtherExpense: cmpSum.otherExpense,
            compareNetIncome: cmpSum.netIncome,
            revenueVariance: round2(curSum.revenue - cmpSum.revenue),
            revenueVariancePct: pctChange(curSum.revenue, cmpSum.revenue),
            grossProfitVariance: round2(curSum.grossProfit - cmpSum.grossProfit),
            grossProfitVariancePct: pctChange(curSum.grossProfit, cmpSum.grossProfit),
            netIncomeVariance: round2(curSum.netIncome - cmpSum.netIncome),
            netIncomeVariancePct: pctChange(curSum.netIncome, cmpSum.netIncome)
          });
        }
      }
    }

    const emptyHint = rows.length === 0 && availablePeriods.length
      ? `所选期间无过账总账数据。账号内有数据的期间/年份：${availablePeriods.map((p) => p.fiscal_year ? `${p.fiscal_year}年(${p.txn_count}笔)` : `${p.periodname}(${p.txn_count}笔)`).join('、')}`
      : undefined;

    return {
      ok: true,
      matched: rows.length > 0,
      reportType: normType,
      title,
      purpose,
      nativeReportUrl,
      availablePeriods: availablePeriods.length ? availablePeriods : undefined,
      emptyHint,
      summary,
      rows,
      rowCount: rows.length,
      sql: usedSqls.join(' ; '),
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function getCreditExposure({ customerKeyword, onlyExceptions, maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const limit = Math.min(100, Math.max(1, Number(maxRows || 50)));
    const fetchLimit = Math.min(200, Math.max(limit, 100));
    const candidates = extractSearchCandidates(customerKeyword);
    const errors = [];
    let rawRows = [];
    let usedSql = '';

    if (isSim) {
      const w = candidates.length ? `WHERE ${buildLikeOrClause(candidates, ['companyname', 'entityid'])}` : '';
      usedSql = `SELECT id, entityid, companyname, terms, creditlimit, balance, overduebalance, unbilledorders, oncredithold, status FROM customer ${w} ORDER BY overduebalance DESC, balance DESC FETCH FIRST ${fetchLimit} ROWS ONLY`;
      try {
        rawRows = trySuiteQl(usedSql);
      } catch (e) {
        return { ok: false, error: e.message || String(e), sql: usedSql, rowCount: 0, rows: [] };
      }
    } else {
      const w = candidates.length
        ? `WHERE isinactive = 'F' AND ${buildLikeOrClause(candidates, ['companyname', 'altname', 'entityid'])}`
        : "WHERE isinactive = 'F'";
      const sql1 = `SELECT id, entityid, companyname, altname, creditlimit, balancesearch AS balance, overduebalancesearch AS overduebalance, unbilledorderssearch AS unbilledorders, oncredithold, BUILTIN.DF(terms) AS terms, BUILTIN.DF(currency) AS currency FROM customer ${w} ORDER BY balancesearch DESC, id DESC FETCH FIRST ${fetchLimit} ROWS ONLY`;
      const sql2 = `SELECT id, entityid, companyname, altname, creditlimit, balancesearch AS balance, overduebalancesearch AS overduebalance FROM customer ${w} ORDER BY balancesearch DESC, id DESC FETCH FIRST ${fetchLimit} ROWS ONLY`;
      try {
        usedSql = sql1;
        rawRows = trySuiteQl(sql1);
      } catch (e1) {
        errors.push(`tier1_sql: ${e1.message}`);
        try {
          usedSql = sql2;
          rawRows = trySuiteQl(sql2);
        } catch (e2) {
          errors.push(`tier2_sql: ${e2.message}`);
          try {
            const filters = [['isinactive', 'is', 'F']];
            if (candidates.length) filters.push('AND', [['companyname', 'contains', candidates[0]], 'OR', ['entityid', 'contains', candidates[0]]]);
            usedSql = 'N/search(customer)';
            rawRows = runSearchFallback('customer', filters, ['entityid', 'companyname', 'creditlimit', 'balance', 'overduebalance', 'unbilledorders', 'oncredithold'], fetchLimit);
          } catch (e3) {
            errors.push(`tier3_search: ${e3.message}`);
            return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
          }
        }
      }
    }

    const severityRank = { HOLD: 0, OVER_LIMIT: 1, HIGH_UTIL: 2, OVERDUE: 3, NORMAL: 4 };
    let rows = rawRows.map((r) => {
      const creditlimit = round2(r.creditlimit || 0);
      const balance = round2(r.balance || 0);
      const overduebalance = round2(r.overduebalance || 0);
      const unbilledorders = round2(r.unbilledorders || 0);
      const totalExposure = round2(balance + unbilledorders);
      const utilPct = creditlimit > 0 ? Math.round((totalExposure / creditlimit) * 1000) / 10 : null;
      const overLimitAmount = creditlimit > 0 ? Math.max(0, round2(totalExposure - creditlimit)) : 0;
      const onCreditHold = /^(T|ON|YES|TRUE|1)$/i.test(String(r.oncredithold || ''));
      let riskLevel = 'NORMAL';
      if (onCreditHold) riskLevel = 'HOLD';
      else if (overLimitAmount > 0) riskLevel = 'OVER_LIMIT';
      else if (utilPct !== null && utilPct >= 80) riskLevel = 'HIGH_UTIL';
      else if (overduebalance > 0) riskLevel = 'OVERDUE';
      return {
        id: r.id !== undefined ? String(r.id) : '',
        recordtype: 'customer',
        entityid: r.entityid || '',
        companyname: r.companyname || r.altname || r.entityid || '',
        terms: r.terms || '',
        currency: r.currency || '',
        creditlimit,
        balance,
        overduebalance,
        unbilledorders,
        total_exposure: totalExposure,
        credit_utilization_pct: utilPct,
        over_limit_amount: overLimitAmount,
        on_credit_hold: onCreditHold,
        risk_level: riskLevel
      };
    });

    if (onlyExceptions === true) {
      rows = rows.filter((r) => r.risk_level !== 'NORMAL');
    }

    rows.sort((a, b) => (severityRank[a.risk_level] - severityRank[b.risk_level])
      || (b.over_limit_amount - a.over_limit_amount)
      || (b.overduebalance - a.overduebalance)
      || (b.total_exposure - a.total_exposure));
    rows = rows.slice(0, limit);

    const onHoldCount = rows.filter((r) => r.risk_level === 'HOLD').length;
    const overLimitCount = rows.filter((r) => r.risk_level === 'OVER_LIMIT').length;
    const highUtilCount = rows.filter((r) => r.risk_level === 'HIGH_UTIL').length;
    const overdueCustomerCount = rows.filter((r) => r.overduebalance > 0).length;
    const totalExposure = round2(rows.reduce((s, r) => s + r.total_exposure, 0));
    const totalOverdueBalance = round2(rows.reduce((s, r) => s + r.overduebalance, 0));
    const totalOverLimitAmount = round2(rows.reduce((s, r) => s + r.over_limit_amount, 0));

    return {
      ok: true,
      matched: rows.length > 0,
      title: '客户信用敞口与超额风险分析',
      purpose: onlyExceptions ? '异常信用敞口与冻结客户排查 (RB-FIN-027)' : '客户信用额度使用率与风险评估 (RB-FIN-027)',
      summary: {
        customerCount: rows.length,
        onHoldCount,
        overLimitCount,
        highUtilCount,
        overdueCustomerCount,
        totalExposure,
        totalOverdueBalance,
        totalOverLimitAmount
      },
      rows,
      rowCount: rows.length,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function getItemAvailability({ keyword, itemId, locationId, maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const limit = Math.min(100, Math.max(1, Number(maxRows || 50)));
    const itemNum = parseNumericId(itemId);
    const locNum = parseNumericId(locationId);
    const candidates = extractSearchCandidates(keyword);
    const errors = [];
    const usedSqls = [];
    let rows = [];
    let incomingPurchaseOrders = [];

    if (isSim) {
      const conds = [];
      if (!isNaN(itemNum)) conds.push(`item = ${itemNum}`);
      if (!isNaN(locNum)) conds.push(`location = ${locNum}`);
      if (candidates.length) conds.push(buildLikeOrClause(candidates, ['itemid', 'itemname', 'locationname']));
      const w = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const ibSql = `SELECT id, item, itemid, itemname, location, locationname, quantityonhand, quantityavailable, quantitycommitted, status FROM inventorybalance ${w} ORDER BY itemid ASC FETCH FIRST ${limit} ROWS ONLY`;
      usedSqls.push(ibSql);
      let ibRows = [];
      let itemRows = [];
      let poTxns = [];
      try {
        ibRows = trySuiteQl(ibSql);
        itemRows = trySuiteQl('SELECT id, itemid, displayname, itemtype, reorderpoint FROM item FETCH FIRST 100 ROWS ONLY');
        poTxns = trySuiteQl("SELECT * FROM transaction WHERE type = 'PurchOrd' FETCH FIRST 100 ROWS ONLY");
      } catch (e) {
        return { ok: false, error: e.message || String(e), sql: ibSql, rowCount: 0, rows: [] };
      }
      const itemMap = new Map();
      for (const it of itemRows) itemMap.set(String(it.id), it);

      const onOrderByItem = new Map();
      const targetItemIds = new Set(ibRows.map((r) => String(r.item)));
      for (const po of poTxns) {
        if (!/pending\s*receipt|partially\s*received|pending\s*bill/i.test(String(po.status || ''))) continue;
        for (const ln of (po.items || [])) {
          const idKey = String(ln.item);
          if (targetItemIds.size > 0 && !targetItemIds.has(idKey)) continue;
          const qty = Math.abs(Number(ln.quantity || 0) || 0);
          onOrderByItem.set(idKey, (onOrderByItem.get(idKey) || 0) + qty);
          incomingPurchaseOrders.push({
            id: String(po.id),
            tranid: po.tranid || '',
            vendor: po.entityname || '',
            trandate: po.trandate || '',
            status: po.status || '',
            item: ln.item,
            itemname: ln.itemname || (itemMap.get(idKey) && itemMap.get(idKey).displayname) || '',
            qty_ordered: qty,
            qty_received: 0
          });
        }
      }

      rows = ibRows.map((r) => {
        const meta = itemMap.get(String(r.item)) || {};
        const qoh = Number(r.quantityonhand || 0) || 0;
        const qav = Number(r.quantityavailable ?? qoh) || 0;
        return {
          id: String(r.item || r.id || ''),
          recordtype: 'item',
          itemid: r.itemid || meta.itemid || '',
          itemname: r.itemname || meta.displayname || '',
          itemtype: meta.itemtype || 'InvtPart',
          location: r.location,
          locationname: r.locationname || String(r.location || ''),
          quantityonhand: qoh,
          quantityavailable: qav,
          quantitycommitted: Number(r.quantitycommitted || 0) || 0,
          quantityonorder: onOrderByItem.get(String(r.item)) || 0,
          quantitybackordered: qav < 0 ? Math.abs(qav) : 0,
          reorderpoint: meta.reorderpoint !== undefined ? Number(meta.reorderpoint) : null
        };
      });
    } else {
      const conds = ["i.isinactive = 'F'"];
      if (!isNaN(itemNum)) conds.push(`i.id = ${itemNum}`);
      if (!isNaN(locNum)) conds.push(`ail.location = ${locNum}`);
      if (candidates.length) conds.push(buildLikeOrClause(candidates, ['i.itemid', 'i.displayname']));
      const sql1 = `SELECT i.id, i.itemid, i.displayname AS itemname, i.itemtype, ail.location, BUILTIN.DF(ail.location) AS locationname, ail.quantityonhand, ail.quantityavailable, ail.quantitycommitted, ail.quantityonorder, ail.quantitybackordered, ail.reorderpoint FROM AggregateItemLocation ail INNER JOIN item i ON i.id = ail.item WHERE ${conds.join(' AND ')} ORDER BY i.itemid ASC, ail.location ASC FETCH FIRST ${limit} ROWS ONLY`;

      const ibConds = ["i.isinactive = 'F'"];
      if (!isNaN(itemNum)) ibConds.push(`i.id = ${itemNum}`);
      if (!isNaN(locNum)) ibConds.push(`ib.location = ${locNum}`);
      if (candidates.length) ibConds.push(buildLikeOrClause(candidates, ['i.itemid', 'i.displayname']));
      const sql2 = `SELECT i.id, i.itemid, i.displayname AS itemname, i.itemtype, ib.location, BUILTIN.DF(ib.location) AS locationname, ib.quantityonhand, ib.quantityavailable FROM inventorybalance ib INNER JOIN item i ON i.id = ib.item WHERE ${ibConds.join(' AND ')} ORDER BY i.itemid ASC, ib.location ASC FETCH FIRST ${limit} ROWS ONLY`;

      try {
        usedSqls.push(sql1);
        rows = trySuiteQl(sql1).map((r) => ({
          id: String(r.id || ''),
          recordtype: 'item',
          itemid: r.itemid || '',
          itemname: r.itemname || r.itemid || '',
          itemtype: r.itemtype || '',
          location: r.location,
          locationname: r.locationname || String(r.location || ''),
          quantityonhand: Number(r.quantityonhand || 0) || 0,
          quantityavailable: Number(r.quantityavailable || 0) || 0,
          quantitycommitted: Number(r.quantitycommitted || 0) || 0,
          quantityonorder: Number(r.quantityonorder || 0) || 0,
          quantitybackordered: Number(r.quantitybackordered || 0) || 0,
          reorderpoint: r.reorderpoint !== undefined && r.reorderpoint !== null ? Number(r.reorderpoint) : null
        }));
      } catch (e1) {
        errors.push(`tier1_ail: ${e1.message}`);
        try {
          usedSqls.push(sql2);
          rows = trySuiteQl(sql2).map((r) => ({
            id: String(r.id || ''),
            recordtype: 'item',
            itemid: r.itemid || '',
            itemname: r.itemname || r.itemid || '',
            itemtype: r.itemtype || '',
            location: r.location,
            locationname: r.locationname || String(r.location || ''),
            quantityonhand: Number(r.quantityonhand || 0) || 0,
            quantityavailable: Number(r.quantityavailable || 0) || 0,
            quantitycommitted: 0,
            quantityonorder: 0,
            quantitybackordered: 0,
            reorderpoint: null
          }));
        } catch (e2) {
          errors.push(`tier2_ib: ${e2.message}`);
          try {
            usedSqls.push('N/search(item)');
            const rawItems = runSearchFallback('item', [['isinactive', 'is', 'F']], ['itemid', 'displayname', 'itemtype', 'quantityonhand', 'quantityavailable', 'quantityonorder', 'quantitybackordered', 'reorderpoint'], Math.max(limit, 80));
            let filtered = rawItems;
            if (!isNaN(itemNum)) filtered = filtered.filter((r) => String(r.id) === String(itemNum));
            else if (candidates.length) filtered = filtered.filter((r) => candidates.some((c) => `${r.itemid} ${r.displayname}`.toLowerCase().includes(c.toLowerCase())));
            rows = filtered.slice(0, limit).map((r) => ({
              id: String(r.id || ''),
              recordtype: 'item',
              itemid: r.itemid || '',
              itemname: r.displayname || r.itemid || '',
              itemtype: r.itemtype || '',
              location: '',
              locationname: '全仓汇总',
              quantityonhand: Number(r.quantityonhand || 0) || 0,
              quantityavailable: Number(r.quantityavailable || 0) || 0,
              quantitycommitted: 0,
              quantityonorder: Number(r.quantityonorder || 0) || 0,
              quantitybackordered: Number(r.quantitybackordered || 0) || 0,
              reorderpoint: r.reorderpoint !== undefined && r.reorderpoint !== null && r.reorderpoint !== '' ? Number(r.reorderpoint) : null
            }));
          } catch (e3) {
            errors.push(`tier3_search: ${e3.message}`);
            return { ok: false, error: errors.join(' | '), sql: usedSqls.join(' ; '), rowCount: 0, rows: [] };
          }
        }
      }

      const uniqueIds = Array.from(new Set(rows.map((r) => parseNumericId(r.id)).filter((n) => !isNaN(n)))).slice(0, 10);
      if (uniqueIds.length > 0) {
        const poSql = `SELECT t.id, t.tranid, BUILTIN.DF(t.entity) AS vendor, t.trandate, BUILTIN.DF(t.status) AS status, tl.item, BUILTIN.DF(tl.item) AS itemname, ABS(tl.quantity) AS qty_ordered, ABS(tl.quantityshiprecv) AS qty_received FROM transactionline tl INNER JOIN transaction t ON t.id = tl.transaction WHERE t.type = 'PurchOrd' AND BUILTIN.CF(t.status) IN ('PurchOrd:B', 'PurchOrd:D', 'PurchOrd:E') AND tl.mainline = 'F' AND tl.item IN (${uniqueIds.join(',')}) ORDER BY t.trandate ASC FETCH FIRST 20 ROWS ONLY`;
        try {
          usedSqls.push(poSql);
          incomingPurchaseOrders = trySuiteQl(poSql);
        } catch (epo) {
          errors.push(`open_po: ${epo.message}`);
          incomingPurchaseOrders = [];
        }
      }
    }

    const skuSet = new Set(rows.map((r) => r.itemid || r.id));
    return {
      ok: true,
      matched: rows.length > 0,
      title: '商品分仓可用库存与在途查询',
      purpose: '分仓在手/可用/已占用/在途采购库存快照 (RB-OPS-005)',
      summary: {
        skuCount: skuSet.size,
        locationRowCount: rows.length,
        totalOnHand: round2(rows.reduce((s, r) => s + r.quantityonhand, 0)),
        totalAvailable: round2(rows.reduce((s, r) => s + r.quantityavailable, 0)),
        totalCommitted: round2(rows.reduce((s, r) => s + r.quantitycommitted, 0)),
        totalOnOrder: round2(rows.reduce((s, r) => s + r.quantityonorder, 0)),
        totalBackordered: round2(rows.reduce((s, r) => s + r.quantitybackordered, 0)),
        openPoCount: incomingPurchaseOrders.length
      },
      incomingPurchaseOrders,
      rows,
      rowCount: rows.length,
      sql: usedSqls.join(' ; '),
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function getItemPurchasingHistory({ keyword, itemId, maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const limit = Math.min(100, Math.max(1, Number(maxRows || 40)));
    const itemNum = parseNumericId(itemId);
    const candidates = extractSearchCandidates(keyword);
    const errors = [];
    let rows = [];
    let usedSql = '';

    if (isSim) {
      usedSql = "SELECT * FROM transaction WHERE type IN ('PurchOrd', 'VendBill') ORDER BY trandate DESC FETCH FIRST 100 ROWS ONLY";
      let txns = [];
      let itemRows = [];
      try {
        txns = trySuiteQl(usedSql);
        itemRows = trySuiteQl('SELECT id, itemid, displayname FROM item FETCH FIRST 100 ROWS ONLY');
      } catch (e) {
        return { ok: false, error: e.message || String(e), sql: usedSql, rowCount: 0, rows: [] };
      }
      const itemMap = new Map();
      for (const it of itemRows) itemMap.set(String(it.id), it);
      const expanded = [];
      for (const tx of txns) {
        if (tx.type !== 'PurchOrd' && tx.type !== 'VendBill') continue;
        for (const ln of (tx.items || [])) {
          const itMeta = itemMap.get(String(ln.item)) || {};
          const row = {
            id: String(tx.id),
            tranid: tx.tranid || '',
            type: tx.type || '',
            vendor: tx.entityname || '',
            trandate: tx.trandate || '',
            status: tx.status || '',
            item_id: String(ln.item || ''),
            itemid: itMeta.itemid || '',
            itemname: ln.itemname || itMeta.displayname || '',
            quantity: Math.abs(Number(ln.quantity || 0) || 0),
            rate: Number(ln.rate || 0) || 0,
            amount: Math.abs(Number(ln.amount || 0) || 0)
          };
          const idMatch = isNaN(itemNum) || String(ln.item) === String(itemNum);
          const kwMatch = !candidates.length || candidates.some((c) => `${row.itemid} ${row.itemname} ${row.vendor} ${row.tranid} ${tx.memo || ''}`.toLowerCase().includes(c.toLowerCase()));
          if (idMatch && kwMatch) expanded.push(row);
        }
      }
      expanded.sort((a, b) => String(b.trandate || '').localeCompare(String(a.trandate || '')));
      rows = expanded.slice(0, limit);
    } else {
      const extraConds = [];
      if (!isNaN(itemNum)) extraConds.push(`i.id = ${itemNum}`);
      if (candidates.length) extraConds.push(buildLikeOrClause(candidates, ['i.itemid', 'i.displayname', 't.tranid', 't.memo']));
      const extraSql = extraConds.length ? ` AND ${extraConds.join(' AND ')}` : '';
      const sql1 = `SELECT t.id, t.tranid, t.type, BUILTIN.DF(t.entity) AS vendor, t.trandate, BUILTIN.DF(t.status) AS status, i.id AS item_id, i.itemid, i.displayname AS itemname, ABS(tl.quantity) AS quantity, tl.rate, ABS(tl.foreignamount) AS amount FROM transactionline tl INNER JOIN transaction t ON t.id = tl.transaction INNER JOIN item i ON i.id = tl.item WHERE t.type IN ('PurchOrd', 'VendBill') AND tl.mainline = 'F' AND tl.item IS NOT NULL${extraSql} ORDER BY t.trandate DESC, t.id DESC FETCH FIRST ${limit} ROWS ONLY`;
      const sql2 = `SELECT t.id, t.tranid, t.type, BUILTIN.DF(t.entity) AS vendor, t.trandate, BUILTIN.DF(t.status) AS status, i.id AS item_id, i.itemid, i.displayname AS itemname, ABS(tl.quantity) AS quantity, tl.rate, ABS(tl.netamount) AS amount FROM transactionline tl INNER JOIN transaction t ON t.id = tl.transaction INNER JOIN item i ON i.id = tl.item WHERE t.type IN ('PurchOrd', 'VendBill') AND tl.mainline = 'F' AND tl.item IS NOT NULL${extraSql} ORDER BY t.trandate DESC, t.id DESC FETCH FIRST ${limit} ROWS ONLY`;
      try {
        usedSql = sql1;
        rows = trySuiteQl(sql1);
      } catch (e1) {
        errors.push(`tier1_sql: ${e1.message}`);
        try {
          usedSql = sql2;
          rows = trySuiteQl(sql2);
        } catch (e2) {
          errors.push(`tier2_sql: ${e2.message}`);
          try {
            usedSql = 'N/search(purchaseorder)';
            rows = runSearchFallback('purchaseorder', [['mainline', 'is', 'T']], ['tranid', 'entity', 'trandate', 'status', 'total', 'memo'], limit)
              .map((r) => ({
                id: String(r.id || ''),
                tranid: r.tranid || '',
                type: 'PurchOrd',
                vendor: r.entity || '',
                trandate: r.trandate || '',
                status: r.status || '',
                item_id: '',
                itemid: '',
                itemname: r.memo || '',
                quantity: 0,
                rate: 0,
                amount: Math.abs(Number(r.total || 0) || 0)
              }));
          } catch (e3) {
            errors.push(`tier3_search: ${e3.message}`);
            return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
          }
        }
      }
      rows = rows.map((r) => Object.assign({}, r, {
        quantity: Math.abs(Number(r.quantity || 0) || 0),
        rate: Number(r.rate || 0) || 0,
        amount: Math.abs(Number(r.amount || 0) || 0)
      }));
    }

    const byVendor = new Map();
    let poCount = 0;
    let billCount = 0;
    let openPoCount = 0;
    const positiveRates = [];
    for (const r of rows) {
      if (r.type === 'PurchOrd') {
        poCount++;
        if (!/closed|fully\s*billed|cancelled|已关闭|已全额开票|完全开票|已开票|已取消|已拒绝/i.test(String(r.status || ''))) openPoCount++;
      } else if (r.type === 'VendBill') {
        billCount++;
      }
      if (r.rate > 0) positiveRates.push(r.rate);
      const vKey = r.vendor || '未指定供应商';
      if (!byVendor.has(vKey)) {
        byVendor.set(vKey, {
          vendor: vKey,
          lineCount: 0,
          latestDate: '',
          latestRate: 0,
          minRate: null,
          maxRate: null,
          totalQty: 0,
          totalAmount: 0
        });
      }
      const v = byVendor.get(vKey);
      v.lineCount++;
      v.totalQty += r.quantity;
      v.totalAmount = round2(v.totalAmount + r.amount);
      if (r.trandate && r.trandate >= v.latestDate) {
        v.latestDate = r.trandate;
        if (r.rate > 0) v.latestRate = r.rate;
      }
      if (r.rate > 0) {
        v.minRate = v.minRate === null ? r.rate : Math.min(v.minRate, r.rate);
        v.maxRate = v.maxRate === null ? r.rate : Math.max(v.maxRate, r.rate);
      }
    }

    const vendors = Array.from(byVendor.values()).sort((a, b) => String(b.latestDate).localeCompare(String(a.latestDate)));
    const latestRate = rows.find((r) => r.rate > 0)?.rate ?? null;
    const minRate = positiveRates.length ? Math.min(...positiveRates) : null;
    const maxRate = positiveRates.length ? Math.max(...positiveRates) : null;

    return {
      ok: true,
      matched: rows.length > 0,
      title: '商品采购历史与供应商比价',
      purpose: '采购订单与供应商账单历史单价及供应商对比 (RB-OPS-016 / RB-OPS-012)',
      summary: {
        recordCount: rows.length,
        poCount,
        billCount,
        openPoCount,
        vendorCount: vendors.length,
        latestRate,
        minRate,
        maxRate,
        vendors,
        note: '注：供应商账单（VendBill）单价仅反映开票价格，不等同于已付款确认（per Oracle RB-OPS-016）。'
      },
      rows,
      rowCount: rows.length,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function getPendingOrders({ orderType, stage, customerKeyword, maxRows } = {}) {
    const isSim = configService.isLocalSimulator();
    const isPo = String(orderType || '').toLowerCase() === 'purchaseorder';
    const sqlType = isPo ? 'PurchOrd' : 'SalesOrd';
    const searchType = isPo ? 'purchaseorder' : 'salesorder';
    const st = String(stage || (isPo ? 'pending_receipt' : 'pending_fulfillment')).toLowerCase().trim();
    const limit = Math.min(100, Math.max(1, Number(maxRows || 30)));
    const candidates = extractSearchCandidates(customerKeyword);

    const statusCodesMap = {
      pending_approval: ['A'],
      pending_fulfillment: ['B', 'D', 'E'],
      pending_receipt: ['B', 'D', 'E'],
      pending_billing: ['E', 'F'],
      all: []
    };
    const simStatusMap = {
      pending_approval: ['Pending Approval'],
      pending_fulfillment: ['Pending Fulfillment', 'Partially Fulfilled'],
      pending_receipt: ['Pending Receipt', 'Partially Received'],
      pending_billing: isPo ? ['Pending Bill', 'Pending Billing'] : ['Pending Billing'],
      all: []
    };
    const realCodes = statusCodesMap[st] || (isPo ? ['B', 'D', 'E'] : ['B', 'D', 'E']);
    const simNames = simStatusMap[st] || (isPo ? ['Pending Receipt'] : ['Pending Fulfillment']);
    const errors = [];
    let rows = [];
    let usedSql = '';

    if (isSim) {
      const conds = [`type = '${sqlType}'`];
      if (simNames.length) conds.push(`status IN (${simNames.map((n) => `'${n}'`).join(', ')})`);
      if (candidates.length) conds.push(buildLikeOrClause(candidates, ['tranid', 'entityname', 'memo']));
      usedSql = `SELECT id, tranid, type, entityname, trandate, status, total, memo FROM transaction WHERE ${conds.join(' AND ')} ORDER BY trandate DESC, id DESC FETCH FIRST ${limit} ROWS ONLY`;
      try {
        rows = trySuiteQl(usedSql);
      } catch (e) {
        errors.push(`sim_sql: ${e.message}`);
        return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
      }
    } else {
      const condsJoin = [`t.type = '${sqlType}'`];
      const condsPlain = [`type = '${sqlType}'`];
      const searchFilters = [['mainline', 'is', 'T'], 'AND', ['type', 'anyof', sqlType]];
      const compositeCodes = realCodes.map((c) => `${sqlType}:${c}`);
      if (compositeCodes.length) {
        const inList = compositeCodes.map((c) => `'${c}'`).join(', ');
        condsJoin.push(`BUILTIN.CF(t.status) IN (${inList})`);
        condsPlain.push(`BUILTIN.CF(status) IN (${inList})`);
        searchFilters.push('AND', ['status', 'anyof', ...compositeCodes]);
      }
      if (candidates.length) {
        condsJoin.push(buildLikeOrClause(candidates, ['t.tranid', 't.memo', 'e.altname', 'e.entityid']));
        condsPlain.push(buildLikeOrClause(candidates, ['tranid', 'memo']));
      }
      const sql1 = `SELECT t.id, t.tranid, t.type, BUILTIN.DF(t.entity) AS entityname, t.trandate, BUILTIN.DF(t.status) AS status, t.foreigntotal AS total, t.memo FROM transaction t LEFT JOIN entity e ON e.id = t.entity WHERE ${condsJoin.join(' AND ')} ORDER BY t.trandate DESC, t.id DESC FETCH FIRST ${limit} ROWS ONLY`;
      const sql2 = `SELECT id, tranid, type, BUILTIN.DF(entity) AS entityname, trandate, BUILTIN.DF(status) AS status, foreigntotal AS total, memo FROM transaction WHERE ${condsPlain.join(' AND ')} ORDER BY trandate DESC, id DESC FETCH FIRST ${limit} ROWS ONLY`;
      const fetchViaSearch = () => {
        let sRows = runSearchFallback(searchType, searchFilters, ['tranid', 'entity', 'trandate', 'status', 'total', 'memo'], limit)
          .map((r) => ({ id: r.id, tranid: r.tranid, type: sqlType, entityname: r.entity || '', trandate: r.trandate, status: r.status || '', total: Number(r.total || 0), memo: r.memo || '' }));
        if (candidates.length) {
          sRows = sRows.filter((r) => candidates.some((c) => `${r.tranid} ${r.entityname} ${r.memo}`.toLowerCase().includes(c.toLowerCase())));
        }
        return sRows;
      };
      try {
        usedSql = sql1;
        rows = trySuiteQl(sql1);
      } catch (e1) {
        errors.push(`tier1_sql: ${e1.message}`);
        try {
          usedSql = sql2;
          rows = trySuiteQl(sql2);
        } catch (e2) {
          errors.push(`tier2_sql: ${e2.message}`);
          try {
            usedSql = `N/search(${searchType})`;
            rows = fetchViaSearch();
          } catch (e3) {
            errors.push(`tier3_search: ${e3.message}`);
            return { ok: false, error: errors.join(' | '), sql: usedSql, rowCount: 0, rows: [] };
          }
        }
      }
      if (!rows.length && compositeCodes.length > 0 && !usedSql.includes('N/search(')) {
        try {
          const searchRows = fetchViaSearch();
          if (searchRows.length) {
            rows = searchRows;
            usedSql = `${usedSql} -> N/search(${searchType})`;
          }
        } catch (es) {
          errors.push(`zero_row_search: ${es.message}`);
        }
      }
    }

    const totalAmount = rows.reduce((s, r) => s + (Number(r.total || 0) || 0), 0);
    return {
      ok: true,
      matched: rows.length > 0,
      title: isPo ? `待处理采购订单 (${st})` : `待处理销售订单 (${st})`,
      purpose: `${searchType} 订单追踪 (${st})`,
      summary: {
        orderType: searchType,
        stage: st,
        orderCount: rows.length,
        totalAmount: Number(totalAmount.toFixed(2))
      },
      rows,
      rowCount: rows.length,
      sql: usedSql,
      lookupErrors: errors.length ? errors : undefined
    };
  }

  function listSavedSearches({ keyword, type } = {}) {
    const isSim = configService.isLocalSimulator();
    const out = [];
    const fetchViaSearch = () => {
      const colNames = ['id', 'title', 'recordtype'];
      const searchCols = colNames.map((n) => (search.createColumn ? search.createColumn({ name: n }) : n));
      const s = search.create({
        type: (search.Type && search.Type.SAVED_SEARCH) || 'savedsearch',
        filters: [],
        columns: searchCols
      });
      const range = s.run().getRange({ start: 0, end: 100 });
      for (const r of range) {
        const getCol = (idx) => {
          try { return r.getValue(searchCols[idx]); } catch (_) {
            try { return r.getValue(colNames[idx]); } catch (__) { return null; }
          }
        };
        out.push({
          id: getCol(0) || String(r.id),
          internalid: String(r.id),
          title: getCol(1) || '',
          type: getCol(2) || ''
        });
      }
    };

    if (!isSim) {
      try { fetchViaSearch(); } catch (_) { /* fallback below */ }
    }
    if (!out.length) {
      try {
        const results = trySuiteQl('SELECT id, title, type FROM savedsearch FETCH FIRST 50 ROWS ONLY');
        for (const r of results) out.push(r);
      } catch (_) {
        if (isSim) {
          try { fetchViaSearch(); } catch (__) { /* ignore */ }
        }
      }
    }
    const kw = String(keyword || '').toLowerCase();
    const tp = String(type || '').toLowerCase();
    return out.filter((s) => (!kw || String(s.title || '').toLowerCase().includes(kw) || String(s.id || '').toLowerCase().includes(kw)) && (!tp || String(s.type || '').toLowerCase() === tp));
  }

  function runSavedSearch({ searchId, maxRows = 100 }) {
    try {
      const s = search.load({ id: String(searchId) });
      const limit = Math.min(200, Math.max(1, Number(maxRows || 100)));
      const rows = [];
      let colRefs = [];
      let colNames = [];
      const range = s.run().getRange({ start: 0, end: limit });
      for (const r of range) {
        if (!colRefs.length) {
          colRefs = (r.columns || s.columns || []).slice();
          colNames = colRefs.map((c) => (typeof c === 'string' ? c : (c.label || c.name)));
        }
        const obj = { id: r.id };
        for (let i = 0; i < colRefs.length; i++) {
          const ref = colRefs[i];
          const key = colNames[i] || `col_${i}`;
          let val = null;
          try { val = r.getValue(ref); } catch (_) {
            try { val = r.getValue(typeof ref === 'string' ? ref : ref.name); } catch (__) { val = null; }
          }
          obj[key] = val;
        }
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
    } catch (e) {
      return { ok: false, searchId: String(searchId || ''), error: e.message || String(e), rows: [], rowCount: 0 };
    }
  }

  return {
    getFeatureFlags,
    discoverSchema,
    runSuiteQl,
    getCustomer360,
    getInventoryExceptions,
    getArAging,
    getApAging,
    getPeriodCloseStatus,
    runFinancialReport,
    getFinancialVariance,
    getCreditExposure,
    getItemAvailability,
    getItemPurchasingHistory,
    getPendingOrders,
    getOrderFulfillmentStatus,
    searchRecords,
    listSavedSearches,
    runSavedSearch
  };
});
