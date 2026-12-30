'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAmdLoader } = require('../simulator/amd-loader');
const { createMockNsEnv } = require('../simulator/mock-ns-modules');

const baseDir = path.resolve(__dirname, '../src/FileCabinet/SuiteScripts/AskNetSuite');

function makeCfg(accountId = 'TSTDRV_LOCAL_SIM') {
  const env = createMockNsEnv();
  env.modules['N/runtime'].accountId = accountId;
  const loader = createAmdLoader({ baseDir, mocks: env.modules });
  return { env, cfg: loader.load('core/config_service'), i18n: loader.load('core/i18n') };
}

test('initializeDefaults is idempotent and seeds all 5 official N/llm models', () => {
  const { cfg } = makeCfg();
  cfg.initializeDefaults();
  const list1 = cfg.listProviders();
  cfg.initializeDefaults();
  const list2 = cfg.listProviders();
  assert.equal(list1.length, 5);
  assert.equal(list2.length, 5);
  const modelIds = list1.map((p) => p.model_id).sort();
  assert.deepEqual(Array.from(modelIds), [
    'cohere.command-a-03-2025',
    'cohere.command-a-vision',
    'google.gemini-3.1-flash-lite',
    'google.gemini-3.8-flash',
    'openai.gpt-oss-120b'
  ]);
  const vision = list1.find((p) => p.model_id === 'cohere.command-a-vision');
  assert.equal(vision.supports_tools, false);
  assert.equal(vision.supports_vision, true);
  assert.equal(cfg.getSettings().gov_floor, 200);
});

test('ensureBuiltinNsProviders backfills missing models without recreating disabled ones', () => {
  const { cfg } = makeCfg();
  const admin = { isAdmin: true, role: 3 };
  cfg.saveProvider({
    name: 'Legacy Cohere',
    provider_type: 'NS_LLM',
    model_id: 'cohere.command-a-03-2025',
    supports_tools: true,
    supports_rag: true,
    is_active: true
  }, admin);
  const disabledGpt = cfg.saveProvider({
    name: 'Disabled GPT-OSS',
    provider_type: 'NS_LLM',
    model_id: 'openai.gpt-oss-120b',
    supports_tools: true,
    is_active: false
  }, admin);

  const synced1 = cfg.ensureBuiltinNsProviders();
  assert.equal(synced1.createdCount, 3);
  assert.equal(synced1.providers.length, 5);
  const gptAfter = synced1.providers.find((p) => String(p.id) === String(disabledGpt.id));
  assert.equal(gptAfter.is_active, false, 'Disabled built-in model must stay disabled');

  const synced2 = cfg.ensureBuiltinNsProviders();
  assert.equal(synced2.createdCount, 0);
  assert.equal(synced2.providers.length, 5);
});

test('SSRF and HTTPS URL validation rejects http:// and private/loopback IPs outside simulator', () => {
  const { cfg } = makeCfg('1234567_PROD');
  assert.equal(cfg.validateExternalUrl('http://api.deepseek.com/v1', false).ok, false);
  assert.equal(cfg.validateExternalUrl('https://127.0.0.1/v1', false).ok, false);
  assert.equal(cfg.validateExternalUrl('https://localhost:8080/v1', false).ok, false);
  assert.equal(cfg.validateExternalUrl('https://10.0.0.5/v1', false).ok, false);
  assert.equal(cfg.validateExternalUrl('https://192.168.1.10/v1', false).ok, false);
  assert.equal(cfg.validateExternalUrl('https://169.254.169.254/latest', false).ok, false);
  assert.equal(cfg.validateExternalUrl('https://api.deepseek.com/v1', false).ok, true);
});

test('production rejects raw api_key and requires custsecret_*, simulator masks saved raw key', () => {
  const prod = makeCfg('9999999_PROD');
  const admin = { isAdmin: true, role: 3 };
  assert.throws(() => prod.cfg.saveProvider({
    name: 'DeepSeek',
    provider_type: 'OPENAI_COMPATIBLE',
    base_url: 'https://api.deepseek.com/v1',
    model_id: 'deepseek-chat',
    api_key: 'sk-secret123456789'
  }, admin), (e) => e.code === 'RAW_KEY_NOT_ALLOWED');

  assert.throws(() => prod.cfg.saveProvider({
    name: 'DeepSeek',
    provider_type: 'OPENAI_COMPATIBLE',
    base_url: 'https://api.deepseek.com/v1',
    model_id: 'deepseek-chat',
    secret_script_id: 'bad_id'
  }, admin), (e) => e.code === 'SECRET_ID_REQUIRED');

  const sim = makeCfg('TSTDRV_LOCAL_SIM');
  const saved = sim.cfg.saveProvider({
    name: 'DeepSeek Sim',
    provider_type: 'OPENAI_COMPATIBLE',
    base_url: 'https://api.deepseek.com/v1',
    model_id: 'deepseek-chat',
    api_key: 'sk-live1234567890abcd'
  }, admin);
  assert.equal(saved.hasKey, true);
  assert.equal(saved.maskedKey, 'sk-l****abcd');
  assert.equal(saved._simulatorRawApiKey, undefined);
  assert.equal(JSON.stringify(sim.cfg.listProviders()).includes('sk-live1234567890abcd'), false);
});

test('unconfigured non-admin role fails closed until allowed by readonly trial toggle', () => {
  const { cfg } = makeCfg();
  cfg.initializeDefaults();
  const guest = { id: 104, role: 1099, roleId: 'customrole_unconfigured', isAdmin: false };
  assert.equal(cfg.getEffectiveRolePolicy(guest).can_access, false);
  cfg.saveSettings({ allow_readonly_trial_all_roles: true }, { isAdmin: true, role: 3 });
  const pol = cfg.getEffectiveRolePolicy(guest);
  assert.equal(pol.can_access, true);
  assert.equal(pol.can_write_records, false);
});

test('rate limiting and 4000-char custom instructions cap enforced', () => {
  const { cfg } = makeCfg();
  assert.equal(cfg.checkRateLimit('u1', 2).allowed, true);
  assert.equal(cfg.checkRateLimit('u1', 2).allowed, true);
  assert.equal(cfg.checkRateLimit('u1', 2).allowed, false);
  assert.throws(() => cfg.saveUserPref('u1', 'r1', { custom_instructions: 'x'.repeat(4001) }), (e) => e.code === 'INSTRUCTIONS_TOO_LONG');
});
