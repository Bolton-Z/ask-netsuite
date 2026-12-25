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

test('initializeDefaults is idempotent and seeds N/llm Cohere profiles', () => {
  const { cfg } = makeCfg();
  cfg.initializeDefaults();
  const count1 = cfg.listProviders().length;
  cfg.initializeDefaults();
  const count2 = cfg.listProviders().length;
  assert.equal(count1, 2);
  assert.equal(count2, 2);
  assert.equal(cfg.getSettings().gov_floor, 200);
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
