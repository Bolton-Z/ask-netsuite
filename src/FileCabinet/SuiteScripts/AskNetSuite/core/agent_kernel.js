/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define([
  'N/runtime', 'N/file', 'N/documentCapture', 'N/log',
  './config_service', './llm_gateway', './skill_manager', './session_store',
  './kb_service', './canvas_builder', './action_manager', '../tools/tool_registry', './i18n'
], (runtime, file, documentCapture, log, configService, llmGateway, skillManager, sessionStore, kbService, canvasBuilder, actionManager, toolRegistry, i18n) => {

  function extractStructuredJson(text) {
    const s = String(text || '');
    const m = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = m ? m[1].trim() : null;
    if (candidate && candidate.startsWith('{')) {
      try { return JSON.parse(candidate); } catch (_) { /* ignore */ }
    }
    return null;
  }

  function handleAttachment(attachment, lang) {
    if (!attachment || !attachment.name) return { note: '', imageFile: null, imageData: null };
    const name = String(attachment.name);
    if (/\.(png|jpe?g|webp)$/i.test(name)) {
      const base64 = String(attachment.base64 || '').replace(/^data:[^;]+;base64,/, '');
      if (base64.length > 3 * 1024 * 1024) {
        return { note: '[图片超过 2MB 上限，已跳过]', imageFile: null, imageData: null };
      }
      const imgFile = file.create({ name, fileType: /\.png$/i.test(name) ? file.Type.PNGIMAGE : file.Type.JPGIMAGE, contents: base64 });
      return {
        note: `[已附带图片: ${name}]`,
        imageFile: imgFile,
        imageData: { mimeType: attachment.mimeType || 'image/png', base64 }
      };
    }
    if (/\.(txt|md|markdown|csv|json|xml|js)$/i.test(name)) {
      const textContent = String(attachment.content || '').slice(0, 20000);
      return { note: `[附带文件内容: ${name}]\n${textContent}`, imageFile: null, imageData: null };
    }
    if (/\.pdf$/i.test(name)) {
      if (runtime.isFeatureInEffect({ feature: 'DOCUMENTCAPTURE' }) && attachment.fileId) {
        try {
          const pdfText = documentCapture.documentToText({ file: attachment.fileId });
          return { note: `[PDF 识别内容: ${name}]\n${String(pdfText || '').slice(0, 15000)}`, imageFile: null, imageData: null };
        } catch (e) {
          return { note: `[PDF 识别失败: ${e.message}]`, imageFile: null, imageData: null };
        }
      }
      return { note: lang === 'en_US' ? `[PDF "${name}" skipped: enable N/documentCapture or attach TXT/CSV/Image]` : `[PDF「${name}」暂未解析：当前账号未启用原生 N/documentCapture，建议转为图片或 TXT/CSV 上传]`, imageFile: null, imageData: null };
    }
    if (/\.(docx?|xlsx?|pptx?)$/i.test(name)) {
      return { note: lang === 'en_US' ? `[${name} not supported in v1; please export as CSV/TXT/PDF/Image]` : `[V1 不支持解析 Office 二进制格式 ${name}，请另存为 CSV/TXT 或截图上传]`, imageFile: null, imageData: null };
    }
    return { note: '', imageFile: null, imageData: null };
  }

  function selectToolsForTurn(allAllowedTools, userText, skill, context) {
    const byName = new Map();
    for (const t of allAllowedTools) byName.set(t.name, t);
    const chosen = [];
    const seen = new Set();
    const add = (name) => {
      if (byName.has(name) && !seen.has(name)) {
        seen.add(name);
        chosen.push(byName.get(name));
      }
    };

    const text = String(userText || '');
    const ctxType = context && context.recordType ? String(context.recordType).toLowerCase() : '';
    const skillTools = skill && Array.isArray(skill.recommended_tools) ? skill.recommended_tools : [];
    for (const st of skillTools) add(st);

    const wantsFulfillmentStatus = /发货|履行|出库|物流|订单|fulfill|ship|sales\s*order|so\d/i.test(text) || ctxType === 'salesorder';
    if (wantsFulfillmentStatus) {
      add('get_order_fulfillment_status');
    }

    if (/saved\s*search|保存搜索|schema|表结构|字段列表|custom\s*field/i.test(text)) {
      add('list_saved_searches');
      add('run_saved_search');
      add('discover_schema');
    }
    const readOnlyFulfillmentQuery = /(发货情况|发货状态|履行情况|履行状态|是否发货|发没发|物流|出库情况)/i.test(text)
      && !/(新建|创建|修改|更新|编辑|转换|转发货|转开票|转发票|开票|草稿|保存搜索|saved\s*search|create|update|edit|transform|convert|draft)/i.test(text);
    if (!readOnlyFulfillmentQuery && /新建|创建|修改|更新|编辑|转换|开票|发货|出库|草稿|保存搜索|saved\s*search|create|update|edit|transform|convert|fulfill|draft/i.test(text)) {
      add('propose_create_record');
      add('propose_transform_record');
      add('propose_update_record');
      add('propose_create_saved_search');
    }
    if (/sdf|xml|脚本|工作流|自定义字段|表单|日志|错误|诊断|script|workflow|custom\s*field|form|diagnos|log/i.test(text)) {
      add('propose_suitescript');
      add('generate_sdf_change_pack');
      add('diagnose_script_logs');
    }

    const coreRead = ['get_customer_360', 'search_records', 'run_suiteql', 'get_record_detail', 'search_knowledge_base', 'navigate_netsuite'];
    for (const name of coreRead) add(name);

    return chosen.slice(0, 8);
  }

  function buildPreamble({ currentUser, rolePolicy, lang, skill, userPref, context, kbDocs, userText, usingTools }) {
    const isSim = configService.isLocalSimulator();
    const lines = [
      lang === 'en_US'
        ? `You are Ask NetSuite, an Ask Oracle-inspired enterprise ERP AI assistant embedded inside NetSuite Classic UI.`
        : `你是 Ask NetSuite，嵌入在 NetSuite Classic UI 中的企业级 ERP AI 助手（对标 Ask Oracle）。`,
      `Current User: ${currentUser.name || currentUser.id} | Role: ${rolePolicy.role_name || rolePolicy.role_id} | Write: ${rolePolicy.can_write_records} | SaveSearch: ${rolePolicy.can_save_search} | AdminStudio: ${rolePolicy.can_admin_studio}`,
      lang === 'en_US'
        ? 'You HAVE live access to this NetSuite account via your tools (`get_customer_360`, `get_order_fulfillment_status`, `search_records`, `run_suiteql`, `get_record_detail`, `search_knowledge_base`). For ANY question about customers, vendors, items, orders, fulfillments/shipping, invoices, balances, credit limits, inventory, or KPIs, you MUST call the appropriate tool FIRST. NEVER guess or claim you cannot query data without calling a tool first. Prefer `get_customer_360` for customer 360 / credit / orders / invoices inquiries; prefer `get_order_fulfillment_status` for sales order fulfillment/shipping status; prefer `search_records` to find records by name/number; use `run_suiteql` for aggregate analytics. When the user says "this customer"/"this order", ALWAYS use `Current Page Context` (`recordType`, `recordId`, `tranId`, `entityName`). For `propose_create_record` on transactions, put header fields (`entity`, `memo`, `location`, `trandate`) in `fields` and line arrays (e.g. `{"item":[{"item":<id>,"quantity":<qty>}]}`) in `sublists`. For any write/save action, NEVER claim it executed before the user approves the Pending Action card.'
        : '请优先使用简体中文回答。你可以通过工具直接查询当前 NetSuite 账号的实时数据（`get_customer_360`、`get_order_fulfillment_status`、`search_records`、`run_suiteql`、`get_record_detail`、`search_knowledge_base`）。凡是涉及客户、供应商、商品、订单、发货/履行、发票、余额、信用额度、库存或业务指标的问题，**必须先调用工具查询**，严禁在不调用工具的情况下回答“无法查询”。查客户 360/信用/订单/发票优先用 `get_customer_360`；查销售订单发货/履行进度优先用 `get_order_fulfillment_status`；按名称或单号找记录优先用 `search_records`；汇总分析用 `run_suiteql`。当用户提到“该客户/当前客户/该订单/当前订单”时，**必须优先使用 Current Page Context 中的 `recordType`、`recordId`、`tranId`、`entityName`**。调用 `propose_create_record` 创建单据时，表头字段（`entity`、`memo`、`location`、`trandate`）放在 `fields`，行明细（如 `{"item":[{"item":<id>,"quantity":<qty>}]}`）放在 `sublists`。任何新建/修改单据、保存 Saved Search、写脚本的操作都必须走审批卡待用户确认。'
    ];
    if (!isSim) {
      lines.push(
        "SuiteQL tips: customer(id, entityid, companyname, altname, creditlimit, balancesearch, overduebalancesearch, unbilledorderssearch, oncredithold) — do NOT use balance/overduebalance on customer; transaction(id, tranid, type, entity, trandate, BUILTIN.DF(status) AS status, foreigntotal, memo); type in ('SalesOrd','CustInvc','PurchOrd','VendBill','ItemShip','Journal'). Do NOT use entityname or days_overdue. Booleans MUST be 'T'/'F' (e.g. isinactive = 'F', NEVER TRUE/FALSE), and NEVER use LIMIT (use FETCH FIRST N ROWS ONLY). To query warehouses/locations, subsidiaries, departments, classes, currencies, accounts, or terms, prefer search_records(recordType='location'|'subsidiary'|'department'|'class'|'currency'|'account'|'term'). Use get_order_fulfillment_status for sales order fulfillment/shipping status."
      );
    }
    if (context && context.recordType) {
      lines.push(`Current Page Context: recordType=${context.recordType}, recordId=${context.recordId || ''}, tranId=${context.tranId || ''}, entityName=${context.entityName || ''}, searchId=${context.searchId || ''}`);
    }
    if (skill) {
      lines.push(`Active Skill [${skill.name}]: ${skill.instructions}`);
    }
    if (userPref && userPref.custom_instructions) {
      lines.push(`User Custom Instructions:\n${userPref.custom_instructions}`);
    }
    if (kbDocs && kbDocs.length) {
      if (usingTools) {
        const wantsPolicy = /sop|政策|流程|规范|帮助|指南|checklist|制度|知识库|手册/i.test(String(userText || ''));
        const titles = kbDocs.map((d) => d.title).join(', ');
        lines.push(`Available Knowledge Base Docs (call search_knowledge_base for full details): ${titles}`);
        if (wantsPolicy) {
          const excerpts = kbDocs.map((d) => `[${d.title}]: ${String(d.data || '').slice(0, 500)}`).join('\n');
          lines.push(`Relevant KB Excerpts:\n${excerpts}`);
        }
      } else {
        lines.push(`Relevant Knowledge Base docs are attached; cite them when applicable.`);
      }
    }
    return lines.join('\n\n');
  }

  function buildToolFallbackSummary(toolTrace, lastRows, lastMeta, lastCustomer360, lastFulfillment) {
    const lines = ['已完成 ERP 工具查询（大模型二次总结阶段出现异常，以下为原始查询摘要）：'];
    if (lastFulfillment && lastFulfillment.summary) {
      const s = lastFulfillment.summary;
      lines.push(`- 销售订单：**${s.matchedOrder}**（客户：${s.customer || '—'}）`);
      lines.push(`- 当前状态：**${s.status || '—'}**`);
      lines.push(`- 履行数量：订购 ${s.totalOrderedQty} | 已发货 ${s.totalFulfilledQty} | 待发货 ${s.remainingToFulfillQty} | 关联发货单 ${s.fulfillmentCount} 张`);
    } else if (lastCustomer360 && lastCustomer360.summary) {
      const s = lastCustomer360.summary;
      lines.push(`- 客户：**${s.displayName}**`);
      lines.push(`- 信用额度：${s.creditLimit} | 当前余额：${s.balance} | 逾期余额：${s.overdueBalance} | 未开票订单：${s.unbilledOrders}`);
      lines.push(`- 关联单据：共 ${s.transactionCount} 条（销售订单 ${s.salesOrderCount}、发票 ${s.invoiceCount}、未结发票 ${s.openInvoiceCount}、逾期发票 ${s.overdueInvoiceCount}）`);
    } else if (lastRows && lastRows.length) {
      lines.push(`- ${lastMeta && lastMeta.title ? lastMeta.title : '查询结果'}：共返回 **${lastRows.length}** 条记录，请点击「打开 AI Canvas」查看完整明细。`);
    } else {
      for (const t of toolTrace) {
        lines.push(`- \`${t.name}\`: ${t.ok ? `成功 (${t.rowCount ?? 0} 条)` : `失败 (${t.error || 'error'})`}`);
      }
    }
    return lines.join('\n');
  }

  function handleChatTurn({ currentUser, rolePolicy, payload, context }) {
    const startGov = runtime.getCurrentScript().getRemainingUsage();
    const settings = configService.getSettings();
    const userPref = configService.getUserPref(currentUser.id, rolePolicy.role_id);
    const nsLang = currentUser.getPreference ? currentUser.getPreference({ name: 'LANGUAGE' }) : currentUser.language;
    const lang = i18n.resolveLanguage(userPref.language_override, nsLang);

    if (!rolePolicy.can_access) {
      throw Object.assign(new Error(i18n.t(lang, 'accessDenied')), { code: 'FORBIDDEN' });
    }
    const rl = configService.checkRateLimit(currentUser.id, rolePolicy.hourly_rate_limit);
    if (!rl.allowed) {
      throw Object.assign(new Error(i18n.t(lang, 'rateLimitExceeded')), { code: 'RATE_LIMIT' });
    }

    const userText = String(payload.message || '').trim();
    if (!userText && !payload.attachment) {
      throw Object.assign(new Error('Message cannot be empty'), { code: 'EMPTY_MESSAGE' });
    }

    // Resolve or create session
    let session;
    let previousCanvasVersion = 0;
    if (payload.sessionId) {
      const existing = sessionStore.getSession(payload.sessionId, currentUser);
      session = existing.session;
      for (const m of existing.messages) {
        if (m.canvas && m.canvas.version > previousCanvasVersion) previousCanvasVersion = m.canvas.version;
      }
    } else {
      session = sessionStore.createSession(currentUser, {
        title: (userText || '新对话').slice(0, 32),
        groupName: payload.groupName || '',
        context: context || {}
      });
    }

    const att = handleAttachment(payload.attachment, lang);
    const effectivePrompt = att.note ? `${userText}\n\n${att.note}` : userText;
    const userMessage = sessionStore.appendMessage(session.id, currentUser, { role: 'USER', content: userText || `[附件] ${payload.attachment?.name || ''}` });

    const skill = payload.skillCode ? skillManager.getSkillByCode(payload.skillCode) : null;
    const kbDocs = kbService.retrieveRelevantDocs(`${userText} ${skill ? skill.name : ''}`, currentUser, { maxDocs: 3 });
    const allAllowedTools = toolRegistry.getToolsForPolicy(rolePolicy);
    let tools = selectToolsForTurn(allAllowedTools, userText, skill, context || session.context);
    const chatHistory = sessionStore.getRecentHistory(session.id, currentUser, { maxTurns: 10, maxChars: 5000 }).slice(0, -1);

    const preamble = buildPreamble({
      currentUser,
      rolePolicy,
      lang,
      skill,
      userPref,
      context: context || session.context,
      kbDocs,
      userText,
      usingTools: tools.length > 0
    });
    const provider = llmGateway.resolveProvider(payload.providerId);
    const maxRounds = provider.provider_type === 'NS_LLM'
      ? Math.min(3, settings.max_tool_rounds || 3)
      : Math.min(5, Math.max(settings.max_tool_rounds || 3, 5));
    const govFloor = settings.gov_floor || 200;

    const toolTrace = [];
    const llmFallbackErrors = [];
    let pendingAction = null;
    let sdfPack = null;
    let canvasArtifact = null;
    let lastSqlRows = null;
    let lastSqlMeta = null;
    let lastResultMatched = true;
    let lastCustomer360 = null;
    let lastFulfillment = null;
    let citations = [];
    let circuitBroken = false;
    let fallbackReason = '';
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let llmRes = null;

    const execCtx = { currentUser, rolePolicy, sessionId: session.id };

    const callOptions = {
      providerId: payload.providerId,
      preamble,
      prompt: effectivePrompt,
      chatHistory,
      tools,
      // Do NOT send documents alongside tools on N/llm to avoid Cohere RAG-only mode or UNEXPECTED_ERROR
      documents: tools.length === 0 ? kbDocs.map((d) => ({ id: d.id, data: d.data })) : undefined,
      effort: payload.effort || userPref.default_effort || 'AUTO',
      imageFile: att.imageFile,
      imageData: att.imageData,
      maxTokens: 1800
    };

    if (runtime.getCurrentScript().getRemainingUsage() < 100 && provider.provider_type === 'NS_LLM') {
      circuitBroken = true;
      llmRes = { text: '', toolCalls: [], citations: [], provider: provider.name, providerType: provider.provider_type, model: provider.model_id };
    } else {
      try {
        llmRes = llmGateway.generate(callOptions);
        if (llmRes.fallbackNeeded === 'REDUCE_TOOLS' || llmRes.fallbackNeeded === 'STRUCTURED_TOOLS') {
          llmFallbackErrors.push({ stage: 'round1_full_tools', code: llmRes.errorCode || 'TOOL_ERROR', message: llmRes.error || '' });
          const minimalTools = allAllowedTools.filter((t) => ['get_customer_360', 'search_records', 'run_suiteql'].includes(t.name));
          tools = minimalTools;
          llmRes = llmGateway.generate(Object.assign({}, callOptions, {
            tools: minimalTools,
            chatHistory: [],
            documents: undefined
          }));
          if (llmRes.fallbackNeeded === 'REDUCE_TOOLS' || llmRes.fallbackNeeded === 'STRUCTURED_TOOLS') {
            llmFallbackErrors.push({ stage: 'round1_minimal_tools', code: llmRes.errorCode || 'TOOL_ERROR', message: llmRes.error || '' });
            fallbackReason = `${llmRes.errorCode || 'TOOL_ERROR'}: ${llmRes.error || 'Fell back to non-tool mode'}`;
            tools = [];
            llmRes = llmGateway.generate(Object.assign({}, callOptions, {
              tools: undefined,
              documents: kbDocs.map((d) => ({ id: d.id, data: d.data }))
            }));
          }
        }
      } catch (e) {
        log.error('Initial LLM turn failed', e.message);
        throw e;
      }
    }

    if (llmRes.fallbackReason && !fallbackReason) fallbackReason = llmRes.fallbackReason;
    if (llmRes.usage) {
      totalPromptTokens += llmRes.usage.promptTokens || 0;
      totalCompletionTokens += llmRes.usage.completionTokens || 0;
    }
    if (Array.isArray(llmRes.citations) && llmRes.citations.length) citations = llmRes.citations;

    const tryPlainTextSynthesis = (toolResults) => {
      if (runtime.getCurrentScript().getRemainingUsage() < govFloor) return null;
      try {
        const compactResults = toolTrace.map((t, idx) => ({
          tool: t.name,
          ok: t.ok,
          rowCount: t.rowCount,
          error: t.error,
          result: toolResults[idx] && toolResults[idx].outputs ? toolResults[idx].outputs[0] : undefined
        }));
        const synthPrompt = lang === 'en_US'
          ? `User request: ${userText}\n\nERP tool execution results (JSON):\n${JSON.stringify(compactResults).slice(0, 8000)}\n\nSummarize the results clearly for the user based strictly on the JSON above. Do not call tools or fabricate data.`
          : `用户问题：${userText}\n\nERP 工具查询结果（JSON）：\n${JSON.stringify(compactResults).slice(0, 8000)}\n\n请严格依据上述工具返回数据，用清晰简洁的简体中文直接回答用户问题。不要再调用工具，也不要编造不存在的数据。`;
        const synthRes = llmGateway.generate({
          providerId: payload.providerId,
          preamble,
          prompt: synthPrompt,
          chatHistory: [],
          tools: undefined,
          toolResults: undefined,
          documents: undefined,
          effort: payload.effort || userPref.default_effort || 'AUTO',
          maxTokens: 1500
        });
        if (synthRes && !synthRes.fallbackNeeded && synthRes.text) {
          if (synthRes.usage) {
            totalPromptTokens += synthRes.usage.promptTokens || 0;
            totalCompletionTokens += synthRes.usage.completionTokens || 0;
          }
          if (Array.isArray(synthRes.citations) && synthRes.citations.length) citations = synthRes.citations;
          return Object.assign({}, synthRes, { toolCalls: [] });
        }
      } catch (synthErr) {
        log.error('Plain-text synthesis fallback failed', synthErr.message);
        llmFallbackErrors.push({ stage: 'plain_text_synthesis', code: synthErr.name || 'ERROR', message: synthErr.message });
      }
      return null;
    };

    let round = 0;
    let historyForLoop = llmRes.chatHistory || chatHistory;
    while (llmRes.toolCalls && llmRes.toolCalls.length > 0 && round < maxRounds) {
      const govRem = runtime.getCurrentScript().getRemainingUsage();
      if (govRem < govFloor) {
        circuitBroken = true;
        break;
      }
      round++;
      const toolResults = [];
      for (const tc of llmRes.toolCalls) {
        const result = toolRegistry.executeTool(tc.name, tc.parameters || {}, execCtx);
        toolTrace.push({
          round,
          name: tc.name,
          parameters: tc.parameters || {},
          ok: result.ok !== false,
          rowCount: result.rowCount !== undefined ? result.rowCount : undefined,
          sql: result.sql || undefined,
          error: result.error || undefined
        });
        if (result.pendingAction) pendingAction = result.pendingAction;
        if (result.sdfPack) sdfPack = result.sdfPack;
        if (tc.name === 'get_customer_360' && result.ok && result.matched) {
          lastCustomer360 = result;
        }
        if (tc.name === 'get_order_fulfillment_status' && result.ok && result.matched !== false) {
          lastFulfillment = result;
        }
        if (result.ok && Array.isArray(result.rows) && result.rows.length > 0) {
          lastSqlRows = result.rows;
          lastResultMatched = result.matched !== false;
          lastSqlMeta = { sql: result.sql || '', title: result.purpose || result.title || (skill ? skill.name : '查询分析画布') };
        }
        toolResults.push({ name: tc.name, rawCall: tc.rawCall, parameters: tc.parameters || {}, outputs: [result] });
      }

      // Check governance floor before follow-up LLM call
      if (runtime.getCurrentScript().getRemainingUsage() < govFloor) {
        circuitBroken = true;
        break;
      }

      try {
        const followUp = llmGateway.generate({
          providerId: payload.providerId,
          preamble,
          chatHistory: historyForLoop,
          isNativeChatHistory: provider.provider_type === 'NS_LLM' && Array.isArray(llmRes.chatHistory) && llmRes.chatHistory.length > 0,
          tools,
          toolResults,
          effort: payload.effort || userPref.default_effort || 'AUTO',
          maxTokens: 1800
        });
        if (followUp.fallbackNeeded) {
          llmFallbackErrors.push({ stage: `round${round + 1}_followup`, code: followUp.errorCode || 'TOOL_ERROR', message: followUp.error || '' });
          fallbackReason = fallbackReason || `${followUp.errorCode || 'TOOL_ERROR'}: ${followUp.error || ''}`;
          const synthesized = tryPlainTextSynthesis(toolResults);
          llmRes = synthesized || Object.assign({}, followUp, {
            text: buildToolFallbackSummary(toolTrace, lastSqlRows, lastSqlMeta, lastCustomer360, lastFulfillment),
            toolCalls: []
          });
          break;
        }
        llmRes = followUp;
      } catch (followErr) {
        log.error('Follow-up LLM turn failed after tool execution', followErr.message);
        llmFallbackErrors.push({ stage: `round${round + 1}_followup`, code: followErr.name || 'ERROR', message: followErr.message });
        fallbackReason = fallbackReason || followErr.message;
        const synthesized = tryPlainTextSynthesis(toolResults);
        llmRes = synthesized || Object.assign({}, llmRes, {
          text: buildToolFallbackSummary(toolTrace, lastSqlRows, lastSqlMeta, lastCustomer360, lastFulfillment),
          toolCalls: []
        });
        break;
      }

      if (llmRes.usage) {
        totalPromptTokens += llmRes.usage.promptTokens || 0;
        totalCompletionTokens += llmRes.usage.completionTokens || 0;
      }
      if (Array.isArray(llmRes.citations) && llmRes.citations.length) citations = llmRes.citations;
      if (llmRes.chatHistory) historyForLoop = llmRes.chatHistory;
    }

    let finalText = llmRes.text || '';
    if (circuitBroken) {
      finalText = `${i18n.t(lang, 'govCircuitBreak')}\n\n${finalText || (lastSqlRows ? `已成功获取 ${lastSqlRows.length} 条 ERP 记录，请在 AI Canvas 中查看完整数据与图表。` : '已完成前序工具查询。')}`;
    }

    // Parse optional structured canvas/options embedded by model, else auto-build Canvas for tabular/analytics results
    const structured = extractStructuredJson(finalText);
    if (structured && structured.canvas) {
      canvasArtifact = canvasBuilder.normalizeCanvas(structured.canvas, { version: previousCanvasVersion + 1, sourceSql: lastSqlMeta ? lastSqlMeta.sql : '' });
    } else if (lastSqlRows && lastSqlRows.length > 0 && lastResultMatched && ((skill && skill.output_mode === 'CANVAS') || lastCustomer360 || lastFulfillment || lastSqlRows.length >= 2 || /图|canvas|chart|分析|汇总|逾期|预警|排行|360/i.test(userText))) {
      canvasArtifact = canvasBuilder.buildAutoCanvasFromQuery({
        title: lastSqlMeta.title,
        summary: `基于实时 ERP 查询共返回 ${lastSqlRows.length} 条记录`,
        rows: lastSqlRows,
        sql: lastSqlMeta.sql,
        previousVersion: previousCanvasVersion
      });
    }

    const suggestedOptions = (structured && Array.isArray(structured.suggestedOptions))
      ? structured.suggestedOptions.slice(0, 4)
      : (pendingAction ? [] : (canvasArtifact ? ['导出 CSV', '再按金额降序细看前 3 项', '生成对应的 Saved Search'] : []));

    const quota = llmGateway.getQuotaStatus();
    const govUsed = Math.max(0, startGov - runtime.getCurrentScript().getRemainingUsage());
    const compactTrace = toolTrace.map((t) => ({
      round: t.round,
      name: t.name,
      parameters: t.parameters,
      ok: t.ok,
      rowCount: t.rowCount,
      error: t.error
    }));
    const explanation = {
      api: llmRes.providerType === 'NS_LLM' ? 'N/llm' : `N/https (${llmRes.providerType})`,
      provider: llmRes.provider,
      model: llmRes.model,
      fallbackUsed: Boolean(llmRes.fallbackUsed || fallbackReason),
      fallbackReason: fallbackReason || undefined,
      circuitBroken,
      visionUsed: Boolean(llmRes.visionNote),
      toolRounds: round,
      toolsOffered: tools.map((t) => t.name),
      toolTrace: compactTrace,
      errors: llmFallbackErrors.length ? llmFallbackErrors : undefined,
      sqlQueries: toolTrace.filter((t) => t.sql).map((t) => t.sql),
      kbDocsUsed: kbDocs.map((d) => ({ id: d.id, title: d.title, fileId: d.fileId })),
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
      govUsed,
      govRemaining: runtime.getCurrentScript().getRemainingUsage(),
      aiUnitsRemaining: quota.aiUnitsRemaining
    };

    const assistantMessage = sessionStore.appendMessage(session.id, currentUser, {
      role: 'ASSISTANT',
      content: finalText || (pendingAction ? `已为您生成「${pendingAction.preview.title}」审批预览卡，请核对后点击确认执行。` : (sdfPack ? `已生成 **${sdfPack.title}**，可直接预览文件并下载 ZIP。` : '已完成处理。')),
      canvas: canvasArtifact,
      explanation,
      citations,
      tool_trace: toolTrace,
      suggestedOptions,
      pendingAction,
      sdfPack
    });

    actionManager.writeAuditLog({
      user_id: currentUser.id,
      role_id: rolePolicy.role_id,
      subsidiary_id: currentUser.subsidiary,
      action_type: 'CHAT_TURN',
      provider_name: llmRes.provider,
      model_id: llmRes.model,
      prompt_tokens: totalPromptTokens,
      completion_tokens: totalCompletionTokens,
      gov_used: govUsed,
      ai_units_remaining: quota.aiUnitsRemaining,
      summary: userText.slice(0, 120),
      target_ref: session.id,
      status: circuitBroken ? 'CIRCUIT_BREAK' : 'OK'
    });

    return {
      session,
      userMessage,
      assistantMessage,
      canvas: canvasArtifact,
      pendingAction,
      sdfPack,
      explanation,
      telemetry: explanation,
      suggestedOptions
    };
  }

  return { handleChatTurn };
});
