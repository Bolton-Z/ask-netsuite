'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSimulatorServer } = require('../simulator/server');

let sim;
let baseUrl;

test.before(async () => {
  process.env.ASKNS_MOCK_EXT = '1';
  sim = createSimulatorServer({ port: 0 });
  const info = await sim.start();
  baseUrl = info.url;
});

test.after(async () => {
  if (sim) await sim.stop();
  delete process.env.ASKNS_MOCK_EXT;
});

async function switchUser(userId) {
  const res = await fetch(`${baseUrl}/sim/switch-user`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId })
  });
  const json = await res.json();
  assert.equal(json.ok, true);
}

async function callApi(action, payload = {}, context = {}) {
  const res = await fetch(`${baseUrl}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, payload, context })
  });
  return res.json();
}

test('E2E 1: Finance AR aging chat produces AI Canvas (KPIs, chart, 7 rows) and BOM CSV', async () => {
  await switchUser(101); // 张敏 Finance Manager
  const res = await callApi('chat_send', { message: '查询所有逾期超过 30 天的未结应收发票并画图分析' });
  assert.equal(res.ok, true);
  assert.ok(res.data.canvas);
  assert.ok(res.data.canvas.kpis.length >= 2);
  assert.ok(res.data.canvas.charts.length >= 1);
  assert.equal(res.data.canvas.table.rows.length, 7);
  assert.ok(res.data.assistantMessage.content.includes('7 笔未结逾期应收发票'));
  assert.ok(res.data.assistantMessage.content.includes('INV-2026-088'));

  const csvRes = await callApi('export_csv', {
    columns: res.data.canvas.table.columns,
    rows: res.data.canvas.table.rows,
    fileName: 'ar-overdue.csv'
  });
  assert.equal(csvRes.ok, true);
  assert.ok(csvRes.data.csv.startsWith('\uFEFF'));
  assert.ok(csvRes.data.csv.includes('INV-2026-088'));
});

test('E2E 2: Sales SO->Invoice transform creates approval card and executes on confirm', async () => {
  await switchUser(102); // 李伟 Sales Lead
  const res = await callApi('chat_send', { message: '把 SO-2026-1001 转换为发票草稿' });
  assert.equal(res.ok, true);
  assert.ok(res.data.pendingAction);
  assert.equal(res.data.pendingAction.action_type, 'TRANSFORM_RECORD');
  assert.equal(res.data.pendingAction.status, 'PENDING');

  const execRes = await callApi('action_confirm', { actionId: res.data.pendingAction.id });
  assert.equal(execRes.ok, true);
  assert.equal(execRes.data.status, 'EXECUTED');
  assert.equal(execRes.data.result.recordType, 'invoice');
  assert.ok(execRes.data.result.recordId);
});

test('E2E 3: Warehouse inventory exceptions returns LOW/NEGATIVE rows in Canvas', async () => {
  await switchUser(103); // 王强 Warehouse Supervisor
  const res = await callApi('chat_send', { message: '排查当前所有负库存和低库存预警商品并生成看板' });
  assert.equal(res.ok, true);
  assert.ok(res.data.canvas);
  assert.ok(res.data.canvas.table.rows.length >= 2);
  const hasNeg = res.data.canvas.table.rows.some((r) => r.status === 'NEGATIVE');
  assert.equal(hasNeg, true);
});

test('E2E 4: Admin SDF change-pack + external provider CRUD/test masks raw API key', async () => {
  await switchUser(1); // 陈明 Administrator
  const sdfRes = await callApi('chat_send', { message: '帮我在销售订单上新增自定义字段 custbody_delivery_stage' });
  assert.equal(sdfRes.ok, true);
  assert.ok(sdfRes.data.sdfPack);
  assert.equal(sdfRes.data.sdfPack.isAutoDeployable, true);
  const paths = sdfRes.data.sdfPack.files.map((f) => f.path);
  assert.ok(paths.includes('manifest.xml'));
  assert.ok(paths.includes('deploy.xml'));
  assert.ok(paths.some((p) => p.includes('custbody_delivery_stage.xml')));

  // External Provider save & test (masked secret hygiene)
  const saved = await callApi('admin_provider_save', {
    name: 'DeepSeek Test',
    provider_type: 'OPENAI_COMPATIBLE',
    base_url: 'https://api.deepseek.com/v1',
    model_id: 'deepseek-chat',
    api_key: 'sk-test-secret-123456',
    supports_tools: true,
    is_active: true
  });
  assert.equal(saved.ok, true);
  assert.ok(!JSON.stringify(saved).includes('sk-test-secret-123456'));

  const cfg = await callApi('admin_config_get');
  assert.equal(cfg.ok, true);
  assert.ok(!JSON.stringify(cfg).includes('sk-test-secret-123456'));

  const tested = await callApi('admin_provider_test', {
    id: saved.data.provider.id,
    provider_type: 'OPENAI_COMPATIBLE',
    base_url: 'https://api.deepseek.com/v1',
    model_id: 'deepseek-chat',
    api_key: 'sk-test-secret-123456'
  });
  assert.equal(tested.ok, true);
  assert.equal(tested.data.ok, true);
});

test('E2E 5: Unconfigured role is blocked by fail-closed API', async () => {
  await switchUser(104); // 新员工 Unconfigured
  const res = await callApi('chat_send', { message: 'hello' });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'FORBIDDEN');
});

test('E2E 6: /record-demo renders real UE drawer script with SO-2026-1001 context', async () => {
  await switchUser(102); // Sales Lead
  const resp = await fetch(`${baseUrl}/record-demo`);
  assert.equal(resp.status, 200);
  const html = await resp.text();
  assert.ok(html.includes('askns-fab-btn'));
  assert.ok(html.includes('SO-2026-1001'));
  assert.ok(html.includes('askns-drawer-frame'));

  // Also confirm /workbench returns zero-CDN self-contained SPA and /portlet-demo renders
  const wb = await (await fetch(`${baseUrl}/`)).text();
  assert.ok(wb.includes('window.__ASKNS_CONFIG__'));
  assert.ok(wb.includes('LOCAL SANDBOX'));

  const pt = await (await fetch(`${baseUrl}/portlet-demo`)).text();
  assert.ok(pt.includes('Ask NetSuite'));
});

test('E2E 7: Customer 360 prompt mentioning 逾期 routes to get_customer_360 and shows toolTrace', async () => {
  await switchUser(101);
  const res = await callApi('chat_send', { message: '查询星辰科技的客户 360 信息（订单、发票、信用额度和逾期情况）' });
  assert.equal(res.ok, true);
  assert.equal(res.data.explanation.toolTrace[0].name, 'get_customer_360');
  assert.equal(res.data.explanation.toolTrace[0].ok, true);
  assert.ok(res.data.assistantMessage.content.includes('星辰科技'));
  assert.ok(res.data.canvas);
});
