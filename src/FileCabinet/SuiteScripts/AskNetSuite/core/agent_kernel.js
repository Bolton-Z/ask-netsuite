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

  function buildPreamble({ currentUser, rolePolicy, lang, skill, userPref, context, kbDocs }) {
    const lines = [
      lang === 'en_US'
        ? `You are Ask NetSuite, an Ask Oracle-inspired enterprise ERP AI assistant embedded inside NetSuite Classic UI.`
        : `你是 Ask NetSuite，嵌入在 NetSuite Classic UI 中的企业级 ERP AI 助手（对标 Ask Oracle）。`,
      `Current User: ${currentUser.name || currentUser.id} | Role: ${rolePolicy.role_name || rolePolicy.role_id} | Write: ${rolePolicy.can_write_records} | SaveSearch: ${rolePolicy.can_save_search} | AdminStudio: ${rolePolicy.can_admin_studio}`,
      lang === 'en_US'
        ? 'Reply in English unless asked otherwise. Always verify facts via tools. For any write/save action, NEVER claim it executed before the user approves the Pending Action card.'
        : '请优先使用简体中文回答。涉及数据请调用工具查询并给出精确数字；任何新建/修改单据、保存 Saved Search、写脚本的操作都必须走审批卡待用户确认。'
    ];
    if (context && context.recordType) {
      lines.push(`Current Page Context: recordType=${context.recordType}, recordId=${context.recordId || ''}, searchId=${context.searchId || ''}`);
    }
    if (skill) {
      lines.push(`Active Skill [${skill.name}]: ${skill.instructions}`);
    }
    if (userPref && userPref.custom_instructions) {
      lines.push(`User Custom Instructions:\n${userPref.custom_instructions}`);
    }
    if (kbDocs && kbDocs.length) {
      lines.push(`Relevant Knowledge Base docs are attached; cite them when applicable.`);
    }
    return lines.join('\n\n');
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
    const tools = toolRegistry.getToolsForPolicy(rolePolicy);
    const chatHistory = sessionStore.getRecentHistory(session.id, currentUser, { maxTurns: 10, maxChars: 5000 }).slice(0, -1);

    const preamble = buildPreamble({ currentUser, rolePolicy, lang, skill, userPref, context: context || session.context, kbDocs });
    const provider = llmGateway.resolveProvider(payload.providerId);
    const maxRounds = provider.provider_type === 'NS_LLM'
      ? Math.min(3, settings.max_tool_rounds || 3)
      : Math.min(5, Math.max(settings.max_tool_rounds || 3, 5));
    const govFloor = settings.gov_floor || 200;

    const toolTrace = [];
    let pendingAction = null;
    let sdfPack = null;
    let canvasArtifact = null;
    let lastSqlRows = null;
    let lastSqlMeta = null;
    let citations = [];
    let circuitBroken = false;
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
      documents: kbDocs.map((d) => ({ id: d.id, data: d.data })),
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
        if (llmRes.fallbackNeeded === 'STRUCTURED_TOOLS') {
          // Fallback when N/llm throws UNEXPECTED_ERROR on large tool prompt
          llmRes = llmGateway.generate(Object.assign({}, callOptions, { tools: undefined }));
        }
      } catch (e) {
        log.error('Initial LLM turn failed', e.message);
        throw e;
      }
    }

    if (llmRes.usage) {
      totalPromptTokens += llmRes.usage.promptTokens || 0;
      totalCompletionTokens += llmRes.usage.completionTokens || 0;
    }
    if (Array.isArray(llmRes.citations) && llmRes.citations.length) citations = llmRes.citations;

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
        if (result.ok && Array.isArray(result.rows) && result.rows.length > 0) {
          lastSqlRows = result.rows;
          lastSqlMeta = { sql: result.sql || '', title: result.purpose || result.title || (skill ? skill.name : '查询分析画布') };
        }
        toolResults.push({ name: tc.name, rawCall: tc.rawCall, parameters: tc.parameters || {}, outputs: [result] });
      }

      // Check governance floor before follow-up LLM call
      if (runtime.getCurrentScript().getRemainingUsage() < govFloor) {
        circuitBroken = true;
        break;
      }

      llmRes = llmGateway.generate({
        providerId: payload.providerId,
        preamble,
        chatHistory: historyForLoop,
        tools,
        toolResults,
        effort: payload.effort || userPref.default_effort || 'AUTO',
        maxTokens: 1800
      });
      if (llmRes.usage) {
        totalPromptTokens += llmRes.usage.promptTokens || 0;
        totalCompletionTokens += llmRes.usage.completionTokens || 0;
      }
      if (Array.isArray(llmRes.citations) && llmRes.citations.length) citations = llmRes.citations;
      if (llmRes.chatHistory) historyForLoop = llmRes.chatHistory;
    }

    let finalText = llmRes.text || '';
    if (circuitBroken) {
      finalText = `${i18n.t(lang, 'govCircuitBreak')}\n\n${finalText || (lastSqlRows ? `已成功获取 ${lastSqlRows.length} 条 ERP 记录，请在右侧 AI Canvas 中查看完整数据与图表。` : '已完成前序工具查询。')}`;
    }

    // Parse optional structured canvas/options embedded by model, else auto-build Canvas for tabular/analytics results
    const structured = extractStructuredJson(finalText);
    if (structured && structured.canvas) {
      canvasArtifact = canvasBuilder.normalizeCanvas(structured.canvas, { version: previousCanvasVersion + 1, sourceSql: lastSqlMeta ? lastSqlMeta.sql : '' });
    } else if (lastSqlRows && lastSqlRows.length > 0 && ((skill && skill.output_mode === 'CANVAS') || lastSqlRows.length >= 2 || /图|canvas|chart|分析|汇总|逾期|预警|排行/i.test(userText))) {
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
    const explanation = {
      api: llmRes.providerType === 'NS_LLM' ? 'N/llm' : `N/https (${llmRes.providerType})`,
      provider: llmRes.provider,
      model: llmRes.model,
      fallbackUsed: Boolean(llmRes.fallbackUsed),
      circuitBroken,
      visionUsed: Boolean(llmRes.visionNote),
      toolRounds: round,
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
