'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAmdLoader } = require('../simulator/amd-loader');
const { createMockNsEnv } = require('../simulator/mock-ns-modules');
const { validateSdfProject } = require('../scripts/validate-sdf');

const rootDir = path.resolve(__dirname, '..');
const baseDir = path.join(rootDir, 'src/FileCabinet/SuiteScripts/AskNetSuite');

function setup() {
  const env = createMockNsEnv();
  // Seed minimal web assets in File Cabinet for Workbench Suitelet test
  const nf = env.modules['N/file'];
  nf.create({
    name: 'askns-app.html',
    path: '/SuiteScripts/AskNetSuite/web/askns-app.html',
    contents: '<!doctype html><html><head><style>/*__ASKNS_STYLES__*/</style></head><body><div id="app"></div><script>/*__ASKNS_BOOTSTRAP__*//*__ASKNS_CHARTS__*//*__ASKNS_ZIP__*//*__ASKNS_APP__*/</script></body></html>'
  }).save();
  nf.create({ name: 'askns-styles.css', path: '/SuiteScripts/AskNetSuite/web/askns-styles.css', contents: 'body{background:#FBF9F8;}' }).save();
  nf.create({ name: 'askns-charts.js', path: '/SuiteScripts/AskNetSuite/web/askns-charts.js', contents: 'window.AskNsCharts={};' }).save();
  nf.create({ name: 'askns-zip.js', path: '/SuiteScripts/AskNetSuite/web/askns-zip.js', contents: 'window.AskNsZip={};' }).save();
  nf.create({ name: 'askns-app.js', path: '/SuiteScripts/AskNetSuite/web/askns-app.js', contents: 'window.AskNsApp={};' }).save();

  const loader = createAmdLoader({ baseDir, mocks: env.modules });
  const cfg = loader.load('core/config_service');
  const skills = loader.load('core/skill_manager');
  const kb = loader.load('core/kb_service');
  cfg.initializeDefaults(() => {
    const c = skills.seedSystemSkills();
    kb.seedDefaultKbDocs();
    return c;
  });
  return { env, loader };
}

test('validate-sdf passes with all 10 custom record XMLs and 5 script XMLs', () => {
  const res = validateSdfProject(rootDir);
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.checkedObjects, 15);
});

test('every customrecord_askns_ and custrecord_askns_ ID used in JS exists in SDF XMLs', () => {
  const objDir = path.join(rootDir, 'src/Objects');
  const allXml = fs.readdirSync(objDir).filter((f) => f.endsWith('.xml'))
    .map((f) => fs.readFileSync(path.join(objDir, f), 'utf8')).join('\n');

  const ids = new Set();
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) {
        const text = fs.readFileSync(full, 'utf8');
        for (const m of text.matchAll(/\b(customrecord_askns_[a-z0-9_]+|custrecord_askns_[a-z0-9_]+)\b/g)) {
          ids.add(m[1]);
        }
      }
    }
  }
  walk(baseDir);

  const missing = [...ids].filter((id) => !allXml.includes(`scriptid="${id}"`));
  assert.deepEqual(missing, [], `Missing scriptids in SDF XMLs: ${missing.join(', ')}`);
});

