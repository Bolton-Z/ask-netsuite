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
  const gw = loader.load('core/llm_gateway');
  cfg.initializeDefaults();
  return { env, cfg, gw };
}

test('NS_LLM mutual exclusion guard strips responseFormat and avoids sending documents alongside tools', () => {
  const { env, gw } = setup();
  let capturedOpts = null;
  env.setLlmHandler((opts) => {
    capturedOpts = opts;
    return { text: '{"ok":true}', model: opts.modelFamily, citations: [], toolCalls: [], usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
  });
  // With documents + tools: tools win, documents and responseFormat are omitted on N/llm
  const resWithTools = gw.generate({
    prompt: 'check',
    documents: [{ id: 'd1', data: 'policy text' }],
    tools: [{ name: 'run_suiteql', description: 'sql', parameters: [] }],
    responseFormat: { type: 'object', properties: {} }
  });
  assert.equal(capturedOpts.responseFormat, undefined);
  assert.equal(capturedOpts.documents, undefined);
  assert.ok(capturedOpts.tools.length === 1);
  assert.equal(resWithTools.text, '{"ok":true}');

  // With documents only: documents kept, responseFormat stripped
  gw.generate({
    prompt: 'policy lookup',
    documents: [{ id: 'd1', data: 'policy text' }],
    responseFormat: { type: 'object', properties: {} }
  });
  assert.equal(capturedOpts.responseFormat, undefined);
  assert.equal(capturedOpts.documents.length, 1);
});

test('NS_LLM preserves native chatHistory untouched and compacts toolResult outputs as JSON string', () => {
  const { env, gw } = setup();
  const sentinelMsg = { role: 'CHATBOT', text: '', _nativeToolCallId: 'tc_999' };
  let captured = null;
  env.setLlmHandler((opts) => {
    captured = opts;
    return { text: 'done', model: opts.modelFamily, citations: [], toolCalls: [] };
  });
  const res = gw.generate({
    chatHistory: [sentinelMsg],
    isNativeChatHistory: true,
    tools: [{ name: 'get_customer_360', description: 'cust', parameters: [{ name: 'keyword', description: 'kw', type: 'STRING', required: true }] }],
    toolResults: [{ name: 'get_customer_360', rawCall: { name: 'get_customer_360', parameters: { keyword: '星辰' } }, outputs: [{ ok: true, rows: [{ id: 501 }], csvPreview: 'drop_me' }] }]
  });
  assert.equal(res.text, 'done');
  assert.strictEqual(captured.chatHistory[0], sentinelMsg);
  assert.equal(captured.prompt, undefined);
  assert.equal(typeof captured.toolResults[0].outputs[0].result, 'string');
  const parsed = JSON.parse(captured.toolResults[0].outputs[0].result);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.csvPreview, undefined);
});

test('two-step Vision routes image through COHERE_COMMAND_VISION then injects text into Command A', () => {
  const { env, gw } = setup();
  const modelsCalled = [];
  env.setLlmHandler((opts) => {
    modelsCalled.push(opts.modelFamily);
    if (opts.image) {
      return { text: '发票金额 ¥12,500，供应商 精密电子', model: opts.modelFamily, citations: [], toolCalls: [] };
    }
    assert.ok(opts.prompt.includes('12,500'));
    return { text: '已解析图片并核对订单。', model: opts.modelFamily, citations: [], toolCalls: [] };
  });
  const fakeImg = env.modules['N/file'].create({ name: 'receipt.png', fileType: 'PNGIMAGE', contents: 'imgbytes' });
  const res = gw.generate({ prompt: '核对这张单据', imageFile: fakeImg });
  assert.deepEqual(modelsCalled, ['cohere.command-a-vision', 'cohere.command-a-03-2025']);
  assert.equal(res.visionNote.model, 'cohere.command-a-vision');
});

