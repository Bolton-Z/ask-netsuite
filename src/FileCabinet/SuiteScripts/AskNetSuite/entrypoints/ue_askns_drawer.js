/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 */
define([
  'N/ui/serverWidget', 'N/url', 'N/runtime', 'N/log',
  '../core/config_service'
], (serverWidget, url, runtime, log, configService) => {

  function escAttr(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeJsonForInline(obj) {
    return JSON.stringify(obj)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026');
  }

  function resolveWorkbenchUrl(params) {
    let base = '/workbench';
    try {
      base = url.resolveScript({
        scriptId: 'customscript_askns_sl_workbench',
        deploymentId: 'customdeploy_askns_sl_workbench',
        returnExternalUrl: false
      });
    } catch (_) {
      base = '/workbench';
    }
    const qs = Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k]))}`)
      .join('&');
    if (!qs) return base;
    return base + (base.includes('?') ? '&' : '?') + qs;
  }

  function beforeLoad(ctx) {
    try {
      const eventTypes = ctx.UserEventType || { VIEW: 'view', EDIT: 'edit', CREATE: 'create' };
      const allowed = [eventTypes.VIEW, eventTypes.EDIT, eventTypes.CREATE, 'view', 'edit', 'create'];
      if (ctx.type && !allowed.includes(ctx.type)) return;
      if (!ctx.form || !ctx.newRecord) return;

      const currentUser = runtime.getCurrentUser();
      const settings = configService.getSettings();
      if (!settings.drawer_enabled) return;

      const rolePolicy = configService.getEffectiveRolePolicy(currentUser);
      if (!rolePolicy.can_access) return;

      const recType = String(ctx.newRecord.type || '').toLowerCase();
      if (Array.isArray(settings.drawer_record_types) && settings.drawer_record_types.length > 0) {
        const allowList = settings.drawer_record_types.map((r) => String(r).toLowerCase());
        if (!allowList.includes(recType)) return;
      }

      const recId = ctx.newRecord.id ? String(ctx.newRecord.id) : '';
      let tranId = '';
      let entityName = '';
      try { tranId = String(ctx.newRecord.getValue({ fieldId: 'tranid' }) || ''); } catch (_) {}
      try { entityName = String(ctx.newRecord.getText ? ctx.newRecord.getText({ fieldId: 'entity' }) : (ctx.newRecord.getValue({ fieldId: 'companyname' }) || '')); } catch (_) {}

      const drawerUrl = resolveWorkbenchUrl({
        mode: 'drawer',
        rectype: recType,
        recid: recId,
        tranid: tranId,
        entity: entityName
      });
      const fullUrl = resolveWorkbenchUrl({
        rectype: recType,
        recid: recId,
        tranid: tranId,
        entity: entityName
      });

      const contextPayload = { recordType: recType, recordId: recId, tranId, entityName };

      const html =
        '<div id="askns-drawer-root">' +
        '<style>' +
        '.askns-fab{position:fixed;right:22px;bottom:22px;z-index:9990;display:inline-flex;align-items:center;gap:8px;padding:10px 16px;border:none;border-radius:999px;background:#161513;color:#FBF9F8;font-family:system-ui,-apple-system,sans-serif;font-size:13px;font-weight:600;box-shadow:0 8px 24px rgba(22,21,19,0.24);cursor:pointer;transition:transform .15s ease,background .15s ease;}' +
        '.askns-fab:hover{background:#C74634;transform:translateY(-1px);}' +
        '.askns-fab-badge{display:inline-flex;width:20px;height:20px;border-radius:999px;background:#C74634;color:#fff;align-items:center;justify-content:center;font-size:11px;font-weight:700;}' +
        '.askns-backdrop{display:none;position:fixed;inset:0;background:rgba(22,21,19,0.28);z-index:9991;}' +
        '.askns-backdrop.open{display:block;}' +
        '.askns-drawer{position:fixed;top:0;right:0;width:460px;max-width:96vw;height:100vh;background:#FBF9F8;z-index:9992;box-shadow:-12px 0 36px rgba(22,21,19,0.18);transform:translateX(100%);transition:transform .22s cubic-bezier(.22,.61,.36,1);display:flex;flex-direction:column;border-left:1px solid #DFD9D2;font-family:system-ui,-apple-system,sans-serif;}' +
        '.askns-drawer.open{transform:translateX(0);}' +
        '.askns-drawer-hd{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#FFFFFF;border-bottom:1px solid #E5DFDA;}' +
        '.askns-drawer-title{font-size:13px;font-weight:700;color:#161513;display:flex;align-items:center;gap:8px;}' +
        '.askns-drawer-ctx{font-size:11px;color:#1B663E;background:#EAF4EE;padding:2px 8px;border-radius:999px;}' +
        '.askns-drawer-actions{display:flex;align-items:center;gap:6px;}' +
        '.askns-drawer-btn{border:1px solid #DCD6D0;background:#FBF9F8;color:#161513;border-radius:7px;padding:4px 8px;font-size:12px;cursor:pointer;text-decoration:none;}' +
        '.askns-drawer-btn:hover{background:#EFEAE4;}' +
        '.askns-drawer-frame{flex:1;width:100%;border:none;background:#FBF9F8;}' +
        '</style>' +
        `<button type="button" class="askns-fab" id="askns-fab-btn" title="Ctrl/Cmd+Shift+K">` +
        '<span class="askns-fab-badge">A</span><span>Ask NetSuite</span>' +
        '</button>' +
        '<div class="askns-backdrop" id="askns-backdrop"></div>' +
        '<aside class="askns-drawer" id="askns-drawer" aria-label="Ask NetSuite Assistant">' +
        '<div class="askns-drawer-hd">' +
        '<div class="askns-drawer-title"><span>Ask NetSuite</span>' +
        `<span class="askns-drawer-ctx">${escAttr(tranId || `${recType}${recId ? ' #' + recId : ''}`)}</span></div>` +
        '<div class="askns-drawer-actions">' +
        `<a class="askns-drawer-btn" href="${escAttr(fullUrl)}" target="_blank" rel="noopener">↗ 工作台</a>` +
        '<button type="button" class="askns-drawer-btn" id="askns-drawer-close">✕</button>' +
        '</div></div>' +
        `<iframe id="askns-drawer-frame" class="askns-drawer-frame" data-src="${escAttr(drawerUrl)}" title="Ask NetSuite"></iframe>` +
        '</aside>' +
        '<script>(function(){' +
        `var ctx=${safeJsonForInline(contextPayload)};` +
        'var fab=document.getElementById("askns-fab-btn");' +
        'var drawer=document.getElementById("askns-drawer");' +
        'var backdrop=document.getElementById("askns-backdrop");' +
        'var closeBtn=document.getElementById("askns-drawer-close");' +
        'var frame=document.getElementById("askns-drawer-frame");' +
        'function openDrawer(prompt){' +
        'if(!frame.getAttribute("src")){frame.setAttribute("src",frame.getAttribute("data-src"));}' +
        'drawer.classList.add("open");backdrop.classList.add("open");' +
        'if(prompt&&frame.contentWindow){frame.contentWindow.postMessage({type:"ASKNS_OPEN_PROMPT",prompt:prompt,context:ctx},window.location.origin);}' +
        '}' +
        'function closeDrawer(){drawer.classList.remove("open");backdrop.classList.remove("open");}' +
        'fab.addEventListener("click",function(){drawer.classList.contains("open")?closeDrawer():openDrawer();});' +
        'backdrop.addEventListener("click",closeDrawer);closeBtn.addEventListener("click",closeDrawer);' +
        'document.addEventListener("keydown",function(e){if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==="k"){e.preventDefault();drawer.classList.contains("open")?closeDrawer():openDrawer();}});' +
        'window.addEventListener("message",function(e){if(e.origin!==window.location.origin)return;var d=e.data||{};if(d.type==="ASKNS_READY"&&frame.contentWindow){frame.contentWindow.postMessage({type:"ASKNS_SET_CONTEXT",context:ctx},window.location.origin);}if(d.type==="ASKNS_CLOSE_DRAWER"){closeDrawer();}});' +
        '})();</script></div>';

      const field = ctx.form.addField({
        id: 'custpage_askns_drawer',
        type: (serverWidget.FieldType && serverWidget.FieldType.INLINEHTML) || 'INLINEHTML',
        label: 'Ask NetSuite Drawer'
      });
      field.defaultValue = html;
    } catch (err) {
      log.audit('ue_askns_drawer skipped safely', { message: err.message });
    }
  }

  return { beforeLoad };
});
