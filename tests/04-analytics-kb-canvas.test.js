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
