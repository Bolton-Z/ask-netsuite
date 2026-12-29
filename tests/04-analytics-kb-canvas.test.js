'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAmdLoader } = require('../simulator/amd-loader');
const { createMockNsEnv } = require('../simulator/mock-ns-modules');

const baseDir = path.resolve(__dirname, '../src/FileCabinet/SuiteScripts/AskNetSuite');

function setup() {
  const env = createMockNsEnv();
  const loader = createAmdLoader({ baseDir, mocks: env.modules });
  return {
    env,
    sqlGuard: loader.load('core/sql_guard'),
    kb: loader.load('core/kb_service'),
    canvas: loader.load('core/canvas_builder'),
    analytics: loader.load('tools/tool_analytics'),
    nav: loader.load('tools/tool_navigation')
  };
}

test('sql_guard rejects multi-statement, comment-hidden DML, and non-SELECT queries', () => {
  const { sqlGuard } = setup();
  assert.equal(sqlGuard.validateAndNormalizeSql('DELETE FROM transaction WHERE id = 1').ok, false);
  assert.equal(sqlGuard.validateAndNormalizeSql('/* hello */ UPDATE customer SET balance = 0').ok, false);
  assert.equal(sqlGuard.validateAndNormalizeSql('SELECT id FROM customer; DROP TABLE customer').ok, false);
  assert.equal(sqlGuard.validateAndNormalizeSql("SELECT id FROM customer WHERE note = 'delete me'").ok, true);
  const ok = sqlGuard.validateAndNormalizeSql('SELECT id, companyname FROM customer');
  assert.equal(ok.ok, true);
  assert.ok(ok.sql.includes('FETCH FIRST 200 ROWS ONLY'));
});

test('kb_service enforces role-based visibility scoping', () => {
  const { kb } = setup();
  kb.seedDefaultKbDocs();
  const financeUser = { id: 101, role: 1001, roleId: 'customrole_finance_mgr', isAdmin: false };
  const whUser = { id: 103, role: 1003, roleId: 'customrole_wh_sup', isAdmin: false };
  const finDocs = kb.retrieveRelevantDocs('应收 逾期 催收', financeUser);
  assert.ok(finDocs.some((d) => d.title.includes('应收账款')));
  const whDocs = kb.retrieveRelevantDocs('应收 逾期 催收', whUser);
  assert.equal(whDocs.some((d) => d.title.includes('应收账款')), false);
  const whOwn = kb.retrieveRelevantDocs('负库存 发货 SOP', whUser);
  assert.ok(whOwn.some((d) => d.title.includes('负库存')));
});

test('canvas_builder outputs UTF-8 BOM CSV and increments snapshot versions', () => {
  const { canvas } = setup();
  const csv = canvas.rowsToCsv([{ key: 'name', label: '客户' }, { key: 'amt', label: '金额' }], [{ name: '星辰,科技', amt: 520000 }]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"星辰,科技"'));
  const c = canvas.buildAutoCanvasFromQuery({
    title: '逾期分析',
    rows: [{ entityname: '星辰', amountremaining: 520000 }, { entityname: '远航', amountremaining: 348000 }],
    previousVersion: 1
  });
  assert.equal(c.version, 2);
  assert.ok(c.kpis.length >= 2);
  assert.equal(c.charts[0].type, 'bar');
});

test('tool_analytics discoverSchema adapts dynamically when OneWorld SUBSIDIARIES is disabled', () => {
  const { env, analytics } = setup();
  env.setFeature('SUBSIDIARIES', false);
  const schema = analytics.discoverSchema({ topic: 'finance' });
  assert.equal(schema.tables.subsidiary, undefined);
  assert.equal(schema.tables.transaction.includes('subsidiary'), false);
});

test('getCustomer360 handles bilingual keywords, no-match sample fallback, searchRecords, and runSuiteQl errors', () => {
  const { env, analytics } = setup();
  // Bilingual keyword matching seeded customer 星辰科技有限公司
  const hit = analytics.getCustomer360({ keyword: '星辰科技 (Xingchen Tech)' });
  assert.equal(hit.ok, true);
  assert.equal(hit.matched, true);
  assert.ok(hit.summary.displayName.includes('星辰科技'));
  assert.ok(hit.rows.length >= 1);

  // Unknown customer returns sample customers gracefully
  const miss = analytics.getCustomer360({ keyword: '不存在的测试客户XYZ' });
  assert.equal(miss.ok, true);
  assert.equal(miss.matched, false);
  assert.ok(miss.rows.length >= 1);

  // searchRecords works for customers and sales orders
  const sr = analytics.searchRecords({ recordType: 'customer', keyword: '星辰', limit: 5 });
  assert.equal(sr.ok, true);
  assert.ok(sr.rowCount >= 1);

  // runSuiteQl catches query errors cleanly with real NetSuite hint
  const origRun = env.modules['N/query'].runSuiteQL;
  env.modules['N/query'].runSuiteQL = () => {
    const err = new Error('Unknown identifier: entityname');
    err.name = 'SSS_SEARCH_ERROR_OCCURRED';
    throw err;
  };
  const bad = analytics.runSuiteQl({ sql: 'SELECT entityname FROM transaction' });
  env.modules['N/query'].runSuiteQL = origRun;
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'SSS_SEARCH_ERROR_OCCURRED');
  assert.ok(bad.hint && bad.hint.includes('get_customer_360'));
});

