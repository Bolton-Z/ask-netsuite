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
      const LEGACY_DRAWER_DEFAULT = ['salesorder', 'purchaseorder', 'invoice', 'vendorbill', 'customer', 'vendor', 'item', 'journalentry'];
      if (Array.isArray(settings.drawer_record_types) && settings.drawer_record_types.length > 0) {
        const allowList = settings.drawer_record_types.map((r) => String(r).toLowerCase().trim()).filter(Boolean);
        const isWildcard = allowList.includes('*') || allowList.includes('all');
        const isLegacyDefault = allowList.length === LEGACY_DRAWER_DEFAULT.length
          && LEGACY_DRAWER_DEFAULT.every((t) => allowList.includes(t));
        if (!isWildcard && !isLegacyDefault && !allowList.includes(recType)) return;
      }

      const recId = ctx.newRecord.id ? String(ctx.newRecord.id) : '';
      let tranId = '';
      let entityName = '';
      const readField = (fnName, fieldId) => {
        try {
          if (typeof ctx.newRecord[fnName] === 'function') {
            return String(ctx.newRecord[fnName]({ fieldId }) || '').trim();
          }
        } catch (_) {}
        return '';
      };
      if (recType === 'customer' || recType === 'vendor' || recType === 'contact' || recType === 'employee') {
        entityName = readField('getValue', 'companyname')
          || readField('getValue', 'altname')
          || readField('getValue', 'entityid');
      } else if (/item$/.test(recType)) {
        entityName = readField('getValue', 'displayname')
          || readField('getValue', 'itemid');
      } else if (recType === 'supportcase') {
        tranId = readField('getValue', 'casenumber');
        entityName = readField('getValue', 'title')
          || readField('getText', 'company');
      } else {
        tranId = readField('getValue', 'tranid');
        entityName = readField('getText', 'entity')
          || readField('getValue', 'entityname')
          || readField('getValue', 'companyname');
      }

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

      const oBadgeSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="6.5" width="18" height="11" rx="5.5" stroke="#FFFFFF" stroke-width="2.5"/></svg>';
      const ctxTitle = tranId || entityName || `${recType}${recId ? ' #' + recId : ''}`;

      const html =
        '<div id="askns-drawer-root">' +
        '<style>' +
        '.askns-fab{position:fixed;right:18px;bottom:16px;z-index:2147483000;display:inline-flex;align-items:center;gap:10px;padding:5px 6px 5px 12px;border:1px solid rgba(255,255,255,0.16);border-radius:12px;background:#15232E;color:#F4F7F9;font-family:system-ui,-apple-system,sans-serif;font-size:12.5px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,0.34);cursor:pointer;transition:transform .16s ease,box-shadow .16s ease;}' +
        '.askns-fab:hover{transform:translateY(-2px);box-shadow:0 14px 34px rgba(0,0,0,0.42);}' +
        '.askns-fab-badge{display:inline-flex;width:30px;height:30px;border-radius:8px;background:#C74634;color:#fff;align-items:center;justify-content:center;}' +
        '.askns-backdrop{display:none;position:fixed;inset:0;background:rgba(8,18,26,0.38);z-index:2147483001;}' +
        '.askns-backdrop.open{display:block;}' +
        '.askns-drawer{position:fixed;top:0;right:0;width:440px;max-width:96vw;height:100vh;background:#102430;z-index:2147483002;box-shadow:-16px 0 42px rgba(6,15,22,0.45);transform:translateX(100%);transition:transform .24s cubic-bezier(.22,.61,.36,1),width .28s cubic-bezier(.22,.61,.36,1);display:flex;flex-direction:column;border-left:1px solid rgba(255,255,255,0.14);}' +
        '.askns-drawer.canvas-expanded{width:min(1180px,94vw);}' +
        '.askns-drawer.resizing{transition:none;}' +
        '.askns-drawer-resizer{position:absolute;top:0;left:0;bottom:0;width:6px;cursor:ew-resize;z-index:10;background:transparent;transition:background .15s ease;}' +
        '.askns-drawer-resizer:hover,.askns-drawer.resizing .askns-drawer-resizer{background:rgba(224,90,71,0.55);}' +
        '.askns-drawer.open{transform:translateX(0);}' +
        '.askns-drawer-frame{flex:1;width:100%;height:100%;border:none;background:#102430;}' +
        '</style>' +
        `<button type="button" class="askns-fab" id="askns-fab-btn" title="Ask NetSuite · ${escAttr(ctxTitle)} (Ctrl/Cmd+Shift+K)" data-full-url="${escAttr(fullUrl)}">` +
        `<span>Ask NetSuite</span><span class="askns-fab-badge">${oBadgeSvg}</span>` +
        '</button>' +
        '<div class="askns-backdrop" id="askns-backdrop"></div>' +
        `<aside class="askns-drawer" id="askns-drawer" aria-label="Ask NetSuite Assistant" data-context="${escAttr(ctxTitle)}">` +
        '<div class="askns-drawer-resizer" id="askns-drawer-resizer" title="拖动调整宽度"></div>' +
        `<iframe id="askns-drawer-frame" class="askns-drawer-frame" data-src="${escAttr(drawerUrl)}" title="Ask NetSuite"></iframe>` +
        '</aside>' +
        '<script>(function(){' +
        `var ctx=${safeJsonForInline(contextPayload)};` +
        'var fab=document.getElementById("askns-fab-btn");' +
        'var drawer=document.getElementById("askns-drawer");' +
        'var backdrop=document.getElementById("askns-backdrop");' +
        'var frame=document.getElementById("askns-drawer-frame");' +
        'var resizer=document.getElementById("askns-drawer-resizer");' +
        'var customExpandedW=0;var customCompactW=0;' +
        'function openDrawer(prompt){' +
        'if(!frame.getAttribute("src")){frame.setAttribute("src",frame.getAttribute("data-src"));}' +
        'drawer.classList.add("open");backdrop.classList.add("open");' +
        'if(prompt&&frame.contentWindow){frame.contentWindow.postMessage({type:"ASKNS_OPEN_PROMPT",prompt:prompt,context:ctx},window.location.origin);}' +
        '}' +
        'function closeDrawer(){drawer.classList.remove("open");backdrop.classList.remove("open");}' +
        'fab.addEventListener("click",function(){drawer.classList.contains("open")?closeDrawer():openDrawer();});' +
        'backdrop.addEventListener("click",closeDrawer);' +
        'if(resizer){resizer.addEventListener("mousedown",function(ev){' +
        'ev.preventDefault();drawer.classList.add("resizing");if(frame)frame.style.pointerEvents="none";' +
        'function onMove(e){var minW=drawer.classList.contains("canvas-expanded")?760:360;var maxW=Math.floor(window.innerWidth*0.96);var w=Math.max(minW,Math.min(maxW,window.innerWidth-e.clientX));drawer.style.width=w+"px";}' +
        'function onUp(){drawer.classList.remove("resizing");if(frame)frame.style.pointerEvents="";var cw=Math.round(drawer.getBoundingClientRect().width);if(drawer.classList.contains("canvas-expanded")){customExpandedW=cw;}else{customCompactW=cw;}window.removeEventListener("mousemove",onMove);window.removeEventListener("mouseup",onUp);}' +
        'window.addEventListener("mousemove",onMove);window.addEventListener("mouseup",onUp);' +
        '});}' +
        'document.addEventListener("keydown",function(e){if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==="k"){e.preventDefault();drawer.classList.contains("open")?closeDrawer():openDrawer();}if(e.key==="Escape"&&drawer.classList.contains("open")){closeDrawer();}});' +
        'window.addEventListener("message",function(e){if(e.origin!==window.location.origin)return;var d=e.data||{};if(d.type==="ASKNS_READY"&&frame.contentWindow){frame.contentWindow.postMessage({type:"ASKNS_SET_CONTEXT",context:ctx},window.location.origin);}if(d.type==="ASKNS_CLOSE_DRAWER"){closeDrawer();}if(d.type==="ASKNS_DRAWER_RESIZE"){if(d.canvasOpen){drawer.classList.add("canvas-expanded");if(customExpandedW>=760){drawer.style.width=Math.min(customExpandedW,Math.floor(window.innerWidth*0.96))+"px";}else{drawer.style.width="";}}else{drawer.classList.remove("canvas-expanded");if(customCompactW>=360){drawer.style.width=Math.min(customCompactW,Math.floor(window.innerWidth*0.92))+"px";}else{drawer.style.width="";}}}});' +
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
