'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const SS_ROOT = path.join(SRC, 'FileCabinet', 'SuiteScripts', 'AskNetSuite');
const WEB_ROOT = path.join(SS_ROOT, 'web');
const OBJECTS_ROOT = path.join(SRC, 'Objects');

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full, exts));
    else if (!exts || exts.some((e) => entry.name.endsWith(e))) results.push(full);
  }
  return results;
}

function checkWellFormedXml(xmlStr) {
  const cleaned = xmlStr
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const stack = [];
  const tagRegex = /<\/?([a-zA-Z_][\w:.-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let m;
  while ((m = tagRegex.exec(cleaned)) !== null) {
    const full = m[0];
    const tag = m[1];
    const selfClose = m[2] === '/';
    if (full.startsWith('</')) {
      const top = stack.pop();
      if (top !== tag) {
        return { ok: false, error: `Mismatched closing tag </${tag}> (expected </${top || 'EOF'}>)` };
      }
    } else if (!selfClose) {
      stack.push(tag);
    }
  }
  if (stack.length > 0) return { ok: false, error: `Unclosed tags: ${stack.join(', ')}` };
  return { ok: true };
}

function validateSdfProject(rootDir = ROOT) {
  const errors = [];
  const srcDir = path.join(rootDir, 'src');
  const ssRoot = path.join(srcDir, 'FileCabinet', 'SuiteScripts', 'AskNetSuite');
  const webRoot = path.join(ssRoot, 'web');
  const objRoot = path.join(srcDir, 'Objects');

  // 1. Validate manifest.xml minimal baseline
  const manifestPath = path.join(srcDir, 'manifest.xml');
  if (!fs.existsSync(manifestPath)) {
    errors.push('Missing src/manifest.xml');
  } else {
    const manifest = fs.readFileSync(manifestPath, 'utf8');
    const xmlCheck = checkWellFormedXml(manifest);
    if (!xmlCheck.ok) errors.push(`manifest.xml: ${xmlCheck.error}`);
    if (!manifest.includes('projecttype="ACCOUNTCUSTOMIZATION"')) {
      errors.push('manifest.xml must declare projecttype="ACCOUNTCUSTOMIZATION"');
    }
    const reqFeatures = [...manifest.matchAll(/<feature\s+required="true">([^<]+)<\/feature>/g)].map((m) => m[1].trim());
    const allowed = new Set(['SERVERSIDESCRIPTING', 'CUSTOMRECORDS']);
    for (const feat of reqFeatures) {
      if (!allowed.has(feat)) errors.push(`manifest.xml has disallowed required feature: ${feat}`);
    }
  }

  // 2. Validate deploy.xml
  const deployPath = path.join(srcDir, 'deploy.xml');
  if (!fs.existsSync(deployPath)) {
    errors.push('Missing src/deploy.xml');
  } else {
    const xmlCheck = checkWellFormedXml(fs.readFileSync(deployPath, 'utf8'));
    if (!xmlCheck.ok) errors.push(`deploy.xml: ${xmlCheck.error}`);
  }

  // 3. Validate SuiteScript 2.1 top-level define()
  for (const sub of ['entrypoints', 'core', 'tools']) {
    const files = walkFiles(path.join(ssRoot, sub), ['.js']);
    for (const f of files) {
      const rel = path.relative(rootDir, f);
      const code = fs.readFileSync(f, 'utf8');
      if (!/@NApiVersion\s+2\.1/.test(code)) {
        errors.push(`${rel}: missing @NApiVersion 2.1`);
      }
      const stripped = code
        .replace(/^\uFEFF/, '')
        .replace(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*[\r\n]?)*/, '');
      if (!/^define\s*\(/.test(stripped)) {
        errors.push(`${rel}: must use top-level AMD define() with no UMD wrapper`);
      }
    }
  }

  // 4. Validate zero external CDN URLs in web/
  const webFiles = walkFiles(webRoot, ['.html', '.css', '.js']);
  for (const f of webFiles) {
    const rel = path.relative(rootDir, f);
    const content = fs.readFileSync(f, 'utf8');
    // Check src/href/url(...) referencing http(s)://
    const externalRefs = [...content.matchAll(/(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']|url\(\s*["']?(https?:\/\/[^"')]+)["']?\s*\)/gi)];
    for (const ref of externalRefs) {
      errors.push(`${rel}: external CDN reference not allowed: ${ref[1] || ref[2]}`);
    }
  }

  // 5. Validate SDF Objects XML
  const objFiles = walkFiles(objRoot, ['.xml']);
  for (const f of objFiles) {
    const rel = path.relative(rootDir, f);
    const xml = fs.readFileSync(f, 'utf8');
    const xmlCheck = checkWellFormedXml(xml);
    if (!xmlCheck.ok) errors.push(`${rel}: ${xmlCheck.error}`);
    if (xml.includes('<ispublic>T</ispublic>') || xml.includes('<isonline>T</isonline>')) {
      errors.push(`${rel}: public/no-login endpoint is forbidden`);
    }
    if (xml.includes('<fieldtype>LONGTEXT</fieldtype>')) {
      errors.push(`${rel}: invalid SDF fieldtype LONGTEXT (use CLOBTEXT)`);
    }
    if (xml.includes('<usepermissions>')) {
      errors.push(`${rel}: invalid SDF tag <usepermissions> (use <accesstype>USEPERMISSIONLIST</accesstype>)`);
    }
  }

  return { ok: errors.length === 0, errors, checkedScripts: walkFiles(ssRoot, ['.js']).length, checkedObjects: objFiles.length };
}

if (require.main === module) {
  const result = validateSdfProject(ROOT);
  if (!result.ok) {
    console.error('SDF Validation FAILED:');
    for (const e of result.errors) console.error('  - ' + e);
    process.exit(1);
  }
  console.log(`SDF Validation PASSED (${result.checkedScripts} scripts, ${result.checkedObjects} XML objects).`);
}

module.exports = { validateSdfProject, checkWellFormedXml };
