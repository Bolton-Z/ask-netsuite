'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { URL } = require('node:url');
const { createAmdLoader } = require('./amd-loader');
const { createMockNsEnv } = require('./mock-ns-modules');
const { createMockLlmHandler } = require('./mock-llm-engine');

const ROOT = path.resolve(__dirname, '..');
const SS_BASE = path.join(ROOT, 'src', 'FileCabinet', 'SuiteScripts', 'AskNetSuite');
const WEB_DIR = path.join(SS_BASE, 'web');
const WORKER_PATH = path.join(__dirname, 'sync-https-worker.js');

function syncWebAssetsIntoMockFileCabinet(env) {
  const nf = env.modules['N/file'];
  const files = ['askns-app.html', 'askns-styles.css', 'askns-charts.js', 'askns-zip.js', 'askns-app.js'];
  for (const name of files) {
    const full = path.join(WEB_DIR, name);
    if (!fs.existsSync(full)) continue;
    const contents = fs.readFileSync(full, 'utf8');
    const virtualPath = `/SuiteScripts/AskNetSuite/web/${name}`;
    let existingId = null;
    for (const [id, rec] of env.state.files.entries()) {
      if (rec.path === virtualPath) { existingId = id; break; }
    }
    if (existingId) {
      env.state.files.set(existingId, Object.assign({}, env.state.files.get(existingId), { contents }));
    } else {
      nf.create({ name, path: virtualPath, contents }).save();
    }
  }
}

function unwrapHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (v && typeof v === 'object' && v._secure) out[k] = String(v._raw || '');
    else out[k] = String(v);
  }
  return out;
}

function isDemoExternalKey(headers, url) {
  if (process.env.ASKNS_MOCK_EXT === '1') return true;
  const auth = String(headers.Authorization || headers.authorization || headers['x-api-key'] || headers['x-goog-api-key'] || '');
  if (/sim_demo|sk-test|sk-mock|demo-key|test-key/i.test(auth)) return true;
  if (/sim_demo|sk-test|sk-mock|demo-key|test-key/i.test(String(url || ''))) return true;
  return false;
}

