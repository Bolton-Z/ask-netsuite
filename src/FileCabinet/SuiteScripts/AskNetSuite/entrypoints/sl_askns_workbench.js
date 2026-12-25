/**
 * @NApiVersion 2.1
 * @NScriptType Suitelet
 * @NModuleScope SameAccount
 */
define([
  'N/file', 'N/url', 'N/runtime', 'N/log',
  '../core/config_service', '../core/i18n'
], (file, url, runtime, log, configService, i18n) => {

  const WEB_BASE = '/SuiteScripts/AskNetSuite/web';

  function loadAsset(filename) {
    return file.load({ id: `${WEB_BASE}/${filename}` }).getContents();
  }

  function safeJsonForScript(obj) {
    return JSON.stringify(obj)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  function resolveScriptUrl(scriptId, deploymentId, fallback) {
    try {
      return url.resolveScript({
        scriptId,
        deploymentId,
        returnExternalUrl: false
      });
    } catch (e) {
      log.audit('AskNS resolveScript fallback', { scriptId, message: e.message });
      return fallback;
    }
  }

  function onRequest(ctx) {
    const params = (ctx.request && ctx.request.parameters) || {};
    const currentUser = runtime.getCurrentUser();
    const rolePolicy = configService.getEffectiveRolePolicy(currentUser);
    const userPref = configService.getUserPref(currentUser.id, rolePolicy.role_id);
    const nsLang = currentUser.getPreference ? currentUser.getPreference({ name: 'LANGUAGE' }) : currentUser.language;
    const lang = i18n.resolveLanguage(params.lang || userPref.language_override, nsLang);

    const apiUrl = resolveScriptUrl('customscript_askns_sl_api', 'customdeploy_askns_sl_api', '/api');
    const workbenchUrl = resolveScriptUrl('customscript_askns_sl_workbench', 'customdeploy_askns_sl_workbench', '/workbench');

    const mode = params.mode === 'drawer' ? 'drawer' : 'workbench';
    const context = {
      recordType: params.rectype ? String(params.rectype) : '',
      recordId: params.recid ? String(params.recid) : '',
      tranId: params.tranid ? String(params.tranid) : '',
      entityName: params.entity ? String(params.entity) : ''
    };

    const bootstrapConfig = {
      apiUrl,
      workbenchUrl,
      mode,
      context,
      initialPrompt: params.prompt ? String(params.prompt) : '',
      lang,
      envType: runtime.envType,
      isLocalSimulator: configService.isLocalSimulator(),
      user: {
        id: String(currentUser.id || ''),
        name: String(currentUser.name || ''),
        roleId: rolePolicy.role_id,
        roleName: rolePolicy.role_name,
        isAdmin: configService.isAdminUser(currentUser)
      }
    };

    try {
      let html = loadAsset('askns-app.html');
      const css = loadAsset('askns-styles.css');
      const chartsJs = loadAsset('askns-charts.js');
      const zipJs = loadAsset('askns-zip.js');
      const appJs = loadAsset('askns-app.js');

      html = html
        .replace('/*__ASKNS_STYLES__*/', () => css)
        .replace('/*__ASKNS_BOOTSTRAP__*/', () => `window.__ASKNS_CONFIG__ = ${safeJsonForScript(bootstrapConfig)};`)
        .replace('/*__ASKNS_CHARTS__*/', () => chartsJs)
        .replace('/*__ASKNS_ZIP__*/', () => zipJs)
        .replace('/*__ASKNS_APP__*/', () => appJs);

      if (ctx.response.setHeader) {
        ctx.response.setHeader({ name: 'Content-Type', value: 'text/html; charset=utf-8' });
        ctx.response.setHeader({ name: 'X-Content-Type-Options', value: 'nosniff' });
        ctx.response.setHeader({ name: 'Cache-Control', value: 'no-store' });
      }
      ctx.response.write(html);
    } catch (err) {
      log.error('AskNS workbench load error', { message: err.message });
      if (ctx.response.setHeader) {
        ctx.response.setHeader({ name: 'Content-Type', value: 'text/html; charset=utf-8' });
      }
      ctx.response.write(
        '<!doctype html><html><head><meta charset="utf-8"><title>Ask NetSuite</title></head>' +
        '<body style="font-family:sans-serif;background:#FBF9F8;color:#161513;padding:32px;">' +
        '<h2>Ask NetSuite failed to load web assets</h2>' +
        '<p>Verify File Cabinet folder <code>/SuiteScripts/AskNetSuite/web/</code> is deployed.</p>' +
        `<pre>${String(err.message || err).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</pre>` +
        '</body></html>'
      );
    }
  }

  return { onRequest };
});
