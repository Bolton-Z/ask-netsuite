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
  const cfg = loader.load('core/config_service');
  const am = loader.load('core/action_manager');
  const recTools = loader.load('tools/tool_records');
  cfg.initializeDefaults();
  const salesUser = env.state.users.find((u) => u.roleId === 'customrole_sales_lead');
  const finUser = env.state.users.find((u) => u.roleId === 'customrole_finance_mgr');
  return { env, cfg, am, recTools, salesUser, finUser };
}

test('proposeCreateRecord rejects standalone itemfulfillment, inventorydetail, and delete', () => {
  const { cfg, recTools, salesUser } = setup();
  const policy = cfg.getEffectiveRolePolicy(salesUser);
  const ctx = { currentUser: salesUser, rolePolicy: policy, sessionId: 's1' };
  assert.equal(recTools.proposeCreateRecord({ recordType: 'itemfulfillment', fields: {} }, ctx).code, 'USE_TRANSFORM');
  assert.equal(recTools.proposeCreateRecord({ recordType: 'salesorder', operation: 'delete', fields: {} }, ctx).code, 'UNSUPPORTED_OPERATION');
  assert.throws(() => recTools.proposeCreateRecord({ recordType: 'inventorytransfer', fields: {}, sublists: { inventory: [{ inventorydetail: { bin: 'A1' } }] } }, ctx), /inventorydetail/i);
});

test('two-stage transform salesorder -> invoice works and blocks cross-user confirmation', () => {
  const { cfg, am, recTools, salesUser, finUser } = setup();
  const sPolicy = cfg.getEffectiveRolePolicy(salesUser);
  const fPolicy = cfg.getEffectiveRolePolicy(finUser);
  const proposed = recTools.proposeTransformRecord({ fromType: 'salesorder', fromId: 1001, toType: 'invoice', fields: { memo: 'AI 开票' } }, { currentUser: salesUser, rolePolicy: sPolicy, sessionId: 's1' });
  assert.equal(proposed.ok, true);
  assert.equal(proposed.pendingAction.status, 'PENDING');

  // Cross-user confirm MUST fail with FORBIDDEN
  assert.throws(() => am.confirmPendingAction(proposed.pendingAction.id, finUser, fPolicy), (e) => e.code === 'FORBIDDEN');

  // Owner confirms -> EXECUTED + double-confirm fails
  const exec = am.confirmPendingAction(proposed.pendingAction.id, salesUser, sPolicy);
  assert.equal(exec.status, 'EXECUTED');
  assert.ok(exec.result.recordId);
  assert.throws(() => am.confirmPendingAction(proposed.pendingAction.id, salesUser, sPolicy), (e) => e.code === 'INVALID_STATE');
  assert.ok(am.listAuditLogs().some((l) => l.status === 'EXECUTED'));
});

test('proposeUpdateRecord captures accurate before/after diff', () => {
  const { cfg, recTools, salesUser } = setup();
  const sPolicy = cfg.getEffectiveRolePolicy(salesUser);
  const res = recTools.proposeUpdateRecord({ recordType: 'salesorder', recordId: 1001, fields: { memo: '已加急处理' } }, { currentUser: salesUser, rolePolicy: sPolicy, sessionId: 's2' });
  assert.equal(res.pendingAction.preview.changes[0].before, '紧急补货订单 - 年底交付');
  assert.equal(res.pendingAction.preview.changes[0].after, '已加急处理');
});

test('proposeCreateSavedSearch runs dry-run preview and saves after approval', () => {
  const { cfg, am, recTools, finUser } = setup();
  const fPolicy = cfg.getEffectiveRolePolicy(finUser);
  const res = recTools.proposeCreateSavedSearch({
    title: '逾期发票监控',
    type: 'transaction',
    filters: [['type', 'anyof', 'CustInvc'], ['status', 'is', 'Open']],
    columns: ['tranid', 'entityname', 'amountremaining']
  }, { currentUser: finUser, rolePolicy: fPolicy, sessionId: 's3' });
  assert.equal(res.ok, true);
  assert.equal(res.dryRunCount, 5);
  const saved = am.confirmPendingAction(res.pendingAction.id, finUser, fPolicy);
  assert.equal(saved.status, 'EXECUTED');
  assert.ok(saved.result.searchId);
});

