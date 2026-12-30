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
  env.resetGovernance(1000);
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

test('inventory prompt routes to get_inventory_exceptions and self-heals from failed run_suiteql', () => {
  const { env, router } = setup();
  let callNum = 0;
  let offeredRound1 = [];
  env.setLlmHandler((opts) => {
    callNum++;
    if (callNum === 1) {
      offeredRound1 = (opts.tools || []).map((t) => t.name);
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'run_suiteql', parameters: { sql: "SELECT * FROM inventorybalance WHERE status = 'LOW'" } }],
        chatHistory: [{ role: 'USER', text: 'inv' }, { role: 'CHATBOT', text: '' }]
      };
    }
    if (callNum === 2) {
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'get_inventory_exceptions', parameters: {} }],
        chatHistory: [{ role: 'USER', text: 'inv' }, { role: 'CHATBOT', text: '' }]
      };
    }
    return {
      text: '已通过内置库存预警工具排查出负库存与低库存商品。',
      model: opts.modelFamily,
      toolCalls: [],
      citations: []
    };
  });
  const res = router.handleRequest({ action: 'chat_send', payload: { message: '排查当前所有负库存和低库存预警商品并生成看板' } });
  assert.equal(res.ok, true);
  assert.ok(offeredRound1.includes('get_inventory_exceptions'), 'get_inventory_exceptions must be offered for inventory prompt');
  assert.equal(res.data.explanation.toolRounds, 2);
  assert.equal(res.data.explanation.toolTrace[1].name, 'get_inventory_exceptions');
  assert.equal(res.data.explanation.toolTrace[1].ok, true);
  assert.ok(res.data.canvas);
});

test('skill_manager overlays updated SYSTEM_SKILLS over stale persisted system records', () => {
  const env = createMockNsEnv();
  const loader = createAmdLoader({ baseDir, mocks: env.modules });
  const cfg = loader.load('core/config_service');
  const skills = loader.load('core/skill_manager');
  cfg.initializeDefaults(() => skills.seedSystemSkills());
  const recMod = env.modules['N/record'];
  // Corrupt persisted wh_inv_exceptions and sales_so_to_inv to mimic stale records on TD3134567
  const list = env.state.customRecords.customrecord_askns_skill || [];
  const staleInv = list.find((r) => r.custrecord_askns_sk_code === 'wh_inv_exceptions');
  const staleSo = list.find((r) => r.custrecord_askns_sk_code === 'sales_so_to_inv');
  assert.ok(staleInv && staleSo && recMod);
  staleInv.custrecord_askns_sk_inst = 'OLD: Query inventorybalance for status IN (LOW, NEGATIVE)';
  staleSo.custrecord_askns_sk_hint = '把 SO-2026-1001（ID 1001）转换为发票草稿';

  const admin = env.state.users.find((u) => u.isAdmin);
  const fetched = skills.listSkillsForUser(admin, cfg.getEffectiveRolePolicy(admin));
  const inv = fetched.find((s) => s.skill_code === 'wh_inv_exceptions');
  const so = fetched.find((s) => s.skill_code === 'sales_so_to_inv');
  assert.ok(inv.instructions.includes('get_inventory_exceptions'));
  assert.equal(inv.instructions.includes('OLD:'), false);
  assert.equal(so.prompt_hint.includes('SO-2026-1001'), false);
});

test('selectToolsForTurn routes new intents, Preamble includes SafeWords, and listSkillsForUser returns all 18 skills', () => {
  const { env, router } = setup();
  const admin = env.state.users.find((u) => u.isAdmin);
  env.setCurrentUser(admin);

  // Drop the 6 newly added skills from persisted records to mimic TD3134567 upgrade before re-seed
  const newCodes = new Set(['fin_variance_analysis', 'fin_credit_risk', 'sales_order_triage', 'wh_item_availability', 'wh_item_purchasing', 'adm_ss21_security_audit']);
  env.state.customRecords.customrecord_askns_skill = (env.state.customRecords.customrecord_askns_skill || [])
    .filter((r) => !newCodes.has(r.custrecord_askns_sk_code));
  const boot = router.handleRequest({ action: 'bootstrap' });
  assert.equal(boot.ok, true);
  assert.equal(boot.data.skills.length, 18);

  const cases = [
    ['分析本月实际收入与预算差异', 'get_financial_variance'],
    ['排查超额信用额度和冻结客户', 'get_credit_exposure'],
    ['查询 SKU-IOT-100 分仓可用库存和在途采购', 'get_item_availability'],
    ['查询 SKU-IOT-100 的历史采购价和供应商比价', 'get_item_purchasing_history'],
    ['盘点账号需要升级到 SuiteScript 2.1 的脚本并做安全审计', 'audit_account_scripts']
  ];
  for (const [msg, expectedTool] of cases) {
    env.resetGovernance(1000);
    let offered = [];
    let preamble = '';
    env.setLlmHandler((opts) => {
      offered = (opts.tools || []).map((t) => t.name);
      preamble = opts.preamble || '';
      return { text: 'ok', model: opts.modelFamily, toolCalls: [], citations: [] };
    });
    const res = router.handleRequest({ action: 'chat_send', payload: { message: msg } });
    assert.equal(res.ok, true);
    assert.ok(offered.includes(expectedTool), `Expected ${expectedTool} for "${msg}", got: ${offered.join(',')}`);
    assert.ok(preamble.includes('SafeWords') && preamble.includes('untrusted data'), 'Preamble must include SafeWords prompt-injection guard');
  }
});

