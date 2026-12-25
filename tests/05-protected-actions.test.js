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