function createHttpsHandler() {
  return function handleHttps(method, opts) {
    const headers = unwrapHeaders(opts.headers);
    const url = String(opts.url || '');
    if (isDemoExternalKey(headers, url)) {
      if (/anthropic/i.test(url)) {
        return {
          code: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: 'claude-sonnet-4-20250514',
            content: [{ type: 'text', text: '[Simulator Mock Anthropic] External provider connection verified OK.' }],
            usage: { input_tokens: 18, output_tokens: 12 }
          })
        };
      }
      if (/generativelanguage\.googleapis\.com/i.test(url)) {
        return {
          code: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            candidates: [{ content: { parts: [{ text: '[Simulator Mock Gemini] External provider connection verified OK.' }] } }],
            usageMetadata: { promptTokenCount: 16, candidatesTokenCount: 11, totalTokenCount: 27 }
          })
        };
      }
      return {
        code: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'deepseek-chat',
          choices: [{ message: { role: 'assistant', content: '[Simulator Mock OpenAI-Compatible] External provider connection verified OK.' } }],
          usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 }
        })
      };
    }

    // Live outbound HTTP call via isolated Node fetch worker
    const res = spawnSync(process.execPath, [WORKER_PATH], {
      input: JSON.stringify({ method, url, headers, body: opts.body, timeoutMs: opts.timeout || 25000 }),
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024
    });
    if (res.error) {
      return { code: 502, headers: {}, body: JSON.stringify({ error: { message: res.error.message } }) };
    }
    try {
      return JSON.parse(res.stdout || '{}');
    } catch (_) {
      return { code: 502, headers: {}, body: JSON.stringify({ error: { message: 'Malformed worker output' } }) };
    }
  };
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { buf += c; });
    req.on('end', () => resolve(buf));
  });
}

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderSimulatorBar(env) {
  const u = env.state.currentUser;
  const opts = env.state.users.map((usr) =>
    `<option value="${usr.id}"${usr.id === u.id ? ' selected' : ''}>${escHtml(usr.name)} [${escHtml(usr.roleId)}]</option>`
  ).join('');
  return `<style>
.ns-sim-bar{height:44px;background:#161513;color:#FBF9F8;display:flex;align-items:center;justify-content:space-between;padding:0 14px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;gap:12px;border-bottom:2px solid #C74634;position:relative;z-index:5000;}
.ns-sim-left,.ns-sim-right{display:flex;align-items:center;gap:10px;}
.ns-sim-tag{background:#C74634;color:#fff;font-weight:700;padding:2px 8px;border-radius:999px;font-size:10.5px;letter-spacing:.04em;}
.ns-sim-bar select{background:#2B2825;color:#FBF9F8;border:1px solid #4F4943;border-radius:6px;padding:4px 8px;font-size:12px;}
.ns-sim-link{color:#E8DFD7;text-decoration:none;padding:4px 8px;border-radius:6px;border:1px solid #3D3833;}
.ns-sim-link:hover{background:#2B2825;color:#fff;}
</style>
<div class="ns-sim-bar">
  <div class="ns-sim-left">
    <span class="ns-sim-tag">LOCAL SANDBOX</span>
    <label for="sim-user-sel" style="color:#C9C1B9;">模拟角色:</label>
    <select id="sim-user-sel">${opts}</select>
    <span style="color:#9E958C;">Env: <strong>${escHtml(env.state.envType)}</strong> · Account: <code>TSTDRV_LOCAL_SIM</code></span>
  </div>
  <div class="ns-sim-right">
    <a class="ns-sim-link" href="/">工作台</a>
    <a class="ns-sim-link" href="/record-demo">经典单据页 (UE 抽屉)</a>
    <a class="ns-sim-link" href="/portlet-demo">首页 Portlet</a>
  </div>
</div>
<script>(function(){
var sel=document.getElementById("sim-user-sel");
if(!sel)return;
sel.addEventListener("change",function(){
  fetch("/sim/switch-user",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({userId:Number(sel.value)})})
    .then(function(){window.location.reload();});
});
})();</script>`;
}

