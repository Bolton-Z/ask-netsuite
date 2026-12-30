/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define([
  'N/runtime', 'N/log',
  './config_service', './llm_gateway', './skill_manager', './session_store',
  './kb_service', './action_manager', './agent_kernel', './canvas_builder', './sdf_generator', '../tools/tool_admin', './i18n'
], (runtime, log, configService, llmGateway, skillManager, sessionStore, kbService, actionManager, agentKernel, canvasBuilder, sdfGen, adminTools, i18n) => {

  function okResponse(data, meta) {
    return Object.assign({ ok: true, apiVersion: '1.0', data }, meta ? { meta } : {});
  }

  function errResponse(err, lang) {
    const code = err.code || err.name || 'ERROR';
    const status = code === 'FORBIDDEN' ? 403 : (code === 'RATE_LIMIT' ? 429 : (code === 'NOT_FOUND' ? 404 : 400));
    const error = { code, message: err.message || i18n.t(lang, 'error') };
    if (err.actionStatus) error.actionStatus = err.actionStatus;
    if (err.actionResult !== undefined) error.actionResult = err.actionResult;
    return { ok: false, apiVersion: '1.0', status, error };
  }

  function handleRequest(rawBody) {
    const currentUser = runtime.getCurrentUser();
    const nsLang = currentUser.getPreference ? currentUser.getPreference({ name: 'LANGUAGE' }) : currentUser.language;
    let body = {};
    try {
      body = typeof rawBody === 'string' ? JSON.parse(rawBody || '{}') : (rawBody || {});
    } catch (_) {
      return { ok: false, apiVersion: '1.0', status: 400, error: { code: 'INVALID_JSON', message: 'Invalid JSON request body' } };
    }

    const action = String(body.action || '');
    const payload = body.payload || {};
    const context = body.context || {};
    const rolePolicy = configService.getEffectiveRolePolicy(currentUser);
    const userPref = configService.getUserPref(currentUser.id, rolePolicy.role_id);
    const lang = i18n.resolveLanguage(userPref.language_override, nsLang);

    try {
      if (action === 'bootstrap') {
        let allProviders = configService.listProviders({ includeServerSecret: false });
        if (configService.isAdminUser(currentUser)) {
          const nsModels = llmGateway.getAvailableNsModels();
          if (allProviders.length === 0) {
            configService.initializeDefaults(() => {
              const c = skillManager.seedSystemSkills();
              kbService.seedDefaultKbDocs();
              return c;
            }, nsModels);
            allProviders = configService.listProviders({ includeServerSecret: false });
          } else {
            const synced = configService.ensureBuiltinNsProviders(nsModels, allProviders);
            if (synced.createdCount > 0) {
              allProviders = configService.listProviders({ includeServerSecret: false });
            }
          }
        }
        const providers = allProviders.filter((p) => {
          if (!p.is_active) return false;
          if (configService.isAdminUser(currentUser)) return true;
          if (!rolePolicy.allowed_provider_ids || rolePolicy.allowed_provider_ids.length === 0) return true;
          return rolePolicy.allowed_provider_ids.includes(p.id);
        });
        const quota = llmGateway.getQuotaStatus();
        return okResponse({
          user: { id: String(currentUser.id), name: currentUser.name || '', email: currentUser.email || '', isAdmin: configService.isAdminUser(currentUser), roleId: rolePolicy.role_id, roleName: rolePolicy.role_name },
          rolePolicy,
          settings: {
            default_provider: configService.getSettings().default_provider,
            drawer_enabled: configService.getSettings().drawer_enabled,
            sidecar_configured: Boolean(configService.getSettings().sidecar_url)
          },
          envType: runtime.envType,
          isLocalSimulator: configService.isLocalSimulator(),
          lang,
          dict: i18n.getDictionary(lang),
          userPref,
          skills: rolePolicy.can_access ? skillManager.listSkillsForUser(currentUser, rolePolicy) : [],
          sessions: rolePolicy.can_access ? sessionStore.listSessions(currentUser) : [],
          providers,
          presets: llmGateway.PROVIDER_PRESETS,
          quota
        });
      }

      if (action === 'admin_init') {
        if (!configService.isAdminUser(currentUser)) throw Object.assign(new Error(i18n.t(lang, 'adminRequired')), { code: 'FORBIDDEN' });
        const res = configService.initializeDefaults(() => {
          const sc = skillManager.seedSystemSkills();
          kbService.seedDefaultKbDocs();
          return sc;
        }, llmGateway.getAvailableNsModels());
        return okResponse(res);
      }

      if (!rolePolicy.can_access) {
        throw Object.assign(new Error(i18n.t(lang, 'accessDenied')), { code: 'FORBIDDEN' });
      }

      switch (action) {
        case 'chat_send':
          return okResponse(agentKernel.handleChatTurn({ currentUser, rolePolicy, payload, context }));
        case 'action_confirm':
          return okResponse(actionManager.confirmPendingAction(payload.actionId, currentUser, rolePolicy));
        case 'action_reject':
          return okResponse(actionManager.rejectPendingAction(payload.actionId, currentUser, payload.reason));
        case 'session_list':
          return okResponse({ sessions: sessionStore.listSessions(currentUser, { search: payload.search }) });
        case 'session_get':
          return okResponse(sessionStore.getSession(payload.sessionId, currentUser));
        case 'session_update':
          return okResponse({ session: sessionStore.updateSession(payload.sessionId, currentUser, payload) });
        case 'session_delete':
          return okResponse(sessionStore.deleteSession(payload.sessionId, currentUser));
        case 'skill_save':
          return okResponse({ skill: skillManager.saveSkill(payload, currentUser) });
        case 'skill_delete':
          return okResponse(skillManager.deleteSkill(payload.id, currentUser));
        case 'user_pref_save':
          return okResponse({ userPref: configService.saveUserPref(currentUser.id, rolePolicy.role_id, payload) });
        case 'kb_list':
          return okResponse({ docs: kbService.listKbDocs(currentUser, { includeInactive: Boolean(payload.includeInactive) }) });
        case 'kb_save':
          return okResponse({ doc: kbService.saveKbDoc(payload, currentUser) });
        case 'kb_delete':
          return okResponse(kbService.deleteKbDoc(payload.id, currentUser));
        case 'export_csv':
          return okResponse({ csv: canvasBuilder.rowsToCsv(payload.columns || [], payload.rows || []), fileName: payload.fileName || 'ask-netsuite-export.csv' });
        case 'sdf_patch':
          if (!rolePolicy.can_admin_studio) throw Object.assign(new Error(i18n.t(lang, 'adminRequired')), { code: 'FORBIDDEN' });
          return okResponse(sdfGen.patchExistingSdfXml(payload.originalXml, payload.patchSpec || {}));
        case 'sidecar_trigger':
          return okResponse(adminTools.proposeSidecarDeploy(payload, { currentUser, rolePolicy, sessionId: payload.sessionId || '' }));
        case 'admin_config_get':
          if (!configService.isAdminUser(currentUser)) throw Object.assign(new Error(i18n.t(lang, 'adminRequired')), { code: 'FORBIDDEN' });
          return okResponse({
            settings: configService.getSettings(),
            providers: configService.listProviders({ includeServerSecret: false }),
            availableNsModels: llmGateway.getAvailableNsModels(),
            policies: configService.listRolePolicies(),
            presets: llmGateway.PROVIDER_PRESETS,
            kbDocs: kbService.listKbDocs(currentUser, { includeInactive: true }),
            envType: runtime.envType,
            isLocalSimulator: configService.isLocalSimulator()
          });
        case 'admin_provider_save':
          return okResponse({ provider: configService.saveProvider(payload, currentUser) });
        case 'admin_provider_delete':
          return okResponse(configService.deleteProvider(payload.id, currentUser));
        case 'admin_provider_test':
          if (!configService.isAdminUser(currentUser)) throw Object.assign(new Error(i18n.t(lang, 'adminRequired')), { code: 'FORBIDDEN' });
          return okResponse(llmGateway.testConnection(payload));
        case 'admin_policy_save':
          return okResponse({ policy: configService.saveRolePolicy(payload, currentUser) });
        case 'admin_settings_save':
          return okResponse({ settings: configService.saveSettings(payload, currentUser) });
        case 'admin_audit_list':
          if (!configService.isAdminUser(currentUser)) throw Object.assign(new Error(i18n.t(lang, 'adminRequired')), { code: 'FORBIDDEN' });
          return okResponse({ logs: actionManager.listAuditLogs({ limit: payload.limit || 50, actionType: payload.actionType }) });
        default:
          return { ok: false, apiVersion: '1.0', status: 400, error: { code: 'UNKNOWN_ACTION', message: `Unknown action: ${action}` } };
      }
    } catch (err) {
      log.error('API router error', { action, code: err.code || err.name, message: err.message });
      return errResponse(err, lang);
    }
  }

  return { handleRequest };
});
