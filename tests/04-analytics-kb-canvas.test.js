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

test('getFinancialVariance supports simulator mode, real NetSuite budget mode, and fallback to prior period with caveats', () => {
  const { env, analytics } = setup();

  // Simulator mode (latest months auto-detection when current calendar misses seeded 2026 rows)
  const simVar = analytics.getFinancialVariance({ mode: 'prior_period' });
  assert.equal(simVar.ok, true);
  assert.ok(simVar.rowCount >= 1);
  assert.ok(simVar.summary.caveats.some((c) => c.includes('未抵消汇总')));
  assert.ok(simVar.summary.caveats.some((c) => c.includes('未关账')));

  // Real NetSuite budget query returning empty falls back to prior period automatically
  const origAcct = env.modules['N/runtime'].accountId;
  const origRun = env.modules['N/query'].runSuiteQL;
  env.modules['N/runtime'].accountId = 'TD3134567';
  const queries = [];
  env.modules['N/query'].runSuiteQL = ({ query }) => {
    queries.push(query);
    if (query.includes('FROM budget')) return { asMappedResults: () => [] };
    if (query.includes('FROM accountingperiod')) return { asMappedResults: () => [{ periodname: 'Dec 2026' }] };
    if (query.includes("2026-12-01")) {
      return { asMappedResults: () => [{ account_id: 1, acctnumber: '4000', acctname: 'Product Revenue', accttype: 'Income', raw_amount: -120000 }] };
    }
    return { asMappedResults: () => [{ account_id: 1, acctnumber: '4000', acctname: 'Product Revenue', accttype: 'Income', raw_amount: -100000 }] };
  };
  try {
    const fbVar = analytics.getFinancialVariance({ mode: 'budget', startDate: '2026-12-01', endDate: '2026-12-31' });
    assert.equal(fbVar.ok, true);
    assert.equal(fbVar.summary.mode, 'prior_period');
    assert.equal(fbVar.summary.totalRevenueActual, 120000);
    assert.equal(fbVar.summary.totalRevenueCompare, 100000);
    assert.equal(fbVar.rows[0].direction, '有利');
    assert.ok(fbVar.summary.caveats.some((c) => c.includes('预算表')));
    assert.ok(queries.some((q) => q.includes('FROM budget')));
    assert.ok(queries.some((q) => q.includes('transactionaccountingline') && q.includes("t.voided = 'F'")), 'getFinancialVariance must use transactionaccountingline and t.voided = F');
    assert.equal(queries.some((q) => /t\.void\s*=/i.test(q)), false, 'must never query invalid column t.void');

    // Real NetSuite budget hit (Pattern A)
    env.modules['N/query'].runSuiteQL = ({ query }) => {
      if (query.includes('FROM budget')) {
        return { asMappedResults: () => [{ account_id: 1, acctnumber: '4000', acctname: 'Product Revenue', accttype: 'Income', raw_amount: 150000 }] };
      }
      if (query.includes('FROM accountingperiod')) return { asMappedResults: () => [] };
      return { asMappedResults: () => [{ account_id: 1, acctnumber: '4000', acctname: 'Product Revenue', accttype: 'Income', raw_amount: -120000 }] };
    };
    const budVar = analytics.getFinancialVariance({ mode: 'budget', startDate: '2026-12-01', endDate: '2026-12-31', subsidiaryId: '1' });
    assert.equal(budVar.ok, true);
    assert.equal(budVar.summary.mode, 'budget');
    assert.equal(budVar.summary.totalRevenueActual, 120000);
    assert.equal(budVar.summary.totalRevenueCompare, 150000);
    assert.equal(budVar.rows[0].direction, '不利');
  } finally {
    env.modules['N/runtime'].accountId = origAcct;
    env.modules['N/query'].runSuiteQL = origRun;
  }
});