test('all 5 entrypoints execute cleanly against mock NetSuite runtime', () => {
  const { env, loader } = setup();

  // 1. Workbench Suitelet
  const slWb = loader.load('entrypoints/sl_askns_workbench');
  let wbOut = '';
  const headers = {};
  slWb.onRequest({
    request: { parameters: { mode: 'drawer', rectype: 'salesorder', recid: '1001', tranid: 'SO-2026-1001' } },
    response: {
      setHeader: ({ name, value }) => { headers[name] = value; },
      write: (chunk) => { wbOut += chunk; }
    }
  });
  assert.ok(headers['Content-Type'].includes('text/html'));
  assert.ok(wbOut.includes('window.__ASKNS_CONFIG__'));
  assert.ok(wbOut.includes('SO-2026-1001'));
  assert.ok(wbOut.includes('#FBF9F8'));

  // 2. API Suitelet
  const slApi = loader.load('entrypoints/sl_askns_api');
  let apiOut = '';
  slApi.onRequest({
    request: { method: 'POST', body: JSON.stringify({ action: 'bootstrap' }) },
    response: { setHeader: () => {}, write: (c) => { apiOut += c; } }
  });
  const apiJson = JSON.parse(apiOut);
  assert.equal(apiJson.ok, true);
  assert.equal(apiJson.apiVersion, '1.0');
  assert.ok(apiJson.data.skills.length >= 3, 'Finance manager should receive FINANCE skills');

  // Switch to Administrator to verify full 12 system skills catalog
  const prevUser = env.state.currentUser;
  env.setCurrentUser(env.state.users.find((u) => u.isAdmin));
  let adminOut = '';
  slApi.onRequest({
    request: { method: 'POST', body: JSON.stringify({ action: 'bootstrap' }) },
    response: { setHeader: () => {}, write: (c) => { adminOut += c; } }
  });
  const adminJson = JSON.parse(adminOut);
  assert.ok(adminJson.data.skills.length >= 12, 'Admin should receive all 12 system skills');
  env.setCurrentUser(prevUser);

  // 3. RESTlet (Scheme B seam)
  const rlApi = loader.load('entrypoints/rl_askns_api');
  const rlGet = rlApi.get({ action: 'bootstrap' });
  assert.equal(rlGet.ok, true);
  const rlPost = rlApi.post({ action: 'session_list' });
  assert.equal(rlPost.ok, true);

  // 4. Portlet
  const pt = loader.load('entrypoints/pt_askns_portlet');
  const portlet = {};
  pt.render({ portlet });
  assert.equal(portlet.title, 'Ask NetSuite');
  assert.ok(portlet.html.includes('Ask NetSuite'));
  assert.ok(portlet.html.includes('name="prompt"'));
  assert.ok(portlet.html.includes('askns-fab-btn'), 'Portlet must inject floating launcher on Home Dashboard');
  assert.ok(portlet.html.includes('askns-drawer-frame'), 'Portlet must inject slide-over drawer iframe');
  assert.ok(portlet.html.includes('ASKNS_DRAWER_RESIZE'), 'Portlet must handle ASKNS_DRAWER_RESIZE');
  assert.ok(portlet.html.includes('canvas-expanded'), 'Portlet must style canvas-expanded drawer');
  assert.ok(portlet.html.includes('askns-drawer-resizer'), 'Portlet must inject left-edge drawer resizer');
  assert.ok(portlet.html.includes('askns-host-script'), 'Portlet must inject native host dock script');
  assert.ok(portlet.html.includes('onclick=\\"if(window.__ASKNS_TOGGLE_DRAWER__)'), 'FAB must use inline onclick handler');
  const scriptMatch = portlet.html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Portlet must include inline script');
  assert.equal(scriptMatch[1].includes('`'), false, 'Portlet inline script must contain zero template-literal backticks');

  // Verify hidden GET inputs preserve query params on portlet form submit
  const origResolve = env.modules['N/url'].resolveScript;
  env.modules['N/url'].resolveScript = () => '/app/site/hosting/scriptlet.nl?script=123&deploy=1';
  const portletWithQuery = {};
  pt.render({ portlet: portletWithQuery });
  env.modules['N/url'].resolveScript = origResolve;
  assert.ok(portletWithQuery.html.includes('action="/app/site/hosting/scriptlet.nl"'));
  assert.ok(portletWithQuery.html.includes('<input type="hidden" name="script" value="123" />'));
  assert.ok(portletWithQuery.html.includes('<input type="hidden" name="deploy" value="1" />'));

  // 5. User Event Drawer
  const ue = loader.load('entrypoints/ue_askns_drawer');
  const added = [];
  ue.beforeLoad({
    type: 'view',
    UserEventType: { VIEW: 'view', EDIT: 'edit', CREATE: 'create' },
    newRecord: {
      type: 'salesorder',
      id: 1001,
      getValue: ({ fieldId }) => (fieldId === 'tranid' ? 'SO-2026-1001' : ''),
      getText: () => '华东智能制造'
    },
    form: {
      addField: (opts) => {
        const f = { ...opts, defaultValue: '' };
        added.push(f);
        return f;
      }
    }
  });
  assert.equal(added.length, 1);
  assert.equal(added[0].id, 'custpage_askns_drawer');
  assert.ok(added[0].defaultValue.includes('askns-fab-btn'));
  assert.ok(added[0].defaultValue.includes('SO-2026-1001'));
  assert.ok(added[0].defaultValue.includes('ASKNS_DRAWER_RESIZE'), 'UE drawer must handle ASKNS_DRAWER_RESIZE');
  assert.ok(added[0].defaultValue.includes('canvas-expanded'), 'UE drawer must style canvas-expanded drawer');
  assert.ok(added[0].defaultValue.includes('askns-drawer-resizer'), 'UE drawer must inject left-edge drawer resizer');
  assert.ok(!added[0].defaultValue.includes('askns-drawer-hd'), 'UE drawer should not render redundant double header');

  // Customer record extracts companyname instead of empty entity text
  const addedCust = [];
  ue.beforeLoad({
    type: 'view',
    UserEventType: { VIEW: 'view', EDIT: 'edit', CREATE: 'create' },
    newRecord: {
      type: 'customer',
      id: 1037,
      getValue: ({ fieldId }) => (fieldId === 'companyname' ? 'ABC英语教学中心' : ''),
      getText: () => ''
    },
    form: {
      addField: (opts) => {
        const f = { ...opts, defaultValue: '' };
        addedCust.push(f);
        return f;
      }
    }
  });
  assert.equal(addedCust.length, 1);
  assert.ok(addedCust[0].defaultValue.includes('ABC英语教学中心'));

  // Newly added record types render even when saved settings contain legacy 8-type list
  const cfg = loader.load('core/config_service');
  const origGetSettings = cfg.getSettings;
  cfg.getSettings = () => Object.assign({}, origGetSettings(), {
    drawer_enabled: true,
    drawer_record_types: ['salesorder', 'purchaseorder', 'invoice', 'vendorbill', 'customer', 'vendor', 'item', 'journalentry']
  });
  for (const [rt, fld, val] of [['itemfulfillment', 'tranid', 'IF001'], ['estimate', 'tranid', 'EST001'], ['inventoryitem', 'displayname', 'Server X']]) {
    env.resetGovernance(1000);
    const out = [];
    ue.beforeLoad({
      type: 'view',
      UserEventType: { VIEW: 'view', EDIT: 'edit', CREATE: 'create' },
      newRecord: {
        type: rt,
        id: 2001,
        getValue: ({ fieldId }) => (fieldId === fld ? val : ''),
        getText: () => ''
      },
      form: {
        addField: (opts) => {
          const f = { ...opts, defaultValue: '' };
          out.push(f);
          return f;
        }
      }
    });
    assert.equal(out.length, 1, `UE drawer must render on ${rt} even with legacy 8-type list`);
    assert.ok(out[0].defaultValue.includes(val), `UE drawer title should include ${val} on ${rt}`);
  }
  cfg.getSettings = origGetSettings;

  // Unconfigured role should NOT inject drawer
  const guest = env.state.users.find((u) => u.roleId === 'customrole_unconfigured');
  env.setCurrentUser(guest);
  const addedGuest = [];
  ue.beforeLoad({
    type: 'view',
    newRecord: { type: 'salesorder', id: 1001, getValue: () => '' },
    form: { addField: (o) => { addedGuest.push(o); return o; } }
  });
  assert.equal(addedGuest.length, 0);
});

test('SDF script XMLs contain no public endpoints and no runasrole elevation', () => {
  const objDir = path.join(rootDir, 'src/Objects');
  const scriptXmls = fs.readdirSync(objDir).filter((f) => f.startsWith('customscript_'));
  assert.equal(scriptXmls.length, 5);
  for (const f of scriptXmls) {
    const content = fs.readFileSync(path.join(objDir, f), 'utf8');
    assert.ok(!content.includes('<ispublic>T</ispublic>'));
    assert.ok(!content.includes('<isonline>T</isonline>'));
    assert.ok(!content.includes('<runasrole>'));
  }
  const crXmls = fs.readdirSync(objDir).filter((f) => f.startsWith('customrecord_'));
  assert.equal(crXmls.length, 10);
  for (const f of crXmls) {
    const content = fs.readFileSync(path.join(objDir, f), 'utf8');
    assert.ok(content.includes('<accesstype>USEPERMISSIONLIST</accesstype>'), f);
  }
});
