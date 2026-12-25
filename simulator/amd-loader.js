'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/**
 * Lightweight VM-based SuiteScript 2.1 AMD loader for Node.js.
 * Loads authentic top-level `define([...], (...deps) => { ... })` modules
 * without modifying NetSuite source code.
 */
function createAmdLoader({ baseDir, mocks = {} }) {
  const absBase = path.resolve(baseDir);
  const cache = new Map();
  const loading = new Set();

  function resolveModulePath(specifier, fromDir) {
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const candidate = path.resolve(fromDir, specifier);
      return candidate.endsWith('.js') ? candidate : `${candidate}.js`;
    }
    if (specifier.startsWith('/')) {
      const candidate = path.resolve(specifier);
      return candidate.endsWith('.js') ? candidate : `${candidate}.js`;
    }
    const fromBase = path.resolve(absBase, specifier);
    return fromBase.endsWith('.js') ? fromBase : `${fromBase}.js`;
  }

  function hasTopLevelDefine(code) {
    // Strip leading comments and whitespace; require literal `define(` at top level (no UMD wrapper).
    const stripped = code
      .replace(/^\uFEFF/, '')
      .replace(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*[\r\n]?)*/, '');
    return /^define\s*\(/.test(stripped);
  }

  function load(specifier, fromDir = absBase) {
    if (Object.prototype.hasOwnProperty.call(mocks, specifier)) {
      return mocks[specifier];
    }
    if (specifier.startsWith('N/')) {
      throw new Error(`Missing mock NetSuite module: ${specifier}`);
    }

    const filePath = resolveModulePath(specifier, fromDir);
    if (cache.has(filePath)) {
      return cache.get(filePath);
    }
    if (loading.has(filePath)) {
      throw new Error(`Circular AMD dependency detected while loading ${filePath}`);
    }
    if (!fs.existsSync(filePath)) {
      throw new Error(`AMD module not found: ${specifier} (resolved to ${filePath})`);
    }

    const code = fs.readFileSync(filePath, 'utf8');
    if (!hasTopLevelDefine(code)) {
      throw new Error(`SuiteScript 2.1 module must start with top-level define(): ${filePath}`);
    }

    loading.add(filePath);
    let captured = null;
    const defineFn = (arg1, arg2, arg3) => {
      if (typeof arg1 === 'function') {
        captured = { deps: [], factory: arg1 };
      } else if (Array.isArray(arg1) && typeof arg2 === 'function') {
        captured = { deps: arg1, factory: arg2 };
      } else if (typeof arg1 === 'string' && Array.isArray(arg2) && typeof arg3 === 'function') {
        captured = { deps: arg2, factory: arg3 };
      } else {
        throw new Error(`Invalid define() signature in ${filePath}`);
      }
    };
    defineFn.amd = true;

    const sandbox = {
      define: defineFn,
      console,
      JSON,
      Math,
      Date,
      RegExp,
      Array,
      Object,
      String,
      Number,
      Boolean,
      Map,
      Set,
      Promise,
      Error,
      TypeError,
      RangeError,
      SyntaxError,
      parseInt,
      parseFloat,
      isNaN,
      isFinite,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout,
      clearTimeout,
      Uint8Array,
      ArrayBuffer
    };

    try {
      const script = new vm.Script(code, { filename: filePath });
      script.runInNewContext(sandbox, { timeout: 5000 });
      if (!captured) {
        throw new Error(`Module did not invoke define(): ${filePath}`);
      }
      const nextDir = path.dirname(filePath);
      const resolvedDeps = captured.deps.map((dep) => load(dep, nextDir));
      const exportsObj = captured.factory(...resolvedDeps);
      const result = exportsObj === undefined ? {} : exportsObj;
      cache.set(filePath, result);
      return result;
    } finally {
      loading.delete(filePath);
    }
  }

  function clearCache() {
    cache.clear();
    loading.clear();
  }

  return { load, clearCache, hasTopLevelDefine };
}

module.exports = { createAmdLoader };