test('falls back to configured external provider when N/llm hits MAXIMUM_PARALLEL_REQUESTS_LIMIT_EXCEEDED', () => {
  const { env, cfg, gw } = setup();
  const admin = { isAdmin: true, role: 3 };
  const extProv = cfg.saveProvider({
    name: 'DeepSeek Fallback',
    provider_type: 'OPENAI_COMPATIBLE',
    base_url: 'https://api.deepseek.com/v1',
    model_id: 'deepseek-chat',
    api_key: 'sk-testfallback123456'
  }, admin);
  cfg.saveSettings({ fallback_provider: extProv.id }, admin);
  env.setForceParallelError(true);
  env.setHttpsHandler((method, opts) => {
    assert.equal(method, 'POST');
    assert.ok(opts.headers.Authorization.includes('Bearer sk-testfallback123456'));
    return {
      code: 200,
      body: JSON.stringify({
        model: 'deepseek-chat',
        choices: [{ message: { content: 'fallback ok' } }],
        usage: { prompt_tokens: 15, completion_tokens: 3, total_tokens: 18 }
      })
    };
  });
  const res = gw.generate({ prompt: 'hello fallback' });
  assert.equal(res.text, 'fallback ok');
  assert.equal(res.fallbackUsed, true);
});

test('external adapters normalize Anthropic and Gemini responses', () => {
  const { env, cfg, gw } = setup();
  const admin = { isAdmin: true, role: 3 };
  const claude = cfg.saveProvider({
    name: 'Claude',
    provider_type: 'ANTHROPIC',
    base_url: 'https://api.anthropic.com',
    model_id: 'claude-sonnet-4-20250514',
    api_key: 'sk-ant-test123456'
  }, admin);
  env.setHttpsHandler((m, opts) => {
    if (opts.url.includes('anthropic')) {
      return { code: 200, body: JSON.stringify({ model: 'claude-sonnet-4', content: [{ type: 'text', text: 'claude reply' }, { type: 'tool_use', id: 't1', name: 'discover_schema', input: { topic: 'ar' } }], usage: { input_tokens: 20, output_tokens: 10 } }) };
    }
    return { code: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'gemini reply' }, { functionCall: { name: 'run_suiteql', args: { sql: 'SELECT 1' } } }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }) };
  });
  const cRes = gw.generate({ providerId: claude.id, prompt: 'test', tools: [{ name: 'discover_schema', description: 'd', parameters: [] }] });
  assert.equal(cRes.text, 'claude reply');
  assert.equal(cRes.toolCalls[0].name, 'discover_schema');

  const gemini = cfg.saveProvider({
    name: 'Gemini',
    provider_type: 'GEMINI',
    base_url: 'https://generativelanguage.googleapis.com',
    model_id: 'gemini-2.5-flash',
    api_key: 'AIzaTestKey123456'
  }, admin);
  const gRes = gw.generate({ providerId: gemini.id, prompt: 'test' });
  assert.equal(gRes.text, 'gemini reply');
  assert.equal(gRes.toolCalls[0].name, 'run_suiteql');
});

test('testConnection verifies provider connectivity', () => {
  const { env, gw } = setup();
  env.setHttpsHandler(() => ({ code: 200, body: JSON.stringify({ model: 'qwen-plus', choices: [{ message: { content: 'OK' } }] }) }));
  const res = gw.testConnection({
    provider_type: 'OPENAI_COMPATIBLE',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model_id: 'qwen-plus',
    api_key: 'sk-qwen1234567890'
  });
  assert.equal(res.ok, true);
  assert.equal(res.model, 'qwen-plus');
});

test('getAvailableNsModels discovers all 5 models without *_LATEST duplicates, handles partial and future enums', () => {
  const { gw } = setup();
  const all = gw.getAvailableNsModels();
  assert.equal(all.length, 5);
  assert.deepEqual(Array.from(all.map((m) => m.model_id)), [
    'cohere.command-a-03-2025',
    'openai.gpt-oss-120b',
    'google.gemini-3.8-flash',
    'google.gemini-3.1-flash-lite',
    'cohere.command-a-vision'
  ]);

  // Future model added to llm.ModelFamily
  const envFuture = createMockNsEnv();
  envFuture.modules['N/llm'].ModelFamily.META_LLAMA_4 = 'meta.llama-4-maverick';
  envFuture.modules['N/llm'].ModelFamily.META_LLAMA_4_LATEST = 'meta.llama-4-maverick';
  const loaderFuture = createAmdLoader({ baseDir, mocks: envFuture.modules });
  const gwFuture = loaderFuture.load('core/llm_gateway');
  const futureList = gwFuture.getAvailableNsModels();
  assert.equal(futureList.length, 6);
  assert.ok(futureList.some((m) => m.model_id === 'meta.llama-4-maverick' && m.supports_tools === true));
  assert.equal(gwFuture.resolveNsModelFamily('meta.llama-4-maverick'), 'meta.llama-4-maverick');

  // Partial enum on an older NetSuite account
  const envOld = createMockNsEnv();
  envOld.modules['N/llm'].ModelFamily = {
    COHERE_COMMAND: 'cohere.command-a-03-2025',
    COHERE_COMMAND_LATEST: 'cohere.command-a-03-2025',
    COHERE_COMMAND_VISION: 'cohere.command-a-vision'
  };
  const loaderOld = createAmdLoader({ baseDir, mocks: envOld.modules });
  const gwOld = loaderOld.load('core/llm_gateway');
  const oldList = gwOld.getAvailableNsModels();
  assert.deepEqual(Array.from(oldList.map((m) => m.model_id)), ['cohere.command-a-03-2025', 'cohere.command-a-vision']);
});