test('proposeCreateRecord hoists item array out of fields into sublists and creates SO cleanly', () => {
  const { env, cfg, am, recTools, salesUser } = setup();
  const sPolicy = cfg.getEffectiveRolePolicy(salesUser);
  const ctx = { currentUser: salesUser, rolePolicy: sPolicy, sessionId: 's4' };
  const proposed = recTools.proposeCreateRecord({
    recordType: 'salesorder',
    fields: {
      entity: '501',
      trandate: '2026-12-29',
      item: [{ item: '701', quantity: '2', rate: '1500' }]
    },
    summary: '为客户创建测试销售订单'
  }, ctx);
  assert.equal(proposed.ok, true);
  assert.equal(proposed.pendingAction.preview.changes.some((c) => c.field === 'item'), false, 'item must be hoisted out of header changes');
  assert.equal(proposed.pendingAction.preview.sublists.item.length, 1);

  const exec = am.confirmPendingAction(proposed.pendingAction.id, salesUser, sPolicy);
  assert.equal(exec.status, 'EXECUTED');
  const created = env.state.tables.transaction.find((t) => String(t.id) === String(exec.result.recordId));
  assert.ok(created, 'Created salesorder must exist');
  assert.equal(created.items.length, 1);
  assert.equal(created.items[0].item, 701);
  assert.equal(created.items[0].quantity, 2);
  assert.equal(created.items[0].price, -1, 'rate without price must set price=-1 first');
  assert.equal(created.items[0].rate, 1500);
  assert.ok(created.trandate instanceof Date, 'YYYY-MM-DD trandate must coerce to Date');
});

test('confirmPendingAction persists FAILED error details and surfaces them on retry', () => {
  const { env, cfg, am, recTools, salesUser } = setup();
  const sPolicy = cfg.getEffectiveRolePolicy(salesUser);
  const ctx = { currentUser: salesUser, rolePolicy: sPolicy, sessionId: 's5' };
  const proposed = recTools.proposeCreateRecord({
    recordType: 'salesorder',
    fields: { entity: 501 },
    sublists: { item: [{ item: 701, quantity: 1 }] }
  }, ctx);

  const origCreate = env.modules['N/record'].create;
  env.modules['N/record'].create = () => {
    const err = new Error('Please enter value(s) for: Location');
    err.name = 'USER_ERROR';
    throw err;
  };
  let caughtFirst = null;
  try {
    am.confirmPendingAction(proposed.pendingAction.id, salesUser, sPolicy);
  } catch (e) {
    caughtFirst = e;
  } finally {
    env.modules['N/record'].create = origCreate;
  }
  assert.ok(caughtFirst);
  assert.equal(caughtFirst.actionStatus, 'FAILED');
  assert.ok(caughtFirst.actionResult.error.includes('Location'));

  let caughtRetry = null;
  try {
    am.confirmPendingAction(proposed.pendingAction.id, salesUser, sPolicy);
  } catch (e) {
    caughtRetry = e;
  }
  assert.ok(caughtRetry);
  assert.equal(caughtRetry.code, 'INVALID_STATE');
  assert.equal(caughtRetry.actionStatus, 'FAILED');
  assert.ok(caughtRetry.message.includes('Action already FAILED'));
  assert.ok(caughtRetry.message.includes('Location'));
});

