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
  const skills = loader.load('core/skill_manager');
  const kb = loader.load('core/kb_service');
  const router = loader.load('core/api_router');
  cfg.initializeDefaults(() => {
    const c = skills.seedSystemSkills();
    kb.seedDefaultKbDocs();
    return c;
  });
  return { env, cfg, router };
}

test('full chat turn executes SuiteQL tool, produces AI Canvas, and logs telemetry', () => {
  const { env, router } = setup();
  let callNum = 0;
  env.setLlmHandler((opts) => {
    callNum++;
    if (callNum === 1) {
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'run_suiteql', parameters: { sql: "SELECT tranid, entityname, amountremaining, days_overdue FROM transaction WHERE type = 'CustInvc' AND status = 'Open' ORDER BY days_overdue DESC", purpose: '逾期发票分析' } }],
        citations: [],
        usage: { promptTokens: 200, completionTokens: 40, totalTokens: 240 }
      };
    }
    return {
      text: '已查到 7 笔逾期发票，最高逾期 94 天。',
      model: opts.modelFamily,
      toolCalls: [],
      citations: [{ documentIds: ['kb_1'], text: '逾期超过 60 天暂停发货' }],
      usage: { promptTokens: 320, completionTokens: 60, totalTokens: 380 }
    };
  });
  const res = router.handleRequest({ action: 'chat_send', payload: { message: '查逾期发票并画图分析' } });
  assert.equal(res.ok, true);
  assert.ok(res.data.canvas);
  assert.equal(res.data.canvas.table.rows.length, 7);
  assert.equal(res.data.explanation.toolRounds, 1);
  assert.equal(res.data.assistantMessage.citations.length, 1);
});

test('governance floor circuit-breaker stops additional tool rounds gracefully', () => {
  const { env, router } = setup();
  env.resetGovernance(320); // Pre-checks + initial 100-unit LLM call drops remaining below gov_floor (200)
  env.setLlmHandler((opts) => ({
    text: '阶段性结果',
    model: opts.modelFamily,
    toolCalls: [{ name: 'discover_schema', parameters: { topic: 'ar' } }],
    citations: []
  }));
  const res = router.handleRequest({ action: 'chat_send', payload: { message: '复杂循环查询' } });
  assert.equal(res.ok, true);
  assert.equal(res.data.explanation.circuitBroken, true);
  assert.equal(res.data.explanation.toolRounds, 0);
});

test('cross-user session read/update fails with FORBIDDEN', () => {
  const { env, router } = setup();
  const finUser = env.state.users.find((u) => u.roleId === 'customrole_finance_mgr');
  const salesUser = env.state.users.find((u) => u.roleId === 'customrole_sales_lead');
  env.setCurrentUser(finUser);
  const created = router.handleRequest({ action: 'chat_send', payload: { message: '财务私密对话' } });
  assert.equal(created.ok, true);
  const sessId = created.data.session.id;

  env.setCurrentUser(salesUser);
  const hijack = router.handleRequest({ action: 'session_get', payload: { sessionId: sessId } });
  assert.equal(hijack.ok, false);
  assert.equal(hijack.error.code, 'FORBIDDEN');
});

test('unconfigured role is blocked by fail-closed api_router', () => {
  const { env, router } = setup();
  const guest = env.state.users.find((u) => u.roleId === 'customrole_unconfigured');
  env.setCurrentUser(guest);
  const res = router.handleRequest({ action: 'chat_send', payload: { message: 'hello' } });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'FORBIDDEN');
});

test('PDF attachment degrades gracefully when DOCUMENTCAPTURE feature is disabled', () => {
  const { env, router } = setup();
  let capturedPrompt = '';
  env.setLlmHandler((opts) => {
    capturedPrompt = opts.prompt || '';
    return { text: '收到提示', model: opts.modelFamily, toolCalls: [], citations: [] };
  });
  const res = router.handleRequest({ action: 'chat_send', payload: { message: '读一下', attachment: { name: 'bill.pdf' } } });
  assert.equal(res.ok, true);
  assert.ok(capturedPrompt.includes('N/documentCapture'));
});