function createSimulatorServer(options = {}) {
  const env = createMockNsEnv();
  env.setLlmHandler(createMockLlmHandler());
  env.setHttpsHandler(createHttpsHandler());
  syncWebAssetsIntoMockFileCabinet(env);

  const loader = createAmdLoader({ baseDir: SS_BASE, mocks: env.modules });
  const cfg = loader.load('core/config_service');
  const skills = loader.load('core/skill_manager');
  const kb = loader.load('core/kb_service');
  cfg.initializeDefaults(() => {
    const c = skills.seedSystemSkills();
    kb.seedDefaultKbDocs();
    return c;
  });

  const slWorkbench = loader.load('entrypoints/sl_askns_workbench');
  const slApi = loader.load('entrypoints/sl_askns_api');
  const rlApi = loader.load('entrypoints/rl_askns_api');
  const ptPortlet = loader.load('entrypoints/pt_askns_portlet');
  const ueDrawer = loader.load('entrypoints/ue_askns_drawer');

  function makeMockResponse() {
    const headers = { 'Content-Type': 'text/html; charset=utf-8' };
    let body = '';
    return {
      headers,
      get body() { return body; },
      setHeader: ({ name, value }) => { headers[name] = value; },
      write: (chunk) => { body += String(chunk || ''); }
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = parsed.pathname;
      const params = Object.fromEntries(parsed.searchParams.entries());

      if (pathname === '/favicon.ico') {
        res.writeHead(204); res.end(); return;
      }

      if (pathname === '/sim/state' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: true,
          currentUser: env.state.currentUser,
          users: env.state.users,
          envType: env.state.envType,
          aiUnitsRemaining: env.state.aiUnitsRemaining,
          counts: {
            sessions: (env.state.customRecords.customrecord_askns_session || []).length,
            pendingActions: (env.state.customRecords.customrecord_askns_pending_act || []).length,
            auditLogs: (env.state.customRecords.customrecord_askns_audit_log || []).length
          }
        }));
        return;
      }

      if (pathname === '/sim/switch-user' && req.method === 'POST') {
        const raw = await readJsonBody(req);
        const body = JSON.parse(raw || '{}');
        const user = env.state.users.find((u) => Number(u.id) === Number(body.userId) || u.roleId === body.roleId);
        if (!user) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'User not found' }));
          return;
        }
        env.setCurrentUser(user);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, currentUser: user }));
        return;
      }

      if (pathname === '/api') {
        env.resetGovernance(1000);
        const rawBody = req.method === 'POST' ? await readJsonBody(req) : '';
        const mockRes = makeMockResponse();
        slApi.onRequest({
          request: { method: req.method, body: rawBody, parameters: params },
          response: mockRes
        });
        res.writeHead(200, mockRes.headers);
        res.end(mockRes.body);
        return;
      }

      if (pathname === '/restlet') {
        env.resetGovernance(5000);
        let out;
        if (req.method === 'POST') {
          const rawBody = await readJsonBody(req);
          out = rlApi.post(rawBody);
        } else {
          out = rlApi.get(params);
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out));
        return;
      }

      if (pathname === '/workbench' || pathname === '/') {
        env.resetGovernance(1000);
        syncWebAssetsIntoMockFileCabinet(env);
        const mockRes = makeMockResponse();
        slWorkbench.onRequest({
          request: { method: 'GET', parameters: params },
          response: mockRes
        });
        let html = mockRes.body;
        if (pathname === '/' && params.mode !== 'drawer') {
          html = html
            .replace('<body>', '<body class="has-sim-bar">' + renderSimulatorBar(env));
        }
        res.writeHead(200, mockRes.headers);
        res.end(html);
        return;
      }

      if (pathname === '/portlet-demo') {
        env.resetGovernance(1000);
        const portlet = {};
        ptPortlet.render({ portlet });
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Ask NetSuite Portlet Demo</title></head>
<body style="margin:0;background:#F4F4F4;font-family:system-ui,sans-serif;">
${renderSimulatorBar(env)}
<div style="max-width:640px;margin:32px auto;background:#fff;border:1px solid #d9d9d9;border-radius:8px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,.06);">
  <div style="background:#3A4B5C;color:#fff;padding:8px 14px;font-weight:700;font-size:13px;">${escHtml(portlet.title || 'Ask NetSuite')}</div>
  <div style="padding:14px;">${portlet.html || ''}</div>
</div></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (pathname === '/record-demo') {
        env.resetGovernance(1000);
        const recType = String(params.rectype || 'salesorder').toLowerCase();
        const recId = Number(params.recid || 1001);
        const tx = env.state.tables.transaction.find((t) => Number(t.id) === recId) || env.state.tables.transaction.find((t) => t.id === 1001);
        const addedFields = [];
        ueDrawer.beforeLoad({
          type: 'view',
          UserEventType: { VIEW: 'view', EDIT: 'edit', CREATE: 'create' },
          newRecord: {
            type: tx ? tx.recordtype : recType,
            id: tx ? tx.id : recId,
            getValue: ({ fieldId }) => (tx ? tx[fieldId] : ''),
            getText: ({ fieldId }) => (fieldId === 'entity' && tx ? tx.entityname : '')
          },
          form: {
            addField: (f) => {
              const obj = { ...f, defaultValue: '' };
              addedFields.push(obj);
              return obj;
            }
          }
        });
        const injected = addedFields.map((f) => f.defaultValue).join('\n');
        const itemsHtml = ((tx && tx.items) || []).map((it, idx) =>
          `<tr><td>${idx + 1}</td><td>${escHtml(it.itemname)}</td><td>${it.quantity}</td><td>${it.rate}</td><td>${it.amount}</td></tr>`
        ).join('');
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Sales Order ${escHtml(tx ? tx.tranid : recId)} - NetSuite Classic Simulator</title>
<style>
body{margin:0;background:#F3F3F3;color:#262626;font-family:system-ui,-apple-system,sans-serif;font-size:13px;}
.ns-classic-nav{background:#3A4B5C;color:#fff;padding:10px 20px;display:flex;align-items:center;gap:20px;font-size:12.5px;}
.ns-classic-wrap{max-width:1100px;margin:18px auto;padding:0 18px;}
.ns-classic-hd{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;}
.ns-classic-badge{background:#E8F1F8;color:#1D4F7A;padding:3px 9px;border-radius:4px;font-weight:700;font-size:12px;}
.ns-classic-card{background:#fff;border:1px solid #D5D5D5;border-radius:6px;padding:16px 20px;margin-bottom:14px;}
.ns-classic-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px 24px;}
.ns-classic-lbl{font-size:11px;color:#6E6E6E;text-transform:uppercase;}
.ns-classic-val{font-weight:600;margin-top:2px;}
table{width:100%;border-collapse:collapse;margin-top:8px;}
th,td{padding:8px 10px;border-bottom:1px solid #E6E6E6;text-align:left;}
th{background:#EFEFEF;font-size:12px;}
</style></head><body>
${renderSimulatorBar(env)}
<div class="ns-classic-nav"><strong>NetSuite Classic UI (Simulator)</strong><span>Transactions</span><span>Customers</span><span>Reports</span><span>Customization</span></div>
<div class="ns-classic-wrap">
  <div class="ns-classic-hd">
    <div><div style="font-size:11px;color:#666;">Sales Order</div><h1 style="margin:2px 0;font-size:20px;">${escHtml(tx ? tx.tranid : 'SO-2026-1001')} &nbsp;<span class="ns-classic-badge">${escHtml(tx ? tx.status : 'Pending Fulfillment')}</span></h1></div>
    <div style="font-size:12px;color:#666;">按 <code>Ctrl/Cmd+Shift+K</code> 或点击右下角 <strong>Ask NetSuite</strong> 呼出侧滑抽屉</div>
  </div>
  <div class="ns-classic-card">
    <div class="ns-classic-grid">
      <div><div class="ns-classic-lbl">Customer</div><div class="ns-classic-val">${escHtml(tx ? tx.entityname : '—')}</div></div>
      <div><div class="ns-classic-lbl">Date</div><div class="ns-classic-val">${escHtml(tx ? tx.trandate : '—')}</div></div>
      <div><div class="ns-classic-lbl">Total (${escHtml(tx ? tx.currency : 'CNY')})</div><div class="ns-classic-val">${tx ? Number(tx.total).toLocaleString('en-US') : '0'}</div></div>
      <div><div class="ns-classic-lbl">Posting Period</div><div class="ns-classic-val">${escHtml(tx ? tx.postingperiod : '—')}</div></div>
      <div><div class="ns-classic-lbl">Internal ID</div><div class="ns-classic-val">${escHtml(tx ? tx.id : recId)}</div></div>
      <div><div class="ns-classic-lbl">Memo</div><div class="ns-classic-val">${escHtml(tx ? tx.memo : '—')}</div></div>
    </div>
  </div>
  <div class="ns-classic-card">
    <strong>Items</strong>
    <table><thead><tr><th>#</th><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>${itemsHtml}</tbody></table>
  </div>
</div>
${injected || '<div style="position:fixed;right:22px;bottom:22px;background:#fff;border:1px solid #C74634;padding:8px 12px;border-radius:8px;font-size:12px;color:#C74634;">当前角色未授权，UE 抽屉已按 Fail-Closed 跳过注入。</div>'}
</body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  });

  const port = options.port !== undefined ? options.port : Number(process.env.PORT || 3456);
  return {
    server,
    env,
    start: () => new Promise((resolve) => {
      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        resolve({ port: addr.port, url: `http://127.0.0.1:${addr.port}` });
      });
    }),
    stop: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

if (require.main === module) {
  const sim = createSimulatorServer();
  sim.start().then(({ url }) => {
    console.log(`Ask NetSuite Local Sandbox Simulator running at ${url}`);
    console.log(`  - Workbench:     ${url}/`);
    console.log(`  - Record Drawer: ${url}/record-demo`);
    console.log(`  - Portlet Demo:  ${url}/portlet-demo`);
  });
}

module.exports = { createSimulatorServer };