test('proposeCreateRecord auto-probes subsidiary-scoped SO location, resolves name, and propagates to item lines', () => {
  const { env, cfg, am, recTools, salesUser } = setup();
  const sPolicy = cfg.getEffectiveRolePolicy(salesUser);
  const ctx = { currentUser: salesUser, rolePolicy: sPolicy, sessionId: 's6' };

  const proposed = recTools.proposeCreateRecord({
    recordType: 'salesorder',
    fields: { entity: 501 },
    sublists: { item: [{ item: 701, quantity: 2 }] },
    summary: '为客户创建销售订单'
  }, ctx);

  assert.equal(proposed.ok, true);
  assert.ok(Array.isArray(proposed.autoFilledDefaults) && proposed.autoFilledDefaults.length === 1);
  assert.equal(proposed.autoFilledDefaults[0].field, 'location');
  assert.equal(proposed.autoFilledDefaults[0].value, 1);
  assert.equal(proposed.autoFilledDefaults[0].label, '上海主仓');
  assert.deepEqual(
    [...proposed.availableLocations.map((l) => l.name)],
    ['上海主仓', '苏州备品仓'],
    'availableLocations must be scoped to customer 501 subsidiary 1 and exclude blank option'
  );
  assert.ok(proposed.pendingAction.preview.summary.includes('上海主仓'));

  const locChange = proposed.pendingAction.preview.changes.find((c) => c.field === 'location');
  assert.equal(locChange.after, '1 (上海主仓)');

  const exec = am.confirmPendingAction(proposed.pendingAction.id, salesUser, sPolicy);
  assert.equal(exec.status, 'EXECUTED');
  const created = env.state.tables.transaction.find((t) => String(t.id) === String(exec.result.recordId));
  assert.equal(created.location, 1);
  assert.equal(created.items[0].location, 1);

  // Passing location by name resolves cleanly to numeric ID
  const byName = recTools.proposeCreateRecord({
    recordType: 'salesorder',
    fields: { entity: 501, location: '苏州备品仓' },
    sublists: { item: [{ item: 701, quantity: 1 }] }
  }, ctx);
  assert.equal(byName.ok, true);
  const nameChange = byName.pendingAction.preview.changes.find((c) => c.field === 'location');
  assert.equal(nameChange.after, '3 (苏州备品仓)');
  const exec2 = am.confirmPendingAction(byName.pendingAction.id, salesUser, sPolicy);
  const created2 = env.state.tables.transaction.find((t) => String(t.id) === String(exec2.result.recordId));
  assert.equal(created2.location, 3);
  assert.equal(created2.items[0].location, 3);
});

test('describeRecordFields inspects mandatory fields and subsidiary-scoped locations without saving', () => {
  const { recTools } = setup();
  const res = recTools.describeRecordFields({ recordType: 'salesorder', entityId: 501 });
  assert.equal(res.ok, true);
  assert.equal(res.recordType, 'salesorder');
  assert.ok(res.mandatoryFields.some((f) => f.fieldId === 'location'));
  assert.deepEqual([...res.availableLocations.map((l) => l.name)], ['上海主仓', '苏州备品仓']);
  assert.ok(res.sublists.includes('item'));
});

test('normalizeSavedSearchSpec handles real NetSuite shorthands, Chinese labels, operators, and SuiteQL column remaps', () => {
  const { am } = setup();

  const s1 = am.normalizeSavedSearchSpec({
    type: 'SalesOrd',
    title: '待开票销售订单',
    columns: 'tranid, entityname, foreigntotal',
    filters: ['status=SalesOrd:F']
  }, { isSimulator: false });
  assert.equal(s1.type, 'salesorder');
  assert.deepEqual([...s1.columns], ['tranid', 'entity', 'total']);
  assert.deepEqual(JSON.parse(JSON.stringify(s1.filters)), [['mainline', 'is', 'T'], 'AND', ['status', 'anyof', 'SalesOrd:F']]);
  assert.equal(s1.id, undefined);

  const s2 = am.normalizeSavedSearchSpec({
    type: 'salesorder',
    title: '待开票',
    filters: ['status=待开票'],
    columns: ['tranid', 'statusname', 'foreignamountunpaid']
  }, { isSimulator: false });
  assert.deepEqual([...s2.columns], ['tranid', 'statusref', 'amountremaining']);
  assert.deepEqual(JSON.parse(JSON.stringify(s2.filters)), [['mainline', 'is', 'T'], 'AND', ['status', 'anyof', 'SalesOrd:E', 'SalesOrd:F']]);

  const s3 = am.normalizeSavedSearchSpec({
    type: 'salesorder',
    title: '复合条件测试',
    filters: [['status', 'is', 'F'], ['amount', 'is', 1000]],
    columns: ['tranid', 'amount']
  }, { isSimulator: false });
  assert.deepEqual(JSON.parse(JSON.stringify(s3.filters)), [
    ['mainline', 'is', 'T'],
    'AND',
    ['status', 'anyof', 'SalesOrd:F'],
    'AND',
    ['amount', 'equalto', 1000]
  ]);
});