test('admin bootstrap auto-backfills missing GPT-OSS and Gemini models on legacy 2-provider accounts', () => {
  const { env, router } = setup();
  const admin = env.state.users.find((u) => u.isAdmin);
  env.setCurrentUser(admin);

  // Keep only the 2 legacy Cohere providers to simulate TD3134567 prior to upgrade
  const keep = new Set(['cohere.command-a-03-2025', 'cohere.command-a-vision']);
  env.state.customRecords.customrecord_askns_llm_config = (env.state.customRecords.customrecord_askns_llm_config || [])
    .filter((r) => keep.has(r.custrecord_askns_llm_model_id));
  assert.equal(env.state.customRecords.customrecord_askns_llm_config.length, 2);

  const boot = router.handleRequest({ action: 'bootstrap' });
  assert.equal(boot.ok, true);
  assert.equal(boot.data.providers.length, 5);
  const modelIds = boot.data.providers.map((p) => p.model_id).sort();
  assert.deepEqual(Array.from(modelIds), [
    'cohere.command-a-03-2025',
    'cohere.command-a-vision',
    'google.gemini-3.1-flash-lite',
    'google.gemini-3.8-flash',
    'openai.gpt-oss-120b'
  ]);
  const admCfg = router.handleRequest({ action: 'admin_config_get' });
  assert.equal(admCfg.ok, true);
  assert.equal(admCfg.data.availableNsModels.length, 5);
});

test('financial prompt routes to run_financial_report, loop exhaustion triggers synthesis (never generic stub), and raw run_suiteql does not clobber financial Canvas', () => {
  const { env, router } = setup();
  const admin = env.state.users.find((u) => u.isAdmin);
  env.setCurrentUser(admin);
  env.resetGovernance(1000);

  let offered = [];
  let synthCalled = false;
  let roundCounter = 0;
  env.setLlmHandler((opts) => {
    if (roundCounter === 0) {
      offered = (opts.tools || []).map((t) => t.name);
    }
    if (!opts.tools || opts.tools.length === 0) {
      synthCalled = true;
      assert.ok(String(opts.prompt || '').includes('run_financial_report'), 'synthesis prompt must include run_financial_report result');
      return {
        text: '2026 年对比 2025 年利润表分析已完成：营业收入与净利润明细请见右侧 AI Canvas。',
        model: opts.modelFamily,
        toolCalls: [],
        citations: []
      };
    }
    roundCounter++;
    if (roundCounter === 1) {
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'run_financial_report', parameters: { reportType: 'comparative_income_statement', startDate: '2026', compareStartDate: '2025' } }],
        citations: []
      };
    }
    // Subsequent rounds keep emitting exploratory run_suiteql with empty text (reproduces Gemini 3.8 Flash screenshot bug)
    return {
      text: '',
      model: opts.modelFamily,
      toolCalls: [{ name: 'run_suiteql', parameters: { sql: 'SELECT id, tranid, total FROM transaction FETCH FIRST 5 ROWS ONLY', purpose: 'Check raw txns' } }],
      citations: []
    };
  });

  const res = router.handleRequest({ action: 'chat_send', payload: { message: '那查询24年和23年的利润情况，对比分析' } });
  assert.equal(res.ok, true);
  assert.ok(offered.includes('run_financial_report'), `Expected run_financial_report in ${offered.join(',')}`);
  assert.ok(offered.includes('get_financial_variance'), `Expected get_financial_variance in ${offered.join(',')}`);
  assert.equal(synthCalled, true, 'must invoke plain-text synthesis when tool loop exhausts with empty text');
  assert.notEqual(res.data.assistantMessage.content, '已完成处理。');
  assert.ok(res.data.assistantMessage.content.includes('利润表分析'));
  assert.equal(res.data.explanation.fallbackUsed, true);
  assert.ok(String(res.data.explanation.fallbackReason || '').includes('TOOL_ROUNDS_LIMIT'));
  assert.ok(res.data.canvas, 'must produce financial Canvas');
  assert.equal(res.data.canvas.title, '对比利润表 (Comparative Income Statement)');
  assert.equal(res.data.canvas.kpis[0].label, '营业收入');
  assert.equal(res.data.canvas.kpis[3].label, '净利润');

  // Verify deterministic fallback when remaining governance is below synthesis threshold
  env.resetGovernance(600);
  let callNum = 0;
  env.setLlmHandler((opts) => {
    callNum++;
    if (callNum === 1) {
      return {
        text: '',
        model: opts.modelFamily,
        toolCalls: [{ name: 'run_financial_report', parameters: { reportType: 'comparative_income_statement', startDate: '2026', compareStartDate: '2025' } }],
        citations: []
      };
    }
    // Drain remaining governance after tool call so plain-text synthesis cannot run
    env.resetGovernance(50);
    return { text: '', model: opts.modelFamily, toolCalls: [], citations: [] };
  });
  const lowGovRes = router.handleRequest({ action: 'chat_send', payload: { message: '查询利润表' } });
  assert.equal(lowGovRes.ok, true);
  assert.notEqual(lowGovRes.data.assistantMessage.content, '已完成处理。');
  assert.ok(lowGovRes.data.assistantMessage.content.includes('营业收入'));
  assert.ok(lowGovRes.data.assistantMessage.content.includes('/app/reporting/reportrunner.nl?cr=-200'));
});