test('getCreditExposure computes utilization, over-limit, credit hold, and supports onlyExceptions', () => {
  const { env, analytics } = setup();
  env.state.tables.customer.push({
    id: 599,
    entityid: 'CUST-999',
    companyname: '高风险测试客户',
    terms: 'Net 30',
    creditlimit: 100000,
    balance: 90000,
    overduebalance: 50000,
    unbilledorders: 30000,
    oncredithold: 'F'
  });
  env.state.tables.customer.push({
    id: 598,
    entityid: 'CUST-998',
    companyname: '冻结测试客户',
    terms: 'Net 30',
    creditlimit: 200000,
    balance: 10000,
    overduebalance: 0,
    unbilledorders: 0,
    oncredithold: 'T'
  });

  const all = analytics.getCreditExposure({});
  assert.equal(all.ok, true);
  assert.ok(all.summary.onHoldCount >= 1);
  assert.ok(all.summary.overLimitCount >= 1);
  const over = all.rows.find((r) => r.entityid === 'CUST-999');
  assert.equal(over.total_exposure, 120000);
  assert.equal(over.over_limit_amount, 20000);
  assert.equal(over.credit_utilization_pct, 120);
  assert.equal(over.risk_level, 'OVER_LIMIT');

  const exc = analytics.getCreditExposure({ onlyExceptions: true });
  assert.equal(exc.ok, true);
  assert.ok(exc.rows.every((r) => r.risk_level !== 'NORMAL'));
});

test('getItemAvailability, getItemPurchasingHistory, and enhanced getPeriodCloseStatus work end-to-end', () => {
  const { analytics } = setup();

  const avail = analytics.getItemAvailability({ keyword: 'SKU-IOT-100' });
  assert.equal(avail.ok, true);
  assert.ok(avail.rowCount >= 1);
  assert.ok(avail.summary.totalOnHand > 0);
  assert.ok(avail.summary.openPoCount >= 1);
  assert.equal(avail.rows[0].quantityonorder, 100);

  const hist = analytics.getItemPurchasingHistory({ keyword: 'SKU-IOT-100' });
  assert.equal(hist.ok, true);
  assert.ok(hist.summary.poCount >= 1);
  assert.ok(hist.summary.billCount >= 1);
  assert.equal(hist.summary.minRate, 1520);
  assert.equal(hist.summary.maxRate, 1530);
  assert.ok(hist.summary.note.includes('VendBill'));

  const pc = analytics.getPeriodCloseStatus({});
  assert.equal(pc.ok, true);
  assert.ok(pc.summary.unpostedTxnCount !== undefined);
  assert.ok(pc.summary.eliminationEntryCount !== undefined);
  assert.ok(pc.rows.some((r) => r.id && r.type));
});

test('kb_service seedDefaultKbDocs seeds incrementally and enforces role visibility on official playbooks', () => {
  const { kb } = setup();
  const admin = { id: 1, role: 3, roleId: 'administrator', isAdmin: true };
  const financeUser = { id: 101, role: 1001, roleId: 'customrole_finance_mgr', isAdmin: false };
  const whUser = { id: 103, role: 1003, roleId: 'customrole_wh_sup', isAdmin: false };

  // Seed only the 3 legacy KB docs to simulate TD3134567 before upgrade
  kb.saveKbDoc({ title: '应收账款催收与信用管控 SOP', category: 'FINANCE', file_id: '/SuiteScripts/AskNetSuite/kb/ar_collection_sop.md', summary: 'AR SOP', role_scope: ['customrole_finance_mgr'] }, admin);
  kb.saveKbDoc({ title: '仓库发货与负库存排查 SOP', category: 'WAREHOUSE', file_id: '/SuiteScripts/AskNetSuite/kb/warehouse_fulfillment_sop.md', summary: 'WH SOP', role_scope: ['customrole_wh_sup'] }, admin);
  kb.saveKbDoc({ title: '月结关账检查清单', category: 'FINANCE', file_id: '/SuiteScripts/AskNetSuite/kb/month_end_close_checklist.md', summary: 'Close SOP', role_scope: ['customrole_finance_mgr'] }, admin);

  // Even before incremental seed, virtual built-in playbooks are discoverable with proper role scoping
  assert.ok(kb.retrieveRelevantDocs('未抵消汇总 财务差异分析', financeUser).some((d) => d.title.includes('财务分析')));
  assert.equal(kb.retrieveRelevantDocs('未抵消汇总 财务差异分析', whUser).some((d) => d.title.includes('财务分析')), false);
  assert.ok(kb.retrieveRelevantDocs('OWASP nlapiLoadRecord 安全', admin).some((d) => d.title.includes('OWASP')));
  assert.equal(kb.retrieveRelevantDocs('OWASP nlapiLoadRecord 安全', whUser).some((d) => d.title.includes('OWASP')), false);

  // Incremental seed inserts only the 2 missing official playbooks; second run inserts 0
  assert.equal(kb.seedDefaultKbDocs(), 2);
  assert.equal(kb.seedDefaultKbDocs(), 0);
});

