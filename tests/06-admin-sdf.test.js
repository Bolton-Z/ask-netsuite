'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAmdLoader } = require('../simulator/amd-loader');
const { createMockNsEnv } = require('../simulator/mock-ns-modules');
const { checkWellFormedXml } = require('../scripts/validate-sdf');

const baseDir = path.resolve(__dirname, '../src/FileCabinet/SuiteScripts/AskNetSuite');

function setup() {
  const env = createMockNsEnv();
  const loader = createAmdLoader({ baseDir, mocks: env.modules });
  const cfg = loader.load('core/config_service');
  const sdf = loader.load('core/sdf_generator');
  const adminTools = loader.load('tools/tool_admin');
  cfg.initializeDefaults();
  const adminUser = env.state.users.find((u) => u.isAdmin);
  const finUser = env.state.users.find((u) => u.roleId === 'customrole_finance_mgr');
  return { env, cfg, sdf, adminTools, adminUser, finUser };
}

test('buildSdfChangePack generates valid escaped XML for custom field, workflow, script, and custom record', () => {
  const { sdf } = setup();
  for (const [kind, spec] of [
    ['CUSTOM_FIELD', { scriptid: 'erp_tier', label: '客户 <A&B> 等级', fieldtype: 'TEXT' }],
    ['WORKFLOW', { scriptid: 'so_approve', name: 'SO 审批流', recordtypes: 'SALESORDER' }],
    ['SCRIPT', { scriptid: 'ue_check', name: 'SO 校验脚本', scripttype: 'USEREVENT' }],
    ['CUSTOM_RECORD', { scriptid: 'budget_rule', name: '预算规则', fields: [{ scriptid: 'limit', label: '上限', fieldtype: 'CURRENCY' }] }]
  ]) {
    const pack = sdf.buildSdfChangePack({ kind, spec });
    assert.equal(pack.isAutoDeployable, true);
    for (const f of pack.files) {
      if (f.path.endsWith('.xml')) {
        assert.equal(checkWellFormedXml(f.content).ok, true, `${kind} -> ${f.path} invalid XML`);
      }
    }
  }
});

test('custom form change pack is marked isAutoDeployable=false and emits safe merge guide', () => {
  const { sdf } = setup();
  const pack = sdf.buildSdfChangePack({ kind: 'CUSTOM_FORM', spec: { formid: 'custform_so_cn', changes: [{ fieldId: 'custbody_project_code', mandatory: true }] } });
  assert.equal(pack.isAutoDeployable, false);
  assert.ok(pack.guide.includes('suitecloud object:import'));
  assert.equal(pack.files.some((f) => f.path.endsWith('.xml')), false);
});

test('patchExistingSdfXml updates target fields while preserving surrounding XML', () => {
  const { sdf } = setup();
  const orig = '<transactionForm><fields><field><id>memo</id><label>Memo</label><mandatory>F</mandatory></field><field><id>other</id><label>Other</label></field></fields></transactionForm>';
  const patched = sdf.patchExistingSdfXml(orig, { fieldUpdates: [{ fieldId: 'memo', label: '备注', mandatory: true }] });
  assert.equal(patched.ok, true);
  assert.equal(checkWellFormedXml(patched.patchedXml).ok, true);
  assert.ok(patched.patchedXml.includes('<label>备注</label>'));
  assert.ok(patched.patchedXml.includes('<mandatory>T</mandatory>'));
  assert.ok(patched.patchedXml.includes('<id>other</id>'));
});

test('proposeSidecarDeploy hard-blocks PRODUCTION environment and non-admin users', () => {
  const { env, cfg, sdf, adminTools, adminUser, finUser } = setup();
  cfg.saveSettings({ sidecar_url: 'https://sidecar.example.com/deploy' }, adminUser);
  const pack = sdf.buildSdfChangePack({ kind: 'CUSTOM_FIELD', spec: { scriptid: 'test_x', label: 'X' } });

  assert.equal(adminTools.proposeSidecarDeploy({ pack }, { currentUser: finUser, rolePolicy: cfg.getEffectiveRolePolicy(finUser), sessionId: 's1' }).code, 'FORBIDDEN');

  env.setEnvType('PRODUCTION');
  const blocked = adminTools.proposeSidecarDeploy({ pack }, { currentUser: adminUser, rolePolicy: cfg.getEffectiveRolePolicy(adminUser), sessionId: 's1' });
  assert.equal(blocked.code, 'SANDBOX_ONLY');

  env.setEnvType('SANDBOX');
  const ok = adminTools.proposeSidecarDeploy({ pack, mode: 'validate' }, { currentUser: adminUser, rolePolicy: cfg.getEffectiveRolePolicy(adminUser), sessionId: 's1' });
  assert.equal(ok.ok, true);
});

test('diagnoseScriptLogs uses real NetSuite scriptnote LEFT JOIN script schema and falls back cleanly', () => {
  const { env, cfg, adminTools, adminUser } = setup();
  const ctx = { currentUser: adminUser, rolePolicy: cfg.getEffectiveRolePolicy(adminUser), sessionId: 's-diag' };

  // Simulator path
  const simLogs = adminTools.diagnoseScriptLogs({ limit: 5 }, ctx);
  assert.equal(simLogs.ok, true);
  assert.ok(simLogs.count >= 1);

  // Real NetSuite path
  const origAcct = env.modules['N/runtime'].accountId;
  const origRun = env.modules['N/query'].runSuiteQL;
  env.modules['N/runtime'].accountId = 'TD3134567';
  const queries = [];
  env.modules['N/query'].runSuiteQL = ({ query }) => {
    queries.push(query);
    return { asMappedResults: () => [{ id: 100, scriptid: 'customscript_demo', type: 'ERROR', date: '2026-12-28', title: 'Boom', detail: 'Test' }] };
  };
  try {
    const realLogs = adminTools.diagnoseScriptLogs({ scriptId: 'demo', limit: 10 }, ctx);
    assert.equal(realLogs.ok, true);
    assert.ok(queries[0].includes('LEFT JOIN script s ON s.id = sn.scripttype'));
    assert.equal(queries[0].includes('WHERE scriptid ='), false);
    assert.equal(realLogs.count, 1);
    assert.equal(realLogs.rows.length, 1);
  } finally {
    env.modules['N/runtime'].accountId = origAcct;
    env.modules['N/query'].runSuiteQL = origRun;
  }
});

