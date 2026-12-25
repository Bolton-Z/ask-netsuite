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

  function safeJsonForInline(obj) {
    return JSON.stringify(obj)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026');
  }

  function resolveWorkbenchUrl(extraParams) {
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
    if (!extraParams) return base;
    const qs = Object.keys(extraParams)
      .filter((k) => extraParams[k] !== undefined && extraParams[k] !== null && String(extraParams[k]) !== '')
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(extraParams[k]))}`)
      .join('&');
    if (!qs) return base;
    return base + (base.includes('?') ? '&' : '?') + qs;
  }

  function render(params) {
    const portlet = params.portlet;
    const currentUser = runtime.getCurrentUser();
    const rolePolicy = configService.getEffectiveRolePolicy(currentUser);
    const userPref = configService.getUserPref(currentUser.id, rolePolicy.role_id);
    const nsLang = currentUser.getPreference ? currentUser.getPreference({ name: 'LANGUAGE' }) : currentUser.language;
    const lang = i18n.resolveLanguage(userPref.language_override, nsLang);
    const wbUrl = resolveWorkbenchUrl();
    const drawerUrl = resolveWorkbenchUrl({ mode: 'drawer', source: 'dashboard' });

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
      const prompt = sk.prompt_hint || sk.name;
      const sep = wbUrl.includes('?') ? '&' : '?';
      return `<a href="${esc(wbUrl + sep + 'prompt=' + encodeURIComponent(prompt))}" data-askns-prompt="${esc(prompt)}" style="display:inline-block;margin:4px 6px 0 0;padding:5px 10px;border-radius:999px;background:#F5F8FA;border:1px solid #D5DEE4;color:#142834;text-decoration:none;font-size:12px;">${esc(sk.name)}</a>`;
    }).join('');

    const placeholder = lang === 'zh_CN'
      ? '咨询问题：如“查询某客户 360 信息”'
      : 'Ask NetSuite: e.g., Customer 360 overview';
    const askLabel = lang === 'zh_CN' ? '提问' : 'Ask';
    const openDrawerLabel = lang === 'zh_CN' ? '打开侧边助手' : 'Open Assistant';
    const openLabel = lang === 'zh_CN' ? '↗ 完整工作台' : '↗ Workbench';
    const oSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="6.5" width="18" height="11" rx="5.5" stroke="#FFFFFF" stroke-width="2.6"/></svg>';
    const oSvgLg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="6.5" width="18" height="11" rx="5.5" stroke="#FFFFFF" stroke-width="2.5"/></svg>';
    const dashCfg = { drawerUrl, label: 'Ask NetSuite', title: 'Ask NetSuite (Ctrl/Cmd+Shift+K)', svg: oSvgLg };

    portlet.html =
      '<div id="askns-portlet-card" style="font-family:system-ui,-apple-system,sans-serif;background:#FFFFFF;border:1px solid #D4DDE3;border-radius:12px;overflow:hidden;color:#16222B;box-shadow:0 4px 16px rgba(16,36,48,0.08);">' +
      '<div style="background:linear-gradient(120deg,#102430 0%,#173241 65%,#2B3338 100%);padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px;color:#FFFFFF;">' +
      '<div style="display:flex;align-items:center;gap:8px;">' +
      `<span style="display:inline-flex;width:26px;height:26px;border-radius:7px;background:#C74634;align-items:center;justify-content:center;">${oSvg}</span>` +
      '<strong style="font-size:14px;letter-spacing:-0.01em;">Ask NetSuite</strong>' +
      '<span style="font-size:10px;padding:1px 6px;border-radius:999px;background:rgba(255,255,255,0.14);color:#DDE7EE;">AI</span>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:8px;">' +
      `<button type="button" id="askns-pt-open-drawer" style="padding:4px 10px;border:1px solid rgba(255,255,255,0.28);border-radius:7px;background:rgba(255,255,255,0.12);color:#FFFFFF;font-size:11.5px;font-weight:600;cursor:pointer;">${esc(openDrawerLabel)}</button>` +
      `<a href="${esc(wbUrl)}" style="font-size:11.5px;color:#D4E8F5;text-decoration:none;font-weight:500;">${esc(openLabel)}</a>` +
      '</div></div>' +
      '<div style="padding:12px 14px;">' +
      `<form id="askns-pt-form" action="${esc(wbUrl)}" method="GET" style="display:flex;gap:8px;margin-bottom:8px;">` +
      `<input type="text" id="askns-pt-input" name="prompt" placeholder="${esc(placeholder)}" style="flex:1;padding:8px 11px;border:1px solid #C8D3DA;border-radius:8px;font-size:13px;background:#FBFDFE;color:#142834;" />` +
      `<button type="submit" style="padding:8px 15px;border:none;border-radius:8px;background:#102430;color:#FFFFFF;font-size:13px;font-weight:600;cursor:pointer;">${esc(askLabel)}</button>` +
      '</form>' +
      `<div style="margin-top:4px;">${chipsHtml}</div>` +
      `<div style="margin-top:8px;font-size:11px;color:#627481;">${esc(lang === 'zh_CN' ? '已自动挂载首页右下角悬浮按钮，按 Ctrl/Cmd+Shift+K 可随时唤起。' : 'Floating dock launcher attached to bottom-right. Press Ctrl/Cmd+Shift+K anytime.')}</div>` +
      '</div></div>' +
      '<script>(function(){' +
      `var cfg=${safeJsonForInline(dashCfg)};` +
      'var hostWin=window,hostDoc=document;' +
      'try{if(window.parent&&window.parent!==window&&window.parent.document&&window.parent.document.body){hostWin=window.parent;hostDoc=window.parent.document;}}catch(_){}' +
      'function ensureLauncher(){' +
      'var existing=hostDoc.getElementById("askns-drawer-root");' +
      'if(existing){return existing;}' +
      'var st=hostDoc.createElement("style");st.id="askns-dock-style";' +
      'st.textContent=' +
      '".askns-fab{position:fixed;right:18px;bottom:16px;z-index:9990;display:inline-flex;align-items:center;gap:10px;padding:5px 6px 5px 12px;border:1px solid rgba(255,255,255,0.16);border-radius:12px;background:#15232E;color:#F4F7F9;font-family:system-ui,-apple-system,sans-serif;font-size:12.5px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,0.34);cursor:pointer;transition:transform .16s ease,box-shadow .16s ease;}"' +
      '+".askns-fab:hover{transform:translateY(-2px);box-shadow:0 14px 34px rgba(0,0,0,0.42);}"' +
      '+".askns-fab-badge{display:inline-flex;width:30px;height:30px;border-radius:8px;background:#C74634;color:#fff;align-items:center;justify-content:center;}"' +
      '+".askns-backdrop{display:none;position:fixed;inset:0;background:rgba(8,18,26,0.38);z-index:9991;}"' +
      '+".askns-backdrop.open{display:block;}"' +
      '+".askns-drawer{position:fixed;top:0;right:0;width:440px;max-width:96vw;height:100vh;background:#102430;z-index:9992;box-shadow:-16px 0 42px rgba(6,15,22,0.45);transform:translateX(100%);transition:transform .24s cubic-bezier(.22,.61,.36,1);display:flex;flex-direction:column;border-left:1px solid rgba(255,255,255,0.14);}"' +
      '+".askns-drawer.open{transform:translateX(0);}"' +
      '+".askns-drawer-frame{flex:1;width:100%;height:100%;border:none;background:#102430;}";' +
      '(hostDoc.head||hostDoc.body).appendChild(st);' +
      'var root=hostDoc.createElement("div");root.id="askns-drawer-root";' +
      'root.innerHTML=' +
      '`<button type="button" class="askns-fab" id="askns-fab-btn" title="${cfg.title}"><span>${cfg.label}</span><span class="askns-fab-badge">${cfg.svg}</span></button>`' +
      '+`<div class="askns-backdrop" id="askns-backdrop"></div>`' +
      '+`<aside class="askns-drawer" id="askns-drawer" aria-label="Ask NetSuite Assistant"><iframe id="askns-drawer-frame" class="askns-drawer-frame" data-src="${cfg.drawerUrl}" title="Ask NetSuite"></iframe></aside>`;' +
      'hostDoc.body.appendChild(root);' +
      'var fab=hostDoc.getElementById("askns-fab-btn");' +
      'var drawer=hostDoc.getElementById("askns-drawer");' +
      'var backdrop=hostDoc.getElementById("askns-backdrop");' +
      'var frame=hostDoc.getElementById("askns-drawer-frame");' +
      'var pendingPrompt=null;' +
      'function openD(p){' +
      'if(!frame.getAttribute("src")){pendingPrompt=p||null;frame.setAttribute("src",frame.getAttribute("data-src"));}' +
      'else if(p&&frame.contentWindow){frame.contentWindow.postMessage({type:"ASKNS_OPEN_PROMPT",prompt:p,context:{source:"dashboard"}},hostWin.location.origin);}' +
      'drawer.classList.add("open");backdrop.classList.add("open");' +
      '}' +
      'function closeD(){drawer.classList.remove("open");backdrop.classList.remove("open");}' +
      'hostWin.__ASKNS_OPEN_DRAWER__=openD;hostWin.__ASKNS_CLOSE_DRAWER__=closeD;' +
      'fab.addEventListener("click",function(){drawer.classList.contains("open")?closeD():openD();});' +
      'backdrop.addEventListener("click",closeD);' +
      'hostDoc.addEventListener("keydown",function(e){if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==="k"){e.preventDefault();drawer.classList.contains("open")?closeD():openD();}if(e.key==="Escape"&&drawer.classList.contains("open")){closeD();}});' +
      'hostWin.addEventListener("message",function(e){if(e.origin!==hostWin.location.origin)return;var d=e.data||{};if(d.type==="ASKNS_READY"&&frame.contentWindow){if(pendingPrompt){var pp=pendingPrompt;pendingPrompt=null;frame.contentWindow.postMessage({type:"ASKNS_OPEN_PROMPT",prompt:pp,context:{source:"dashboard"}},hostWin.location.origin);}}if(d.type==="ASKNS_CLOSE_DRAWER"){closeD();}});' +
      'return root;' +
      '}' +
      'ensureLauncher();' +
      'var openBtn=document.getElementById("askns-pt-open-drawer");' +
      'if(openBtn){openBtn.addEventListener("click",function(){ensureLauncher();if(hostWin.__ASKNS_OPEN_DRAWER__)hostWin.__ASKNS_OPEN_DRAWER__();});}' +
      'var ptForm=document.getElementById("askns-pt-form");' +
      'if(ptForm){ptForm.addEventListener("submit",function(e){if(hostWin.__ASKNS_OPEN_DRAWER__){e.preventDefault();var inp=document.getElementById("askns-pt-input");var val=inp?inp.value.trim():"";if(inp)inp.value="";hostWin.__ASKNS_OPEN_DRAWER__(val||undefined);}});}' +
      'var ptCard=document.getElementById("askns-portlet-card");' +
      'if(ptCard){ptCard.addEventListener("click",function(e){var a=e.target.closest("a[data-askns-prompt]");if(a&&hostWin.__ASKNS_OPEN_DRAWER__){e.preventDefault();hostWin.__ASKNS_OPEN_DRAWER__(a.getAttribute("data-askns-prompt"));}});}' +
      '})();</script>';
  }

  return { render };
});