test('getCustomer360 accepts numeric internal ID keyword (501 and #501)', () => {
  const { analytics } = setup();
  const byPlain = analytics.getCustomer360({ keyword: '501' });
  assert.equal(byPlain.ok, true);
  assert.equal(byPlain.matched, true);
  assert.ok(byPlain.summary.displayName.includes('星辰科技'));

  const byHash = analytics.getCustomer360({ keyword: '#501' });
  assert.equal(byHash.ok, true);
  assert.equal(byHash.matched, true);
  assert.equal(byHash.summary.displayName, byPlain.summary.displayName);
});

test('getOrderFulfillmentStatus resolves by tranId and customerKeyword', () => {
  const { analytics } = setup();
  const byTran = analytics.getOrderFulfillmentStatus({ tranId: 'SO-2026-1001' });
  assert.equal(byTran.ok, true);
  assert.equal(byTran.matched, true);
  assert.equal(byTran.summary.matchedOrder, 'SO-2026-1001');
  assert.ok(byTran.rows.length >= 1);

  const byCust = analytics.getOrderFulfillmentStatus({ customerKeyword: '星辰科技' });
  assert.equal(byCust.ok, true);
  assert.equal(byCust.matched, true);
  assert.ok(byCust.summary.orderCount >= 1);
});

test('runSearchFallback preserves real column keys when search.create mutates string columns to search.Column objects', () => {
  const { env, analytics } = setup();
  const origQuery = env.modules['N/query'].runSuiteQL;
  const origCreate = env.modules['N/search'].create;

  // Force SuiteQL failure so getCustomer360 falls through to N/search fallback
  env.modules['N/query'].runSuiteQL = () => {
    const err = new Error('Simulated SuiteQL error');
    err.name = 'SSS_SEARCH_ERROR_OCCURRED';
    throw err;
  };
  env.modules['N/search'].create = (opts) => {
    // Mimic real NetSuite mutating string array entries in-place into search.Column objects
    const mutatedCols = (opts.columns || []).map((c) => {
      const name = typeof c === 'string' ? c : c.name;
      return { name, toString: () => 'search.Column' };
    });
    if (Array.isArray(opts.columns)) {
      for (let i = 0; i < opts.columns.length; i++) opts.columns[i] = mutatedCols[i];
    }
    const hasFilters = Array.isArray(opts.filters) && opts.filters.length > 0;
    return {
      run: () => ({
        getRange: () => (hasFilters ? [] : [{
          id: '501',
          getValue: (col) => {
            const key = typeof col === 'string' ? col : col.name;
            const fakeRow = { entityid: 'CUST501', companyname: '星辰科技有限公司', balance: 520000, overduebalance: 120000, creditlimit: 1000000 };
            return fakeRow[key] !== undefined ? fakeRow[key] : null;
          },
          getText: () => ''
        }])
      })
    };
  };

  try {
    const res = analytics.getCustomer360({ keyword: '不存在客户XYZ' });
    assert.equal(res.ok, true);
    assert.equal(res.matched, false);
    assert.ok(res.rows.length === 1);
    assert.equal(res.rows[0].companyname, '星辰科技有限公司');
    assert.equal(res.rows[0]['search.Column'], undefined);
  } finally {
    env.modules['N/query'].runSuiteQL = origQuery;
    env.modules['N/search'].create = origCreate;
  }
});

