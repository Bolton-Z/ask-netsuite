/**
 * @NApiVersion 2.1
 * @NScriptType Portlet
 * @NModuleScope SameAccount
 */
define([
  'N/url', 'N/runtime',
  '../core/config_service', '../core/skill_manager', '../core/i18n'
], (url, runtime, configService, skillManager, i18n) => {

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function resolveWorkbenchUrl() {
    try {
      return url.resolveScript({
        scriptId: 'customscript_askns_sl_workbench',
        deploymentId: 'customdeploy_askns_sl_workbench',
        returnExternalUrl: false
      });
    } catch (_) {
      return '/workbench';
    }
  }

  function render(params) {
    const portlet = params.portlet;
    const currentUser = runtime.getCurrentUser();
    const rolePolicy = configService.getEffectiveRolePolicy(currentUser);
    const userPref = configService.getUserPref(currentUser.id, rolePolicy.role_id);
    const nsLang = currentUser.getPreference ? currentUser.getPreference({ name: 'LANGUAGE' }) : currentUser.language;
    const lang = i18n.resolveLanguage(userPref.language_override, nsLang);
    const wbUrl = resolveWorkbenchUrl();

    portlet.title = 'Ask NetSuite';

    if (!rolePolicy.can_access) {
      portlet.html =
        '<div style="font-family:system-ui,sans-serif;background:#FBF9F8;border:1px solid #E5DFDA;border-radius:10px;padding:14px;color:#5C564F;font-size:13px;">' +
        `<div style="font-weight:600;color:#C74634;margin-bottom:4px;">${esc(lang === 'zh_CN' ? '未授权访问' : 'Access Restricted')}</div>` +
        `<div>${esc(i18n.t(lang, 'accessDenied'))}</div>` +
        `<div style="margin-top:6px;font-size:11px;color:#7A736A;">Role: ${esc(rolePolicy.role_id)}</div>` +
        '</div>';
      return;
    }

    const skills = skillManager.listSkillsForUser(currentUser, rolePolicy).slice(0, 4);
    const chipsHtml = skills.map((sk) => {
      const prompt = encodeURIComponent(sk.prompt_hint || sk.name);
      const sep = wbUrl.includes('?') ? '&' : '?';
      return `<a href="${esc(wbUrl + sep + 'prompt=' + prompt)}" style="display:inline-block;margin:4px 6px 0 0;padding:5px 10px;border-radius:999px;background:#FFFFFF;border:1px solid #DCD6D0;color:#161513;text-decoration:none;font-size:12px;">${esc(sk.name)}</a>`;
    }).join('');

    const placeholder = lang === 'zh_CN'
      ? '提问 NetSuite：如“查逾期发票并画图分析”'
      : 'Ask NetSuite: e.g., Analyze overdue invoices';
    const askLabel = lang === 'zh_CN' ? '提问' : 'Ask';
    const openLabel = lang === 'zh_CN' ? '打开完整工作台 →' : 'Open Workbench →';

    portlet.html =
      '<div style="font-family:system-ui,-apple-system,sans-serif;background:#FBF9F8;border:1px solid #E5DFDA;border-radius:12px;padding:14px;color:#161513;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">' +
      '<div style="display:flex;align-items:center;gap:8px;">' +
      '<span style="display:inline-flex;width:24px;height:24px;border-radius:7px;background:#C74634;color:#FFFFFF;align-items:center;justify-content:center;font-weight:700;font-size:12px;">A</span>' +
      '<strong style="font-size:14px;">Ask NetSuite</strong>' +
      '</div>' +
      `<a href="${esc(wbUrl)}" style="font-size:12px;color:#0F62FE;text-decoration:none;font-weight:500;">${esc(openLabel)}</a>` +
      '</div>' +
      `<form action="${esc(wbUrl)}" method="GET" style="display:flex;gap:8px;margin-bottom:8px;">` +
      `<input type="text" name="prompt" placeholder="${esc(placeholder)}" style="flex:1;padding:8px 10px;border:1px solid #CFC8C0;border-radius:8px;font-size:13px;background:#FFFFFF;color:#161513;" />` +
      `<button type="submit" style="padding:8px 14px;border:none;border-radius:8px;background:#161513;color:#FFFFFF;font-size:13px;font-weight:600;cursor:pointer;">${esc(askLabel)}</button>` +
      '</form>' +
      `<div style="margin-top:4px;">${chipsHtml}</div>` +
      '</div>';
  }

  return { render };
});
