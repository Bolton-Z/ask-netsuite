/**
 * @NApiVersion 2.1
 * @NScriptType RESTlet
 * @NModuleScope SameAccount
 */
define(['N/log', '../core/api_router'], (log, apiRouter) => {

  /**
   * Versioned JSON API (Scheme B extension seam, 5,000 governance units).
   */
  function get(requestParams) {
    try {
      const params = requestParams || {};
      return apiRouter.handleRequest({
        action: params.action || 'bootstrap',
        payload: params
      });
    } catch (err) {
      log.error('rl_askns_api GET error', { message: err.message });
      return { ok: false, apiVersion: '1.0', status: 500, error: { code: 'INTERNAL_ERROR', message: err.message } };
    }
  }

  function post(requestBody) {
    try {
      return apiRouter.handleRequest(requestBody || {});
    } catch (err) {
      log.error('rl_askns_api POST error', { message: err.message });
      return { ok: false, apiVersion: '1.0', status: 500, error: { code: 'INTERNAL_ERROR', message: err.message } };
    }
  }

  return { get, post };
});