test('buildAutoCanvasFromQuery prefers tranid over id and formats readable KPI/chart labels', () => {
  const { canvas } = setup();
  const c = canvas.buildAutoCanvasFromQuery({
    title: '客户 360',
    rows: [
      { id: '27442', tranid: 'PY0000717', total: 357000 },
      { id: '27352', tranid: 'PY0000687', total: 459100 }
    ]
  });
  assert.equal(c.charts[0].title, '金额 按 单号 分布');
  assert.deepEqual(c.charts[0].labels, ['PY0000717', 'PY0000687']);
  assert.equal(c.kpis[1].label, '金额 合计');
  assert.equal(c.kpis[1].sub, 'Total (total)');
  assert.equal(c.kpis[2].label, '金额 峰值');
  assert.equal(c.kpis[2].sub, 'Max (total)');
});

test('sql_guard rewrites FALSE/TRUE to F/T and trailing LIMIT to FETCH FIRST outside string literals', () => {
  const { sqlGuard } = setup();
  const rw = sqlGuard.validateAndNormalizeSql('SELECT id, name FROM location WHERE isinactive = FALSE LIMIT 10');
  assert.equal(rw.ok, true);
  assert.equal(rw.sql, "SELECT id, name FROM location WHERE isinactive = 'F' FETCH FIRST 10 ROWS ONLY");

  const isBool = sqlGuard.validateAndNormalizeSql('SELECT id FROM location WHERE isinactive IS NOT TRUE AND active IS TRUE');
  assert.equal(isBool.ok, true);
  assert.ok(isBool.sql.includes("isinactive != 'T'"));
  assert.ok(isBool.sql.includes("active = 'T'"));

  const keepLit = sqlGuard.validateAndNormalizeSql("SELECT id FROM transaction WHERE memo = 'status = FALSE LIMIT 5'");
  assert.equal(keepLit.ok, true);
  assert.ok(keepLit.sql.includes("'status = FALSE LIMIT 5'"));
  assert.ok(keepLit.sql.endsWith('FETCH FIRST 200 ROWS ONLY'));
});

test('runSuiteQl retries once without FETCH FIRST on near: FETCH syntax error', () => {
  const { env, analytics } = setup();
  const origRun = env.modules['N/query'].runSuiteQL;
  const seen = [];
  env.modules['N/query'].runSuiteQL = ({ query }) => {
    seen.push(query);
    if (seen.length === 1) {
      const err = new Error(`Failed to parse SQL [${query}]: syntax error, state:0(10102) near: FETCH(1,56, token code:0)`);
      err.name = 'SSS_SEARCH_ERROR_OCCURRED';
      throw err;
    }
    return { asMappedResults: () => [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }] };
  };
  try {
    const res = analytics.runSuiteQl({ sql: 'SELECT id, name FROM location', maxRows: 2 });
    assert.equal(res.ok, true);
    assert.equal(seen.length, 2);
    assert.ok(seen[0].includes('FETCH FIRST 2 ROWS ONLY'));
    assert.equal(seen[1].includes('FETCH FIRST'), false);
    assert.equal(res.rowCount, 2);
    assert.equal(res.rows.length, 2);
  } finally {
    env.modules['N/query'].runSuiteQL = origRun;
  }
});