test('proposeCreateSavedSearch fails fast on dry-run error without creating a PendingAction card', () => {
  const { env, cfg, recTools, finUser } = setup();
  const fPolicy = cfg.getEffectiveRolePolicy(finUser);
  const origSearchCreate = env.modules['N/search'].create;
  const beforeCount = env.state.tables.customrecord_askns_pending_act ? env.state.tables.customrecord_askns_pending_act.length : 0;
  env.modules['N/search'].create = () => {
    throw new Error('SSS_INVALID_SRCH_FILTER: An nlobjSearchFilter contains invalid search criteria');
  };
  try {
    const res = recTools.proposeCreateSavedSearch({
      title: '错误搜索测试',
      type: 'salesorder',
      filters: ['badfield=123'],
      columns: ['tranid']
    }, { currentUser: finUser, rolePolicy: fPolicy, sessionId: 's_err' });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'SAVED_SEARCH_DRY_RUN_FAILED');
    assert.ok(res.error.includes('SSS_INVALID_SRCH_FILTER'));
    assert.ok(res.hint && res.hint.includes('SalesOrd:E'));
    const afterCount = env.state.tables.customrecord_askns_pending_act ? env.state.tables.customrecord_askns_pending_act.length : 0;
    assert.equal(afterCount, beforeCount, 'must not persist a PendingAction when dry-run throws');
  } finally {
    env.modules['N/search'].create = origSearchCreate;
  }
});

test('confirmPendingAction CREATE_SAVED_SEARCH omits empty id, creates Column objects, and retries on duplicate title', () => {
  const { env, cfg, am, recTools, finUser } = setup();
  const fPolicy = cfg.getEffectiveRolePolicy(finUser);
  const ctx = { currentUser: finUser, rolePolicy: fPolicy, sessionId: 's_save' };

  const proposed = recTools.proposeCreateSavedSearch({
    title: '待开票销售订单',
    type: 'salesorder',
    filters: ['status=Pending Billing'],
    columns: ['tranid', 'entity', 'total']
  }, ctx);
  assert.equal(proposed.ok, true);

  const origSearchCreate = env.modules['N/search'].create;
  const calls = [];
  env.modules['N/search'].create = (opts) => {
    calls.push(opts);
    return {
      run: () => ({ getRange: () => [] }),
      save: () => {
        if (calls.length === 1) {
          throw new Error('A search has already been saved with that name. Please use a different name.');
        }
        return 'customsearch_saved_99';
      }
    };
  };
  try {
    const exec = am.confirmPendingAction(proposed.pendingAction.id, finUser, fPolicy);
    assert.equal(exec.status, 'EXECUTED');
    assert.equal(exec.result.searchId, 'customsearch_saved_99');
    assert.equal(calls.length, 2, 'should retry once with unique title suffix on duplicate name');
    assert.equal(Object.prototype.hasOwnProperty.call(calls[0], 'id'), false, 'must omit id property when unspecified');
    assert.equal(Object.prototype.hasOwnProperty.call(calls[1], 'id'), false, 'retry must omit id property');
    assert.ok(calls[1].title.startsWith('待开票销售订单 ('), 'retry title must include suffix');
    assert.ok(typeof calls[0].columns[0] === 'object', 'columns should be converted via search.createColumn');
  } finally {
    env.modules['N/search'].create = origSearchCreate;
  }
});
