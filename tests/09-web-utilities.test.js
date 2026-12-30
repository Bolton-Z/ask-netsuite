'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { validateSdfProject } = require('../scripts/validate-sdf');

const rootDir = path.resolve(__dirname, '..');
const webDir = path.join(rootDir, 'src/FileCabinet/SuiteScripts/AskNetSuite/web');

test('askns-zip produces valid CRC32, PK headers, EOCD, and UTF-8 Chinese filenames', () => {
  const zip = require(path.join(webDir, 'askns-zip.js'));
  // Standard IEEE CRC32 vector
  assert.equal(zip.crc32('123456789'), 0xCBF43926);

  const bytes = zip.createZipBytes([
    { path: 'manifest.xml', content: '<manifest/>' },
    { path: 'Objects/中文说明.txt', content: '测试 SDF 变更包内容' }
  ]);
  assert.ok(bytes instanceof Uint8Array);
  // Local file header PK\x03\x04
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4B);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);
  // End of Central Directory PK\x05\x06 (last 22 bytes)
  const eocdOffset = bytes.length - 22;
  assert.equal(bytes[eocdOffset], 0x50);
  assert.equal(bytes[eocdOffset + 1], 0x4B);
  assert.equal(bytes[eocdOffset + 2], 0x05);
  assert.equal(bytes[eocdOffset + 3], 0x06);
  // Entry count = 2
  assert.equal(bytes[eocdOffset + 8], 2);
  // UTF-8 filename preserved in archive bytes
  const buf = Buffer.from(bytes);
  assert.ok(buf.includes(Buffer.from('Objects/中文说明.txt', 'utf8')));
});

test('askns-charts renders bar, line, and pie SVGs in light and dark themes and escapes XSS payloads', () => {
  const charts = require(path.join(webDir, 'askns-charts.js'));
  const xss = '<script>alert(1)</script>';
  for (const type of ['bar', 'line', 'pie']) {
    const lightSvg = charts.renderChart({
      type,
      title: `Chart ${xss}`,
      labels: [xss, '客户B', '客户C'],
      values: [12000, 8500, 4200],
      unit: 'CNY'
    });
    assert.ok(lightSvg.startsWith('<svg '), `${type} should start with <svg`);
    assert.ok(lightSvg.endsWith('</svg>'), `${type} should end with </svg>`);
    assert.ok(!lightSvg.includes('<script>'), `${type} must escape <script>`);
    assert.ok(lightSvg.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(lightSvg.includes('#161513'), `${type} light theme title color`);
    if (type === 'pie') assert.ok(lightSvg.includes('#FFFFFF'), 'pie light theme hole/stroke color');

    const darkSvg = charts.renderChart({
      type,
      title: `Chart ${xss}`,
      labels: [xss, '客户B', '客户C'],
      values: [12000, 8500, 4200],
      unit: 'CNY'
    }, { theme: 'dark' });
    assert.ok(darkSvg.startsWith('<svg '), `${type} dark should start with <svg`);
    assert.ok(!darkSvg.includes('<script>'), `${type} dark must escape <script>`);
    assert.ok(darkSvg.includes('#F4F8FA'), `${type} dark theme title color`);
    if (type === 'pie') assert.ok(darkSvg.includes('#0E202B'), 'pie dark theme hole/stroke color');
  }
});

test('askns-styles.css applies Dark Redwood theme globally across Workbench and drawer Canvas', () => {
  const fs = require('node:fs');
  const css = fs.readFileSync(path.join(webDir, 'askns-styles.css'), 'utf8');
  const htmlBodyMatch = css.match(/html,\s*body\s*\{([^}]*)\}/);
  assert.ok(htmlBodyMatch && htmlBodyMatch[1].includes('color-scheme: dark;'), 'html, body must use color-scheme: dark');
  const match = css.match(/body\.mode-drawer\s+\.ns-canvas-pane\s*\{([^}]*)\}/);
  assert.ok(match, 'body.mode-drawer .ns-canvas-pane rule must exist');
  assert.ok(match[1].includes('color-scheme: dark;'), 'drawer Canvas must use color-scheme: dark');
  assert.ok(!match[1].includes('color-scheme: light'), 'drawer Canvas must not force color-scheme: light');
  const nonPrintCss = css.split('@media print')[0];
  assert.equal(nonPrintCss.includes('#FBF9F8'), false, 'Workbench CSS must not retain light beige #FBF9F8');
  assert.equal(nonPrintCss.includes('#FAF7F4'), false, 'Workbench CSS must not retain light beige #FAF7F4');
  assert.equal(nonPrintCss.includes('body.mode-drawer .ns-action-card,\nbody.mode-drawer .ns-sdf-card { color: #161513; }'), false, 'Must not force dark text on action/SDF cards');
});