test('searchRecords supports location and subsidiary instead of falling back to transaction', () => {
  const { analytics } = setup();
  const allLocs = analytics.searchRecords({ recordType: 'location' });
  assert.equal(allLocs.ok, true);
  assert.ok(allLocs.sql.includes('FROM location'));
  assert.equal(allLocs.sql.includes('FROM transaction'), false);
  assert.ok(allLocs.rowCount >= 3);

  const shLoc = analytics.searchRecords({ recordType: 'location', keyword: '上海' });
  assert.equal(shLoc.ok, true);
  assert.equal(shLoc.rowCount, 1);
  assert.equal(shLoc.rows[0].name, '上海主仓');

  const subs = analytics.searchRecords({ recordType: 'subsidiary' });
  assert.equal(subs.ok, true);
  assert.ok(subs.sql.includes('FROM subsidiary'));
  assert.ok(subs.rowCount >= 3);
});

test('sql_guard rewrites NOW/CURRENT_DATE/IFNULL/ILIKE/NULL comparisons outside strings', () => {
  const { sqlGuard } = setup();
  const rw = sqlGuard.validateAndNormalizeSql("SELECT IFNULL(total, 0) FROM transaction WHERE duedate < NOW() AND trandate < CURRENT_DATE AND memo ILIKE '%test%' AND memo != NULL AND other = NULL");
  assert.equal(rw.ok, true);
  assert.ok(rw.sql.includes('NVL(total, 0)'));
  assert.ok(rw.sql.includes('duedate < SYSDATE'));
  assert.ok(rw.sql.includes('trandate < SYSDATE'));
  assert.ok(rw.sql.includes('memo LIKE'));
  assert.ok(rw.sql.includes('memo IS NOT NULL'));
  assert.ok(rw.sql.includes('other IS NULL'));

  const keepLit = sqlGuard.validateAndNormalizeSql("SELECT id FROM transaction WHERE memo = 'NOW() IFNULL(a,0) ILIKE = NULL'");
  assert.equal(keepLit.ok, true);
  assert.ok(keepLit.sql.includes("'NOW() IFNULL(a,0) ILIKE = NULL'"));
});

test('runSuiteQl returns targeted remediation hint for inventorybalance status error', () => {
  const { env, analytics } = setup();
  const origRun = env.modules['N/query'].runSuiteQL;
  env.modules['N/query'].runSuiteQL = () => {
    const err = new Error("Unknown identifier 'status'");
    err.name = 'SSS_SEARCH_ERROR_OCCURRED';
    throw err;
  };
  try {
    const res = analytics.runSuiteQl({ sql: "SELECT * FROM inventorybalance WHERE status = 'LOW'" });
    assert.equal(res.ok, false);
    assert.ok(res.hint.includes('get_inventory_exceptions'));
    assert.ok(res.hint.includes('AggregateItemLocation'));
  } finally {
    env.modules['N/query'].runSuiteQL = origRun;
  }
});