test('GPT-OSS passes reasoningEffort, strips documents, clamps maxTokens, and uses LOW effort in testConnection', () => {
  const { env, cfg, gw } = setup();
  const gptProv = cfg.listProviders().find((p) => p.model_id === 'openai.gpt-oss-120b');
  assert.ok(gptProv);
  let captured = null;
  env.setLlmHandler((opts) => {
    captured = opts;
    return { text: 'OK', model: opts.modelFamily, citations: [], toolCalls: [] };
  });

  gw.generate({
    providerId: gptProv.id,
    prompt: 'Complex analysis',
    effort: 'HIGH',
    maxTokens: 20000,
    temperature: 1.5,
    documents: [{ id: 'd1', data: 'should strip' }],
    tools: [{ name: 'run_suiteql', description: 'sql', parameters: [] }]
  });
  assert.equal(captured.modelFamily, 'openai.gpt-oss-120b');
  assert.equal(captured.modelParameters.reasoningEffort, 'HIGH');
  assert.equal(captured.modelParameters.maxTokens, 16000);
  assert.equal(captured.modelParameters.temperature, 1.5);
  assert.equal(captured.documents, undefined);

  const testRes = gw.testConnection(gptProv);
  assert.equal(testRes.ok, true);
  assert.equal(captured.modelParameters.reasoningEffort, 'LOW');
  assert.equal(captured.modelParameters.maxTokens, 64);
});

test('Gemini Flash and Flash Lite omit reasoningEffort and documents and clamp maxTokens to 4000', () => {
  const { env, cfg, gw } = setup();
  let captured = null;
  env.setLlmHandler((opts) => {
    captured = opts;
    return { text: 'gemini ok', model: opts.modelFamily, citations: [], toolCalls: [] };
  });
  for (const modelId of ['google.gemini-3.8-flash', 'google.gemini-3.1-flash-lite']) {
    const prov = cfg.listProviders().find((p) => p.model_id === modelId);
    assert.ok(prov);
    const res = gw.generate({
      providerId: prov.id,
      prompt: 'Quick query',
      effort: 'HIGH',
      maxTokens: 9000,
      documents: [{ id: 'd1', data: 'strip me' }]
    });
    assert.equal(res.text, 'gemini ok');
    assert.equal(captured.modelFamily, modelId);
    assert.equal(captured.modelParameters.reasoningEffort, undefined);
    assert.equal(captured.modelParameters.maxTokens, 4000);
    assert.equal(captured.documents, undefined);
  }
});

test('direct COHERE_COMMAND_VISION runs single-step image call and strips tools', () => {
  const { env, cfg, gw } = setup();
  const visProv = cfg.listProviders().find((p) => p.model_id === 'cohere.command-a-vision');
  assert.ok(visProv);
  let calls = 0;
  let captured = null;
  env.setLlmHandler((opts) => {
    calls++;
    captured = opts;
    return { text: '识图完成', model: opts.modelFamily, citations: [], toolCalls: [] };
  });
  const fakeImg = env.modules['N/file'].create({ name: 'inv.png', fileType: 'PNGIMAGE', contents: 'imgbytes' });
  const res = gw.generate({
    providerId: visProv.id,
    prompt: '识别单据',
    imageFile: fakeImg,
    tools: [{ name: 'run_suiteql', description: 'sql', parameters: [] }]
  });
  assert.equal(calls, 1, 'Selecting Vision directly must not trigger two-step duplicate Vision call');
  assert.equal(res.text, '识图完成');
  assert.equal(res.visionNote, null);
  assert.equal(captured.modelFamily, 'cohere.command-a-vision');
  assert.equal(captured.tools, undefined);
});