test('real NetSuite SuiteQL filters use BUILTIN.CF composite status codes, zero-row N/search fallback, and empty-result hints', () => {
  const { env, analytics } = setup();
  const origAcct = env.modules['N/runtime'].accountId;
  const origRun = env.modules['N/query'].runSuiteQL;
  const origSearchCreate = env.modules['N/search'].create;

  const queries = [];
  const searchCalls = [];
  env.modules['N/runtime'].accountId = 'TD3134567';
  env.modules['N/query'].runSuiteQL = ({ query }) => {
    queries.push(query);
    if (query.includes('FROM AggregateItemLocation')) {
      return { asMappedResults: () => [{ id: 701, itemid: 'SKU-IOT-100', itemname: 'Gateway', location: 1, locationname: 'WH-1', quantityonhand: 10, quantityavailable: 8, quantitycommitted: 2, quantityonorder: 5, quantitybackordered: 0, reorderpoint: 2 }] };
    }
    return { asMappedResults: () => [] };
  };
  env.modules['N/search'].create = (opts) => {
    searchCalls.push(opts);
    return {
      run: () => ({
        getRange: () => [
          {
            id: '31895',
            getValue: (col) => {
              const name = typeof col === 'string' ? col : col.name;
              const map = { tranid: 'SO1163', entity: 'Shenzhen P&G', trandate: '11/02/2027', status: 'Pending Billing', total: 12000, memo: 'Test' };
              return map[name] !== undefined ? map[name] : '';
            },
            getText: (col) => {
              const name = typeof col === 'string' ? col : col.name;
              if (name === 'status') return '待开票';
              if (name === 'entity') return 'Shenzhen P&G';
              return '';
            }
          }
        ]
      })
    };
  };

  try {
    const soPending = analytics.getPendingOrders({ orderType: 'salesorder', stage: 'pending_billing' });
    assert.ok(queries.some((q) => q.includes("BUILTIN.CF(t.status) IN ('SalesOrd:E', 'SalesOrd:F')")), 'SO pending_billing must use BUILTIN.CF composite codes');
    assert.equal(queries.some((q) => /t\.status\s+IN\s*\(\s*'E'/i.test(q)), false, 'must not use bare single-letter IN clause');
    assert.equal(soPending.ok, true);
    assert.equal(soPending.rowCount, 1, 'zero-row SuiteQL must cross-check N/search');
    assert.equal(soPending.rows[0].tranid, 'SO1163');
    assert.ok(soPending.sql.includes('N/search(salesorder)'));

    const soFiltered = analytics.getPendingOrders({ orderType: 'salesorder', stage: 'pending_billing', customerKeyword: 'NoSuchCustomerXYZ' });
    assert.equal(soFiltered.rowCount, 0, 'zero-row N/search fallback must honor customerKeyword filter');

    analytics.getPendingOrders({ orderType: 'purchaseorder', stage: 'pending_receipt' });
    assert.ok(queries.some((q) => q.includes("BUILTIN.CF(t.status) IN ('PurchOrd:B', 'PurchOrd:D', 'PurchOrd:E')")), 'PO pending_receipt must use BUILTIN.CF composite codes');

    analytics.getArAging({});
    assert.ok(queries.some((q) => q.includes("BUILTIN.CF(t.status) = 'CustInvc:A'")), 'getArAging must use BUILTIN.CF(t.status) = CustInvc:A');

    analytics.getApAging({});
    assert.ok(queries.some((q) => q.includes("BUILTIN.CF(t.status) = 'VendBill:A'")), 'getApAging must use BUILTIN.CF(t.status) = VendBill:A');

    analytics.getPeriodCloseStatus({});
    assert.ok(queries.some((q) => q.includes("BUILTIN.CF(status) = 'Journal:A'")), 'getPeriodCloseStatus journals must use BUILTIN.CF(status) = Journal:A');
    assert.ok(queries.some((q) => q.includes("BUILTIN.CF(status) IN ('SalesOrd:E', 'SalesOrd:F', 'PurchOrd:E', 'PurchOrd:F')")), 'getPeriodCloseStatus billing orders must use BUILTIN.CF composite codes');

    analytics.getItemAvailability({ keyword: 'SKU-IOT-100' });
    assert.ok(queries.some((q) => q.includes("BUILTIN.CF(t.status) IN ('PurchOrd:B', 'PurchOrd:D', 'PurchOrd:E')")), 'getItemAvailability open PO query must use BUILTIN.CF composite codes');

    const rawRes = analytics.runSuiteQl({ sql: "SELECT id FROM transaction WHERE type = 'SalesOrd' AND status IN ('E', 'F')" });
    assert.equal(rawRes.ok, true);
    assert.equal(rawRes.rowCount, 0);
    assert.ok(rawRes.hint && rawRes.hint.includes('BUILTIN.CF'), 'runSuiteQl must attach BUILTIN.CF hint on zero-row bare status query');
  } finally {
    env.modules['N/runtime'].accountId = origAcct;
    env.modules['N/query'].runSuiteQL = origRun;
    env.modules['N/search'].create = origSearchCreate;
  }
});

test('runFinancialReport supports simulator comparative P&L, real GL comparative Income Statement with consolidatedexchangerate, empty-period discovery, Balance Sheet, Trial Balance, and buildFinancialStatementCanvas', () => {
  const { env, analytics, canvas } = setup();

  // Simulator comparative P&L with year shorthand
  const simPnl = analytics.runFinancialReport({
    reportType: 'comparative_income_statement',
    startDate: '2026',
    compareStartDate: '2025'
  });
  assert.equal(simPnl.ok, true);
  assert.equal(simPnl.reportType, 'comparative_income_statement');
  assert.equal(simPnl.nativeReportUrl, '/app/reporting/reportrunner.nl?cr=-200');
  assert.ok(simPnl.rowCount >= 1);
  assert.equal(simPnl.summary.startDate, '2026-01-01');
  assert.equal(simPnl.summary.endDate, '2026-12-31');
  assert.equal(simPnl.summary.compareStartDate, '2025-01-01');
  assert.equal(simPnl.summary.compareEndDate, '2025-12-31');

  const origAcct = env.modules['N/runtime'].accountId;
  const origRun = env.modules['N/query'].runSuiteQL;
  env.modules['N/runtime'].accountId = 'TD3134567';
  const queries = [];

  try {
    // 1. Real NetSuite GL comparative P&L (2024 vs 2023) with debit_amt/credit_amt + OneWorld consolidatedexchangerate
    env.modules['N/query'].runSuiteQL = ({ query }) => {
      queries.push(query);
      if (query.includes('FROM subsidiary')) {
        return {
          asMappedResults: () => [
            { id: 1, name: 'Parent Co', currency: 1, parent: null, iselimination: 'F' },
            { id: 2, name: 'China Sub', currency: 2, parent: 1, iselimination: 'F' },
            { id: 3, name: 'Elimination', currency: 1, parent: 1, iselimination: 'T' }
          ]
        };
      }
      if (query.includes('FROM accountingperiod')) {
        return { asMappedResults: () => [{ periodname: 'Dec 2024' }] };
      }
      if (query.includes('2024-01-01')) {
        return {
          asMappedResults: () => [
            { account_id: 10, acctnumber: '4000', acctname: 'Product Revenue', accttype: 'Income', debit_amt: 5000, credit_amt: 205000 },
            { account_id: 20, acctnumber: '5000', acctname: 'COGS', accttype: 'COGS', debit_amt: 82000, credit_amt: 2000 },
            { account_id: 30, acctnumber: '6000', acctname: 'Operating Expense', accttype: 'Expense', debit_amt: 40000, credit_amt: 0 }
          ]
        };
      }
      if (query.includes('2023-01-01')) {
        return {
          asMappedResults: () => [
            { account_id: 10, acctnumber: '4000', acctname: 'Product Revenue', accttype: 'Income', debit_amt: 0, credit_amt: 150000 },
            { account_id: 20, acctnumber: '5000', acctname: 'COGS', accttype: 'COGS', debit_amt: 60000, credit_amt: 0 },
            { account_id: 30, acctnumber: '6000', acctname: 'Operating Expense', accttype: 'Expense', debit_amt: 35000, credit_amt: 0 }
          ]
        };
      }
      return { asMappedResults: () => [] };
    };

    const pnl = analytics.runFinancialReport({ startDate: '2024', compareStartDate: '2023' });
    assert.equal(pnl.ok, true);
    assert.equal(pnl.matched, true);
    assert.equal(pnl.reportType, 'comparative_income_statement');
    assert.equal(pnl.summary.revenue, 200000);
    assert.equal(pnl.summary.cogs, 80000);
    assert.equal(pnl.summary.grossProfit, 120000);
    assert.equal(pnl.summary.grossMarginPct, 60);
    assert.equal(pnl.summary.operatingExpense, 40000);
    assert.equal(pnl.summary.netIncome, 80000);
    assert.equal(pnl.summary.netMarginPct, 40);
    assert.equal(pnl.summary.compareRevenue, 150000);
    assert.equal(pnl.summary.compareNetIncome, 55000);
    assert.equal(pnl.summary.revenueVariance, 50000);
    assert.equal(pnl.summary.revenueVariancePct, 33.3);
    assert.equal(pnl.summary.netIncomeVariance, 25000);
    assert.equal(pnl.summary.consolidatedUsed, true);
    assert.equal(pnl.nativeReportUrl, '/app/reporting/reportrunner.nl?cr=-200');
    assert.ok(queries.some((q) => q.includes('transactionaccountingline') && q.includes("t.voided = 'F'") && q.includes('consolidatedexchangerate')));
    assert.equal(queries.some((q) => /t\.void\s*=/i.test(q)), false);

    const pnlCanvas = canvas.buildFinancialStatementCanvas(pnl, 1);
    assert.ok(pnlCanvas);
    assert.equal(pnlCanvas.version, 2);
    assert.equal(pnlCanvas.kpis.length, 4);
    assert.equal(pnlCanvas.kpis[0].label, '营业收入');
    assert.equal(pnlCanvas.kpis[1].label, '毛利');
    assert.equal(pnlCanvas.kpis[3].label, '净利润');
    assert.equal(pnlCanvas.charts.length, 2);
    assert.equal(pnlCanvas.table.columns[0].label, '财务分类');
    assert.equal(pnlCanvas.table.columns[3].label, '本期金额');

    // 2. Empty period triggers automatic available-year discovery
    env.modules['N/query'].runSuiteQL = ({ query }) => {
      if (query.includes('FROM subsidiary')) return { asMappedResults: () => [] };
      if (query.includes('FROM accountingperiod')) return { asMappedResults: () => [] };
      if (query.includes("AS fiscal_year")) {
        return {
          asMappedResults: () => [
            { fiscal_year: '2026', txn_count: 142, min_date: '2026-01-05', max_date: '2026-12-20' }
          ]
        };
      }
      return { asMappedResults: () => [] };
    };
    const emptyPnl = analytics.runFinancialReport({ startDate: '2024', compareStartDate: '2023' });
    assert.equal(emptyPnl.ok, true);
    assert.equal(emptyPnl.matched, false);
    assert.equal(emptyPnl.rowCount, 0);
    assert.ok(Array.isArray(emptyPnl.availablePeriods) && emptyPnl.availablePeriods.length === 1);
    assert.equal(emptyPnl.availablePeriods[0].fiscal_year, '2026');
    assert.ok(String(emptyPnl.emptyHint || '').includes('2026年'));

    // 3. Balance Sheet + Canvas
    env.modules['N/query'].runSuiteQL = ({ query }) => {
      if (query.includes('FROM subsidiary')) return { asMappedResults: () => [] };
      if (query.includes('FROM accountingperiod')) return { asMappedResults: () => [] };
      if (query.includes("'Bank'")) {
        return {
          asMappedResults: () => [
            { account_id: 1, acctnumber: '1000', acctname: 'Cash', accttype: 'Bank', debit_amt: 300000, credit_amt: 50000 },
            { account_id: 2, acctnumber: '2000', acctname: 'AP', accttype: 'AcctPay', debit_amt: 20000, credit_amt: 120000 },
            { account_id: 3, acctnumber: '3000', acctname: 'Common Stock', accttype: 'Equity', debit_amt: 0, credit_amt: 100000 }
          ]
        };
      }
      return {
        asMappedResults: () => [
          { account_id: 10, acctnumber: '4000', acctname: 'Sales', accttype: 'Income', debit_amt: 0, credit_amt: 50000 }
        ]
      };
    };
    const bs = analytics.runFinancialReport({ reportType: 'balance_sheet', endDate: '2026-12-31' });
    assert.equal(bs.ok, true);
    assert.equal(bs.nativeReportUrl, '/app/reporting/reportrunner.nl?cr=-202');
    assert.equal(bs.summary.totalAssets, 250000);
    assert.equal(bs.summary.totalLiabilities, 100000);
    assert.equal(bs.summary.cumulativeNetIncome, 50000);
    assert.equal(bs.summary.totalEquity, 150000);
    assert.equal(bs.summary.balanceCheckDiff, 0);
    const bsCanvas = canvas.buildFinancialStatementCanvas(bs, 0);
    assert.equal(bsCanvas.kpis[0].label, '资产总计');

    // 4. Trial Balance + Canvas
    env.modules['N/query'].runSuiteQL = ({ query }) => {
      if (query.includes('FROM subsidiary')) return { asMappedResults: () => [] };
      if (query.includes('FROM accountingperiod')) return { asMappedResults: () => [] };
      return {
        asMappedResults: () => [
          { account_id: 1, acctnumber: '1000', acctname: 'Cash', accttype: 'Bank', debit_amt: 100000, credit_amt: 0 },
          { account_id: 10, acctnumber: '4000', acctname: 'Sales', accttype: 'Income', debit_amt: 0, credit_amt: 100000 }
        ]
      };
    };
    const tb = analytics.runFinancialReport({ reportType: 'trial_balance', startDate: '2026-Q1' });
    assert.equal(tb.ok, true);
    assert.equal(tb.nativeReportUrl, '/app/reporting/reportrunner.nl?cr=-205');
    assert.equal(tb.summary.totalDebit, 100000);
    assert.equal(tb.summary.totalCredit, 100000);
    assert.equal(tb.summary.outOfBalance, 0);
    assert.equal(tb.summary.startDate, '2026-01-01');
    assert.equal(tb.summary.endDate, '2026-03-31');
    const tbCanvas = canvas.buildFinancialStatementCanvas(tb, 0);
    assert.equal(tbCanvas.kpis[2].label, '借贷差额');
  } finally {
    env.modules['N/runtime'].accountId = origAcct;
    env.modules['N/query'].runSuiteQL = origRun;
  }
});

