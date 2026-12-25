/**
 * @NApiVersion 2.1
 * @NScriptType Suitelet
 * @NModuleScope SameAccount
 */
define(['N/log', '../core/api_router'], (log, apiRouter) => {

  function writeJson(response, payload) {
    if (response.setHeader) {
      response.setHeader({ name: 'Content-Type', value: 'application/json; charset=utf-8' });
      response.setHeader({ name: 'Cache-Control', value: 'no-store' });
      response.setHeader({ name: 'X-Content-Type-Options', value: 'nosniff' });
    }
    response.write(JSON.stringify(payload));
  }

  function onRequest(ctx) {
    try {
      const method = String((ctx.request && ctx.request.method) || 'GET').toUpperCase();
      if (method === 'POST') {
        const result = apiRouter.handleRequest(ctx.request.body || '{}');
        writeJson(ctx.response, result);
        return;
      }
      if (method === 'GET') {
        const params = (ctx.request && ctx.request.parameters) || {};
        if (!params.action || params.action === 'bootstrap') {
          const result = apiRouter.handleRequest({ action: 'bootstrap', payload: {} });
          writeJson(ctx.response, result);
          return;
        }
      }
      writeJson(ctx.response, {
        ok: false,
        apiVersion: '1.0',
        status: 405,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST with JSON body for Ask NetSuite API calls.' }
      });
    } catch (err) {
      log.error('sl_askns_api error', { message: err.message });
      writeJson(ctx.response, {
        ok: false,
        apiVersion: '1.0',
        status: 500,
        error: { code: 'INTERNAL_ERROR', message: err.message || 'Internal error' }
      });
    }
  }

  return { onRequest };
});
