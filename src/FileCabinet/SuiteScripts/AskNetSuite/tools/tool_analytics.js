/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/query', 'N/search', 'N/runtime', '../core/sql_guard', '../core/canvas_builder'], (query, search, runtime, sqlGuard, canvasBuilder) => {
  function getFeatureFlags() {
    return {
      oneWorld: runtime.isFeatureInEffect({ feature: 'SUBSIDIARIES' }),
      inventory: runtime.isFeatureInEffect({ feature: 'INVENTORY' }),
      purchaseOrders: runtime.isFeatureInEffect({ feature: 'PURCHASEORDERS' }),
      support: runtime.isFeatureInEffect({ feature: 'SUPPORT' })
    };
  }

  function discoverSchema({ topic } = {}) {
    const flags = getFeatureFlags();
    const tables = {
      transaction: ['id', 'tranid', 'type', 'recordtype', 'entity', 'entityname', 'trandate', 'duedate', 'postingperiod', ...(flags.oneWorld ? ['subsidiary'] : []), 'currency', 'total', 'amountremaining', 'status', 'days_overdue', 'memo'],
      customer: ['id', 'entityid', 'companyname', 'email', 'phone', ...(flags.oneWorld ? ['subsidiary'] : []), 'terms', 'creditlimit', 'balance', 'overduebalance', 'category', 'status'],
      vendor: ['id', 'entityid', 'companyname', 'email', ...(flags.oneWorld ? ['subsidiary'] : []), 'terms', 'balance', 'category'],
      item: ['id', 'itemid', 'displayname', 'itemtype', 'baseprice', 'averagecost', 'reorderpoint', 'quantityonhand', 'quantityavailable'],
      accountingperiod: ['id', 'periodname', 'startdate', 'enddate', 'closed'],
      customfield: ['scriptid', 'label', 'fieldtype', 'appliestype'],
      scriptnote: ['id', 'scriptid', 'type', 'date', 'title', 'detail']
    };
    if (flags.oneWorld) tables.subsidiary = ['id', 'name', 'currency', 'country'];
    if (flags.inventory) tables.inventorybalance = ['id', 'item', 'itemid', 'itemname', 'location', 'locationname', 'quantityonhand', 'quantityavailable', 'quantitycommitted', 'status'];

    let customFields = [];
    try {
      customFields = query.runSuiteQL({ query: 'SELECT scriptid, label, fieldtype, appliestype FROM customfield FETCH FIRST 50 ROWS ONLY' }).asMappedResults();
    } catch (_) {
      customFields = [];
    }
    return { features: flags, topic: topic || 'all', tables, customFields };
  }

  function runSuiteQl({ sql, maxRows, purpose }) {
    const check = sqlGuard.validateAndNormalizeSql(sql, { maxRows: maxRows || 200 });
    if (!check.ok) {
      return { ok: false, error: check.error, code: check.code };
    }
    const results = query.runSuiteQL({ query: check.sql }).asMappedResults();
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
  }

  function listSavedSearches({ keyword, type } = {}) {
    // Fallback list via N/search if savedsearch table is unavailable in account
    const out = [];
    try {
      const s = query.runSuiteQL({ query: "SELECT id, title, type FROM savedsearch FETCH FIRST 50 ROWS ONLY" });
      if (s && s.asMappedResults) {
        for (const r of s.asMappedResults()) out.push(r);
      }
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

  return { getFeatureFlags, discoverSchema, runSuiteQl, listSavedSearches, runSavedSearch };
});