test('get_customer_360 turn populates toolTrace and AI Canvas and REDUCE_TOOLS recovers from UNEXPECTED_ERROR', () => {
  const { env, router } = setup();
  let callNum = 0;
  env.setLlmHandler((opts) => {
    callNum++;
    if (callNum === 1) {
      const err = new Error('Simulated tool-count error');
      err.name = 'UNEXPECTED_ERROR';
      throw err;
    }
    if (callNum === 2) {
      // Minimal retry should have <= 3 tools and no documents
      assert.ok((opts.tools || []).length <= 3);
      assert.equal(opts.documents, undefined);
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'get_customer_360', parameters: { keyword: '星辰科技' } }],
        chatHistory: [{ role: 'USER', text: 'query' }, { role: 'CHATBOT', text: '' }]
      };
    }
    return { text: '星辰科技客户 360 已完成。', model: opts.modelFamily, toolCalls: [], citations: [] };
  });
  const res = router.handleRequest({ action: 'chat_send', payload: { message: '查询星辰科技的客户 360 信息' } });
  assert.equal(res.ok, true);
  assert.equal(res.data.explanation.toolRounds, 1);
  assert.equal(res.data.explanation.toolTrace[0].name, 'get_customer_360');
  assert.equal(res.data.explanation.toolTrace[0].ok, true);
  assert.ok(Array.isArray(res.data.explanation.errors) && res.data.explanation.errors.length === 1);
  assert.ok(res.data.canvas);
});

test('Round 2 toolResults failure retries once with clean plain-text synthesis and avoids raw fallback message', () => {
  const { env, router } = setup();
  let callNum = 0;
  env.setLlmHandler((opts) => {
    callNum++;
    if (callNum === 1) {
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'get_customer_360', parameters: { keyword: '星辰科技' } }],
        chatHistory: [{ role: 'USER', text: 'query' }, { role: 'CHATBOT', text: '' }]
      };
    }
    if (callNum === 2) {
      assert.ok(Array.isArray(opts.toolResults) && opts.toolResults.length > 0);
      const err = new Error('Simulated follow-up toolResults failure');
      err.name = 'UNEXPECTED_ERROR';
      throw err;
    }
    // Third call should be clean plain-text synthesis (no tools, no toolResults, empty chatHistory)
    assert.equal(opts.tools, undefined);
    assert.equal(opts.toolResults, undefined);
    assert.equal((opts.chatHistory || []).length, 0);
    assert.ok(String(opts.prompt || '').includes('星辰科技'));
    return {
      text: '根据工具结果，星辰科技有限公司的客户 360 已整理完毕。',
      model: opts.modelFamily,
      toolCalls: [],
      citations: []
    };
  });
  const res = router.handleRequest({ action: 'chat_send', payload: { message: '查询星辰科技客户信息' } });
  assert.equal(res.ok, true);
  assert.equal(callNum, 3);
  assert.ok(res.data.assistantMessage.content.includes('根据工具结果，星辰科技有限公司'));
  assert.ok(!res.data.assistantMessage.content.includes('大模型二次总结阶段出现异常'));
});

test('unmatched tool result (matched: false) does not auto-build AI Canvas', () => {
  const { env, router } = setup();
  let callNum = 0;
  env.setLlmHandler((opts) => {
    callNum++;
    if (callNum === 1) {
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'get_customer_360', parameters: { keyword: '不存在客户999' } }],
        chatHistory: [{ role: 'USER', text: 'query' }, { role: 'CHATBOT', text: '' }]
      };
    }
    return { text: '未精确匹配到该客户，已列出部分客户供参考。', model: opts.modelFamily, toolCalls: [], citations: [] };
  });
  const res = router.handleRequest({ action: 'chat_send', payload: { message: '查询不存在客户999的客户 360' } });
  assert.equal(res.ok, true);
  assert.equal(res.data.canvas, null);
  assert.equal(res.data.assistantMessage.canvas, null);
});