test('web JS files pass node --check syntax validation', () => {
  for (const f of ['askns-charts.js', 'askns-zip.js', 'askns-app.js']) {
    execFileSync(process.execPath, ['--check', path.join(webDir, f)]);
  }
});

test('validate-sdf confirms zero external CDN URLs in web/', () => {
  const res = validateSdfProject(rootDir);
  assert.equal(res.ok, true, res.errors.join('; '));
});

test('askns-app.js renders traceable relative NetSuite links in Canvas tables without external URLs', () => {
  const fs = require('node:fs');
  const appJs = fs.readFileSync(path.join(webDir, 'askns-app.js'), 'utf8');
  assert.ok(appJs.includes('function resolveCanvasRowLink('));
  assert.ok(appJs.includes('/app/accounting/transactions/salesord.nl'));
  assert.ok(appJs.includes('/app/accounting/transactions/custinvc.nl'));
  assert.ok(appJs.includes('/app/common/entity/custjob.nl'));
  assert.ok(appJs.includes('/app/common/item/item.nl'));
  assert.ok(appJs.includes('/app/common/scripting/script.nl'));
  assert.ok(appJs.includes('class="ns-row-link"'));
  const start = appJs.indexOf('function resolveCanvasRowLink(');
  const end = appJs.indexOf('let tableHtml =', start);
  const helperBody = appJs.slice(start, end);
  assert.ok(helperBody.length > 100);
  assert.equal(/https?:\/\//i.test(helperBody), false, 'resolveCanvasRowLink must use relative paths only (no http(s) URLs)');
});

test('CSS and JS implement draggable splitter, Ask Oracle side-by-side drawer split, and button contrast fix', () => {
  const fs = require('node:fs');
  const css = fs.readFileSync(path.join(webDir, 'askns-styles.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(webDir, 'askns-app.js'), 'utf8');

  assert.ok(css.includes('.ns-splitter'), 'CSS must define .ns-splitter');
  assert.ok(css.includes('--canvas-width'), 'CSS must use --canvas-width variable');
  assert.ok(css.includes('--drawer-chat-width'), 'CSS must use --drawer-chat-width variable');
  assert.ok(css.includes('body.mode-drawer .ns-shell.canvas-open'), 'CSS must define side-by-side drawer canvas grid');
  assert.ok(css.includes('body:not(.mode-drawer)'), 'CSS must isolate desktop media queries from expanded drawer');
  const newBtnMatch = css.match(/\.ns-btn-new\s*\{([^}]*)\}/);
  assert.ok(newBtnMatch && newBtnMatch[1].includes('var(--accent)'), '.ns-btn-new must use var(--accent) background');
  assert.ok(!newBtnMatch[1].includes('var(--ink)'), '.ns-btn-new must not use white var(--ink) background');

  assert.ok(appJs.includes('id="ns-canvas-splitter"'), 'askns-app.js must render #ns-canvas-splitter');
  assert.ok(appJs.includes('ASKNS_DRAWER_RESIZE'), 'askns-app.js must emit ASKNS_DRAWER_RESIZE');
  assert.ok(appJs.includes('function syncHostDrawerCanvas('), 'askns-app.js must define syncHostDrawerCanvas');
  assert.ok(appJs.includes('toggle-canvas-wide'), 'askns-app.js must support toggle-canvas-wide action');

  assert.ok(css.includes('grid-template-rows: minmax(0, 1fr);'), '.ns-shell must bound grid row height');
  const bodyChildMatch = css.match(/\.ns-canvas-body\s*>\s*\*\s*\{([^}]*)\}/);
  assert.ok(bodyChildMatch && bodyChildMatch[1].includes('flex-shrink: 0;'), '.ns-canvas-body children must not flex-shrink');
  assert.ok(css.includes('max-height: 290px;'), 'Canvas SVG chart must cap height when widened');
  assert.ok(css.includes('.ns-sidebar-tabs'), 'CSS must define .ns-sidebar-tabs');
  assert.ok(css.includes('.ns-sidebar-backdrop'), 'CSS must define .ns-sidebar-backdrop');

  assert.ok(appJs.includes('toggle-sidebar-tab'), 'askns-app.js must define toggle-sidebar-tab action');
  assert.ok(appJs.includes('data-tab="history"') && appJs.includes('data-tab="skills"'), 'askns-app.js must split history and skills tabs');
  assert.ok(appJs.includes('set-skill-cat'), 'askns-app.js must support set-skill-cat filtering');
  assert.ok(appJs.includes('close-sidebar'), 'askns-app.js must support close-sidebar action');

  assert.equal(appJs.includes('ns-oracle-disclaimer'), false, 'askns-app.js must not render ns-oracle-disclaimer');
  assert.equal(css.includes('ns-oracle-disclaimer'), false, 'askns-styles.css must not retain ns-oracle-disclaimer');
  assert.equal(appJs.includes('可能会出错的 AI'), false, 'askns-app.js must not contain Chinese AI mistake disclaimer');
  assert.equal(appJs.includes('AI that may make mistakes'), false, 'askns-app.js must not contain English AI mistake disclaimer');

  const paStart = appJs.indexOf('function renderPendingAction(');
  const paEnd = appJs.indexOf('function renderSdfPack(', paStart);
  const paBody = appJs.slice(paStart, paEnd);
  const resIdx = paBody.indexOf('${resultHtml}');
  const diffIdx = paBody.indexOf('${diffHtml}');
  assert.ok(resIdx > 0 && diffIdx > 0 && resIdx < diffIdx, 'renderPendingAction must render resultHtml above diffHtml');
  assert.ok(paBody.includes("pa.action_type === 'CREATE_SAVED_SEARCH'"), 'renderPendingAction must tailor retry prompt for Saved Search failures');
});

test('askns-app.js displays distinct short labels for N/llm models, preserves RAG flag, and persists selection', () => {
  const fs = require('node:fs');
  const appJs = fs.readFileSync(path.join(webDir, 'askns-app.js'), 'utf8');
  assert.ok(appJs.includes('function getProviderShortLabel('), 'askns-app.js must define getProviderShortLabel');
  assert.equal(appJs.includes("p.provider_type === 'NS_LLM' ? 'N/llm' : p.name"), false, 'Drawer dropdown must not collapse all NS_LLM providers to N/llm');
  assert.ok(appJs.includes('getProviderShortLabel(p)'), 'Drawer dropdown must use getProviderShortLabel(p)');
  assert.ok(appJs.includes('getProviderShortLabel(activeProv)'), 'Sidebar footer chip must use getProviderShortLabel(activeProv)');
  assert.ok(appJs.includes('askns_selected_provider_id'), 'Selected provider must persist in localStorage');
  assert.ok(appJs.includes('id="ep-rag"'), 'Provider editor must include RAG checkbox to avoid wiping supports_rag');
  assert.ok(appJs.includes("'Reasoning'"), 'Admin provider table should show Reasoning capability for GPT-OSS');
});
