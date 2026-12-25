'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAmdLoader } = require('../simulator/amd-loader');
const { createMockNsEnv } = require('../simulator/mock-ns-modules');
const { validateSdfProject } = require('../scripts/validate-sdf');

test('validate-sdf passes on base ACP manifest and deploy.xml', () => {
  const res = validateSdfProject(path.resolve(__dirname, '..'));
  assert.equal(res.ok, true, res.errors.join('\n'));
});

test('mock N/llm and N/https deduct accurate NetSuite governance units', () => {
  const env = createMockNsEnv();
  env.resetGovernance(1000);
  env.modules['N/llm'].generateText({ prompt: 'hi' });
  assert.equal(env.getGovernanceRemaining(), 900);
  env.modules['N/llm'].embed({ inputs: ['hello'] });
  assert.equal(env.getGovernanceRemaining(), 850);
  env.modules['N/llm'].reRank({ prompt: 'hello', documents: ['hello world'] });
  assert.equal(env.getGovernanceRemaining(), 800);
  env.setHttpsHandler(() => ({ code: 200, body: '{}' }));
  env.modules['N/https'].post({ url: 'https://example.com', body: '{}' });
  assert.equal(env.getGovernanceRemaining(), 790);
});

test('mock N/record rejects standalone itemfulfillment create and allows salesorder transform', () => {
  const env = createMockNsEnv();
  const record = env.modules['N/record'];
  assert.throws(() => record.create({ type: 'itemfulfillment' }), /transform/i);
  const ff = record.transform({ fromType: 'salesorder', fromId: 1001, toType: 'itemfulfillment' });
  const id = ff.save();
  assert.ok(id);
});

test('mock N/query runs SuiteQL against seeded ERP data', () => {
  const env = createMockNsEnv();
  const rows = env.modules['N/query'].runSuiteQL({
    query: "SELECT tranid, entityname, amountremaining, days_overdue FROM transaction WHERE type = 'CustInvc' AND status = 'Open' ORDER BY days_overdue DESC FETCH FIRST 3 ROWS ONLY"
  }).asMappedResults();
  assert.equal(rows.length, 3);
  assert.equal(rows[0].tranid, 'INV-2026-088');
  assert.equal(rows[0].days_overdue, 94);
});

test('amd-loader rejects UMD-wrapped module lacking top-level define()', () => {
  const loader = createAmdLoader({ baseDir: __dirname, mocks: {} });
  assert.equal(loader.hasTopLevelDefine('/**\n * @NApiVersion 2.1\n */\ndefine(["N/log"], (log) => ({}));'), true);
  assert.equal(loader.hasTopLevelDefine('(function(){ if (typeof define === "function") define([], () => ({})); })();'), false);
});
