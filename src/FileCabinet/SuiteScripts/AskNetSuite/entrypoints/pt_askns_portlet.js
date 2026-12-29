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

  function splitUrlQuery(rawUrl) {
    const s = String(rawUrl || '/workbench');
    const hashIdx = s.indexOf('#');
    const clean = hashIdx >= 0 ? s.slice(0, hashIdx) : s;
    const qIdx = clean.indexOf('?');
    if (qIdx < 0) return { actionPath: clean, params: [] };
    const actionPath = clean.slice(0, qIdx) || '/';
    const qs = clean.slice(qIdx + 1);
    const params = [];
    for (const pair of qs.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const name = decodeURIComponent(eq >= 0 ? pair.slice(0, eq) : pair);
      const value = decodeURIComponent(eq >= 0 ? pair.slice(eq + 1) : '');
      if (name) params.push({ name, value });
    }
    return { actionPath, params };
  }

  function render(params) {
    const portlet = params.portlet;
    const currentUser = runtime.getCurrentUser();
    const rolePolicy = configService.getEffectiveRolePolicy(currentUser);
    const userPref = configService.getUserPref(currentUser.id, rolePolicy.role_id);
    const nsLang = currentUser.getPreference ? currentUser.getPreference({ name: 'LANGUAGE' }) : currentUser.language;
    const lang = i18n.resolveLanguage(userPref.language_override, nsLang);
    const wbUrl = resolveWorkbenchUrl();
    const wbForm = splitUrlQuery(wbUrl);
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

    const hiddenInputsHtml = wbForm.params
      .map((p) => `<input type="hidden" name="${esc(p.name)}" value="${esc(p.value)}" />`)
      .join('');

    const placeholder = lang === 'zh_CN'
      ? '咨询问题：如“查询某客户 360 信息”'
      : 'Ask NetSuite: e.g., Customer 360 overview';
    const askLabel = lang === 'zh_CN' ? '提问' : 'Ask';
    const openDrawerLabel = lang === 'zh_CN' ? '打开侧边助手' : 'Open Assistant';
    const openLabel = lang === 'zh_CN' ? '↗ 完整工作台' : '↗ Workbench';
    const oSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="6.5" width="18" height="11" rx="5.5" stroke="#FFFFFF" stroke-width="2.6"/></svg>';
    const oSvgLg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="6.5" width="18" height="11" rx="5.5" stroke="#FFFFFF" stroke-width="2.5"/></svg>';
    const dashCfg = { drawerUrl, label: 'Ask NetSuite', title: 'Ask NetSuite (Ctrl/Cmd+Shift+K)', svg: oSvgLg };

    // Build ES5 host script body with zero template-literal backticks so it executes reliably in hostDoc
    const hostScriptBody =
      '(function(){' +
      'var p=null;var customExpandedW=0;var customCompactW=0;' +
      'function getEls(){return{d:document.getElementById("askns-drawer"),b:document.getElementById("askns-backdrop"),f:document.getElementById("askns-drawer-frame")};}' +
      'window.__ASKNS_OPEN_DRAWER__=function(prompt){' +
      'var els=getEls();if(!els.d||!els.f)return;' +
      'if(!els.f.getAttribute("src")){p=prompt||null;els.f.setAttribute("src",els.f.getAttribute("data-src")||"");}' +
      'else if(prompt&&els.f.contentWindow){try{els.f.contentWindow.postMessage({type:"ASKNS_OPEN_PROMPT",prompt:prompt,context:{source:"dashboard"}},window.location.origin);}catch(_){}}' +
      'els.d.classList.add("open");if(els.b)els.b.classList.add("open");' +
      '};' +
      'window.__ASKNS_CLOSE_DRAWER__=function(){' +
      'var els=getEls();if(els.d)els.d.classList.remove("open");if(els.b)els.b.classList.remove("open");' +
      '};' +
      'window.__ASKNS_TOGGLE_DRAWER__=function(){' +
      'var els=getEls();if(!els.d)return;' +
      'if(els.d.classList.contains("open")){window.__ASKNS_CLOSE_DRAWER__();}else{window.__ASKNS_OPEN_DRAWER__();}' +
      '};' +
      'if(!window.__ASKNS_LISTENERS_BOUND__){' +
      'window.__ASKNS_LISTENERS_BOUND__=true;' +
      'document.addEventListener("mousedown",function(ev){' +
      'var t=ev.target;if(!t||t.id!=="askns-drawer-resizer")return;' +
      'var els=getEls();if(!els.d)return;' +
      'ev.preventDefault();els.d.classList.add("resizing");if(els.f)els.f.style.pointerEvents="none";' +
      'function onMove(e){var minW=els.d.classList.contains("canvas-expanded")?760:360;var maxW=Math.floor(window.innerWidth*0.96);var w=Math.max(minW,Math.min(maxW,window.innerWidth-e.clientX));els.d.style.width=w+"px";}' +
      'function onUp(){els.d.classList.remove("resizing");if(els.f)els.f.style.pointerEvents="";var cw=Math.round(els.d.getBoundingClientRect().width);if(els.d.classList.contains("canvas-expanded")){customExpandedW=cw;}else{customCompactW=cw;}window.removeEventListener("mousemove",onMove);window.removeEventListener("mouseup",onUp);}' +
      'window.addEventListener("mousemove",onMove);window.addEventListener("mouseup",onUp);' +
      '});' +
      'document.addEventListener("keydown",function(e){' +
      'if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key&&e.key.toLowerCase()==="k"){e.preventDefault();if(window.__ASKNS_TOGGLE_DRAWER__)window.__ASKNS_TOGGLE_DRAWER__();}' +
      'if(e.key==="Escape"&&window.__ASKNS_CLOSE_DRAWER__){window.__ASKNS_CLOSE_DRAWER__();}' +
      '});' +
      'window.addEventListener("message",function(e){' +
      'if(e.origin!==window.location.origin)return;' +
      'var d=e.data||{};var els=getEls();' +
      'if(d.type==="ASKNS_READY"&&els.f&&els.f.contentWindow&&p){var pp=p;p=null;try{els.f.contentWindow.postMessage({type:"ASKNS_OPEN_PROMPT",prompt:pp,context:{source:"dashboard"}},window.location.origin);}catch(_){}}' +
      'if(d.type==="ASKNS_CLOSE_DRAWER"&&window.__ASKNS_CLOSE_DRAWER__){window.__ASKNS_CLOSE_DRAWER__();}' +
      'if(d.type==="ASKNS_DRAWER_RESIZE"&&els.d){if(d.canvasOpen){els.d.classList.add("canvas-expanded");if(customExpandedW>=760){els.d.style.width=Math.min(customExpandedW,Math.floor(window.innerWidth*0.96))+"px";}else{els.d.style.width="";}}else{els.d.classList.remove("canvas-expanded");if(customCompactW>=360){els.d.style.width=Math.min(customCompactW,Math.floor(window.innerWidth*0.92))+"px";}else{els.d.style.width="";}}}' +
      '});' +
      '}' +
      '})();';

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
      `<form id="askns-pt-form" action="${esc(wbForm.actionPath)}" method="GET" style="display:flex;gap:8px;margin-bottom:8px;">` +
      hiddenInputsHtml +
      `<input type="text" id="askns-pt-input" name="prompt" placeholder="${esc(placeholder)}" style="flex:1;padding:8px 11px;border:1px solid #C8D3DA;border-radius:8px;font-size:13px;background:#FBFDFE;color:#142834;" />` +
      `<button type="submit" style="padding:8px 15px;border:none;border-radius:8px;background:#102430;color:#FFFFFF;font-size:13px;font-weight:600;cursor:pointer;">${esc(askLabel)}</button>` +
      '</form>' +
      `<div style="margin-top:4px;">${chipsHtml}</div>` +
      `<div style="margin-top:8px;font-size:11px;color:#627481;">${esc(lang === 'zh_CN' ? '已自动挂载首页右下角悬浮按钮，按 Ctrl/Cmd+Shift+K 可随时唤起。' : 'Floating dock launcher attached to bottom-right. Press Ctrl/Cmd+Shift+K anytime.')}</div>` +
      '</div></div>' +
      '<script>(function(){' +
      'var cfg=' + safeJsonForInline(dashCfg) + ';' +
      'var hostCode=' + safeJsonForInline(hostScriptBody) + ';' +
      'function getHost(){' +
      'var candidates=[];' +
      'try{if(window.top&&window.top!==window)candidates.push(window.top);}catch(_){}' +
      'try{if(window.parent&&window.parent!==window&&candidates.indexOf(window.parent)<0)candidates.push(window.parent);}catch(_){}' +
      'candidates.push(window);' +
      'for(var i=0;i<candidates.length;i++){try{if(candidates[i].document&&candidates[i].document.body){return{win:candidates[i],doc:candidates[i].document};}}catch(_){}}' +
      'return{win:window,doc:document};' +
      '}' +
      'function escAttr(v){return String(v||"").replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}' +
      'function mount(){' +
      'var h=getHost();var doc=h.doc;' +
      'var oldRoot=doc.getElementById("askns-drawer-root");if(oldRoot&&oldRoot.parentNode)oldRoot.parentNode.removeChild(oldRoot);' +
      'var oldStyle=doc.getElementById("askns-dock-style");if(oldStyle&&oldStyle.parentNode)oldStyle.parentNode.removeChild(oldStyle);' +
      'var oldScript=doc.getElementById("askns-host-script");if(oldScript&&oldScript.parentNode)oldScript.parentNode.removeChild(oldScript);' +
      'var st=doc.createElement("style");st.id="askns-dock-style";' +
      'st.textContent=".askns-fab{position:fixed;right:18px;bottom:16px;z-index:2147483000;display:inline-flex;align-items:center;gap:10px;padding:5px 6px 5px 12px;border:1px solid rgba(255,255,255,0.16);border-radius:12px;background:#15232E;color:#F4F7F9;font-family:system-ui,-apple-system,sans-serif;font-size:12.5px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,0.34);cursor:pointer;transition:transform .16s ease,box-shadow .16s ease;}"' +
      '+".askns-fab:hover{transform:translateY(-2px);box-shadow:0 14px 34px rgba(0,0,0,0.42);}"' +
      '+".askns-fab-badge{display:inline-flex;width:30px;height:30px;border-radius:8px;background:#C74634;color:#fff;align-items:center;justify-content:center;}"' +
      '+".askns-backdrop{display:none;position:fixed;inset:0;background:rgba(8,18,26,0.38);z-index:2147483001;}"' +
      '+".askns-backdrop.open{display:block;}"' +
      '+".askns-drawer{position:fixed;top:0;right:0;width:440px;max-width:96vw;height:100vh;background:#102430;z-index:2147483002;box-shadow:-16px 0 42px rgba(6,15,22,0.45);transform:translateX(100%);transition:transform .24s cubic-bezier(.22,.61,.36,1),width .28s cubic-bezier(.22,.61,.36,1);display:flex;flex-direction:column;border-left:1px solid rgba(255,255,255,0.14);}"' +
      '+".askns-drawer.canvas-expanded{width:min(1180px,94vw);}"' +
      '+".askns-drawer.resizing{transition:none;}"' +
      '+".askns-drawer-resizer{position:absolute;top:0;left:0;bottom:0;width:6px;cursor:ew-resize;z-index:10;background:transparent;transition:background .15s ease;}"' +
      '+".askns-drawer-resizer:hover,.askns-drawer.resizing .askns-drawer-resizer{background:rgba(224,90,71,0.55);}"' +
      '+".askns-drawer.open{transform:translateX(0);}"' +
      '+".askns-drawer-frame{flex:1;width:100%;height:100%;border:none;background:#102430;}";' +
      '(doc.head||doc.body).appendChild(st);' +
      'var root=doc.createElement("div");root.id="askns-drawer-root";' +
      'root.innerHTML="<button type=\\"button\\" class=\\"askns-fab\\" id=\\"askns-fab-btn\\" title=\\""+escAttr(cfg.title)+"\\" onclick=\\"if(window.__ASKNS_TOGGLE_DRAWER__)window.__ASKNS_TOGGLE_DRAWER__();\\"><span>"+escAttr(cfg.label)+"</span><span class=\\"askns-fab-badge\\">"+cfg.svg+"</span></button>"' +
      '+"<div class=\\"askns-backdrop\\" id=\\"askns-backdrop\\" onclick=\\"if(window.__ASKNS_CLOSE_DRAWER__)window.__ASKNS_CLOSE_DRAWER__();\\"></div>"' +
      '+"<aside class=\\"askns-drawer\\" id=\\"askns-drawer\\" aria-label=\\"Ask NetSuite Assistant\\"><div class=\\"askns-drawer-resizer\\" id=\\"askns-drawer-resizer\\" title=\\"拖动调整宽度\\"></div><iframe id=\\"askns-drawer-frame\\" class=\\"askns-drawer-frame\\" data-src=\\""+escAttr(cfg.drawerUrl)+"\\" title=\\"Ask NetSuite\\"></iframe></aside>";' +
      'doc.body.appendChild(root);' +
      'var sc=doc.createElement("script");sc.id="askns-host-script";sc.textContent=hostCode;doc.body.appendChild(sc);' +
      'return h;' +
      '}' +
      'mount();' +
      'var openBtn=document.getElementById("askns-pt-open-drawer");' +
      'if(openBtn){openBtn.addEventListener("click",function(){var h=getHost();if(!h.win.__ASKNS_OPEN_DRAWER__)mount();if(h.win.__ASKNS_OPEN_DRAWER__)h.win.__ASKNS_OPEN_DRAWER__();});}' +
      'var ptForm=document.getElementById("askns-pt-form");' +
      'if(ptForm){ptForm.addEventListener("submit",function(e){var h=getHost();if(!h.win.__ASKNS_OPEN_DRAWER__)mount();if(h.win.__ASKNS_OPEN_DRAWER__){e.preventDefault();var inp=document.getElementById("askns-pt-input");var val=inp?inp.value.trim():"";if(inp)inp.value="";h.win.__ASKNS_OPEN_DRAWER__(val||undefined);}});}' +
      'var ptCard=document.getElementById("askns-portlet-card");' +
      'if(ptCard){ptCard.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[data-askns-prompt]"):null;if(a){var h=getHost();if(!h.win.__ASKNS_OPEN_DRAWER__)mount();if(h.win.__ASKNS_OPEN_DRAWER__){e.preventDefault();h.win.__ASKNS_OPEN_DRAWER__(a.getAttribute("data-askns-prompt"));}}});}' +
      '})();</script>';
  }

  return { render };
});