test('getInventoryExceptions handles simulator, real-NetSuite AggregateItemLocation, overview fallback, and N/search fallback', () => {
  const { env, analytics } = setup();
  // Simulator path
  const simRes = analytics.getInventoryExceptions({});
  assert.equal(simRes.ok, true);
  assert.equal(simRes.hasExceptions, true);
  assert.ok(simRes.summary.negativeCount >= 1);
  assert.ok(simRes.rows.some((r) => r.status === 'NEGATIVE'));

  // Real-NetSuite AggregateItemLocation path
  const origAcct = env.modules['N/runtime'].accountId;
  const origRun = env.modules['N/query'].runSuiteQL;
  env.modules['N/runtime'].accountId = 'TD3134567';
  const queries = [];
  env.modules['N/query'].runSuiteQL = ({ query }) => {
    queries.push(query);
    if (queries.length === 1) {
      return { asMappedResults: () => [{ id: 10, itemid: 'SKU-1', itemname: 'Widget A', location: 1, locationname: '上海主仓', quantityonhand: -3, quantityavailable: -3, quantitycommitted: 0, reorderpoint: 10 }] };
    }
    return { asMappedResults: () => [] };
  };
  try {
    const realRes = analytics.getInventoryExceptions({});
    assert.equal(realRes.ok, true);
    assert.ok(queries[0].includes('AggregateItemLocation'));
    assert.equal(realRes.rows[0].status, 'NEGATIVE');
    assert.equal(realRes.summary.negativeCount, 1);

    // Overview fallback when exception query returns 0 rows
    let callIdx = 0;
    env.modules['N/query'].runSuiteQL = () => {
      callIdx++;
      if (callIdx === 1) return { asMappedResults: () => [] };
      return { asMappedResults: () => [{ id: 11, itemid: 'SKU-2', itemname: 'Widget B', location: 1, locationname: '上海主仓', quantityonhand: 50, quantityavailable: 40, quantitycommitted: 10, reorderpoint: 10 }] };
    };
    const overview = analytics.getInventoryExceptions({});
    assert.equal(overview.ok, true);
    assert.equal(overview.hasExceptions, false);
    assert.equal(overview.rowCount, 1);
    assert.equal(overview.rows[0].status, 'NORMAL');

    // N/search fallback when both AggregateItemLocation and inventorybalance fail
    env.modules['N/query'].runSuiteQL = () => { throw new Error('Table unavailable'); };
    const srFallback = analytics.getInventoryExceptions({});
    assert.equal(srFallback.ok, true);
    assert.equal(srFallback.sql, 'N/search(item)');
    assert.ok(srFallback.rowCount >= 1);
  } finally {
    env.modules['N/runtime'].accountId = origAcct;
    env.modules['N/query'].runSuiteQL = origRun;
  }
});

test('getArAging, getApAging, getPeriodCloseStatus, getPendingOrders, and listSavedSearches work reliably', () => {
  const { env, analytics } = setup();
  const ar = analytics.getArAging({ minDaysOverdue: 30 });
  assert.equal(ar.ok, true);
  assert.equal(ar.rowCount, 7);
  assert.ok(ar.summary.maxDaysOverdue >= 90);
  assert.ok(ar.summary.topCustomers.length >= 1);

  // Real-NetSuite AR aging computes days_overdue from duedate
  const origAcct = env.modules['N/runtime'].accountId;
  const origRun = env.modules['N/query'].runSuiteQL;
  env.modules['N/runtime'].accountId = 'TD3134567';
  const oldDue = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  env.modules['N/query'].runSuiteQL = () => ({
    asMappedResults: () => [{ id: 1, tranid: 'INV-900', customer: 'Test Cust', trandate: oldDue, duedate: oldDue, total: 1000, amount_unpaid: 1000, status: 'Open' }]
  });
  try {
    const arReal = analytics.getArAging({});
    assert.equal(arReal.ok, true);
    assert.ok(arReal.rows[0].days_overdue >= 44 && arReal.rows[0].days_overdue <= 46);
    assert.equal(arReal.rows[0].aging_bucket, '31-60天');
  } finally {
    env.modules['N/runtime'].accountId = origAcct;
    env.modules['N/query'].runSuiteQL = origRun;
  }

  const ap = analytics.getApAging({});
  assert.equal(ap.ok, true);
  assert.ok(ap.rowCount >= 2);
  assert.ok(ap.summary.openBillCount >= 2);

  const pc = analytics.getPeriodCloseStatus({});
  assert.equal(pc.ok, true);
  assert.ok(pc.summary.openPeriodCount >= 1);
  assert.ok(pc.summary.pendingJournalCount >= 1);
  assert.ok(pc.summary.pendingBillingOrderCount >= 1);

  const po = analytics.getPendingOrders({ orderType: 'salesorder', stage: 'pending_fulfillment' });
  assert.equal(po.ok, true);
  assert.ok(po.rowCount >= 1);

  // listSavedSearches works via N/search on real NetSuite
  env.modules['N/runtime'].accountId = 'TD3134567';
  try {
    const searches = analytics.listSavedSearches({});
    assert.ok(Array.isArray(searches) && searches.length >= 1);
  } finally {
    env.modules['N/runtime'].accountId = origAcct;
  }
});

