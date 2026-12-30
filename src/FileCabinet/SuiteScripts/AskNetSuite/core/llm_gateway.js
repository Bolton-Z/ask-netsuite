/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/llm', 'N/runtime', 'N/log', './config_service', './llm_adapters_ext'], (llm, runtime, log, configService, extAdapters) => {
  const DEFAULT_NS_MODEL = 'cohere.command-a-03-2025';
  const VISION_NS_MODEL = 'cohere.command-a-vision';

  function getQuotaStatus() {
    let aiUnitsRemaining = null;
    try {
      if (llm && typeof llm.getRemainingUsage === 'function') {
        aiUnitsRemaining = llm.getRemainingUsage();
      }
    } catch (e) {
      log.debug('getRemainingUsage error', e.message);
    }
    const settings = configService.getSettings();
    return {
      aiUnitsRemaining,
      warnThreshold: settings.ai_unit_warn_threshold,
      isLow: aiUnitsRemaining !== null && aiUnitsRemaining <= settings.ai_unit_warn_threshold,
      governanceRemaining: runtime.getCurrentScript().getRemainingUsage()
    };
  }

  function getAvailableNsModels() {
    const defaults = Array.isArray(configService.NS_LLM_DEFAULT_MODELS) ? configService.NS_LLM_DEFAULT_MODELS : [];
    const byModelId = {};
    for (const spec of defaults) {
      byModelId[String(spec.model_id || '').toLowerCase()] = spec;
    }
    const keyToModelId = {
      COHERE_COMMAND: 'cohere.command-a-03-2025',
      GPT_OSS: 'openai.gpt-oss-120b',
      GEMINI_FLASH: 'google.gemini-3.8-flash',
      GEMINI_FLASH_LITE: 'google.gemini-3.1-flash-lite',
      COHERE_COMMAND_VISION: 'cohere.command-a-vision'
    };
    const canonicalKeys = ['COHERE_COMMAND', 'GPT_OSS', 'GEMINI_FLASH', 'GEMINI_FLASH_LITE', 'COHERE_COMMAND_VISION'];
    const mf = (llm && llm.ModelFamily) || {};
    const discovered = [];
    const seen = new Set();

    for (const key of canonicalKeys) {
      const val = mf[key];
      if (!val || typeof val !== 'string') continue;
      const lower = val.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const curated = byModelId[lower] || byModelId[keyToModelId[key]];
      if (curated) {
        discovered.push(Object.assign({}, curated, { model_id: String(val) }));
      }
    }

    try {
      for (const key of Object.keys(mf)) {
        if (/_LATEST$/i.test(key)) continue;
        const val = mf[key];
        if (!val || typeof val !== 'string') continue;
        const lower = val.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        const curated = byModelId[lower];
        if (curated) {
          discovered.push(Object.assign({}, curated, { model_id: String(val) }));
        } else {
          const isVision = /vision/i.test(val);
          const isCohereCmd = /cohere\.command/i.test(val) && !isVision;
          const prettyName = key.replace(/_/g, ' ');
          discovered.push({
            name: `NetSuite 原生 N/llm (${prettyName})`,
            provider_type: 'NS_LLM',
            base_url: '',
            model_id: String(val),
            vision_model_id: 'cohere.command-a-vision',
            temperature: 0.2,
            max_tokens: /gpt-oss/i.test(val) ? 4000 : 2000,
            supports_tools: !isVision,
            supports_vision: isVision,
            supports_json_schema: !isVision,
            supports_rag: isCohereCmd,
            is_active: true,
            notes: 'NetSuite N/llm 运行时自动发现模型'
          });
        }
      }
    } catch (_) {
      // Ignore if host enum object is not enumerable
    }

    if (discovered.length === 0) {
      return defaults.map((d) => Object.assign({}, d));
    }
    return discovered;
  }

  function resolveNsModelFamily(modelId) {
    const raw = String(modelId || '').trim();
    const id = raw.toLowerCase();
    const mf = (llm && llm.ModelFamily) || {};

    if (id) {
      const knownKeys = ['COHERE_COMMAND', 'GPT_OSS', 'GEMINI_FLASH', 'GEMINI_FLASH_LITE', 'COHERE_COMMAND_VISION'];
      for (const k of knownKeys) {
        const val = mf[k];
        if (val && String(val).toLowerCase() === id) return val;
      }
      try {
        for (const k of Object.keys(mf)) {
          const val = mf[k];
          if (val && String(val).toLowerCase() === id) return val;
        }
      } catch (_) {
        // Ignore if host enum object is not enumerable
      }
    }

    if (id.includes('vision')) return mf.COHERE_COMMAND_VISION || 'cohere.command-a-vision';
    if (id.includes('gpt-oss')) return mf.GPT_OSS || 'openai.gpt-oss-120b';
    if (id.includes('gemini') && id.includes('lite')) return mf.GEMINI_FLASH_LITE || 'google.gemini-3.1-flash-lite';
    if (id.includes('gemini')) return mf.GEMINI_FLASH || 'google.gemini-3.8-flash';
    return mf.COHERE_COMMAND || 'cohere.command-a-03-2025';
  }

  function resolveProvider(preferredId) {
    const settings = configService.getSettings();
    const all = configService.listProviders({ includeServerSecret: true }).filter((p) => p.is_active);
    if (preferredId) {
      const found = all.find((p) => p.id === String(preferredId));
      if (found) return found;
    }
    if (settings.default_provider) {
      const found = all.find((p) => p.id === String(settings.default_provider));
      if (found) return found;
    }
    return all[0] || {
      id: 'default_ns_llm',
      name: 'NetSuite 原生 N/llm (Cohere Command A)',
      provider_type: 'NS_LLM',
      model_id: DEFAULT_NS_MODEL,
      supports_tools: true,
      supports_rag: true,
      supports_vision: false,
      supports_json_schema: true
    };
  }

  function resolveVisionProvider() {
    const settings = configService.getSettings();
    const all = configService.listProviders({ includeServerSecret: true }).filter((p) => p.is_active);
    if (settings.vision_provider) {
      const found = all.find((p) => p.id === String(settings.vision_provider));
      if (found) return found;
    }
    const vis = all.find((p) => p.supports_vision);
    if (vis) return vis;
    return {
      id: 'default_ns_vision',
      name: 'NetSuite 原生 Vision',
      provider_type: 'NS_LLM',
      model_id: VISION_NS_MODEL,
      supports_vision: true
    };
  }

  function resolveFallbackProvider(primaryId) {
    const settings = configService.getSettings();
    if (!settings.fallback_provider || String(settings.fallback_provider) === String(primaryId)) return null;
    const all = configService.listProviders({ includeServerSecret: true }).filter((p) => p.is_active);
    return all.find((p) => p.id === String(settings.fallback_provider)) || null;
  }

  function buildNsTools(toolDefs) {
    return (toolDefs || []).map((td) => llm.createTool({
      name: td.name,
      description: td.description || '',
      parameters: (td.parameters || []).map((p) => {
        const paramType = (llm.ToolParameterType && llm.ToolParameterType[p.type])
          || p.type
          || (llm.ToolParameterType && llm.ToolParameterType.STRING)
          || 'STRING';
        const desc = p.required ? `${p.description || ''} (required)`.trim() : (p.description || '');
        return llm.createToolParameter({
          name: p.name,
          description: desc,
          type: paramType
        });
      })
    }));
  }

  function compactForToolResult(val) {
    if (val === null || val === undefined) return { ok: false, error: 'Empty tool output' };
    if (typeof val !== 'object') return { result: val };
    const clean = {};
    for (const key of Object.keys(val)) {
      if (key === 'csvPreview') continue;
      const v = val[key];
      if (v === undefined) continue;
      if (key === 'rows' && Array.isArray(v)) {
        clean.rows = v.slice(0, 30);
        if (v.length > 30) clean.rowsTruncatedFrom = v.length;
      } else {
        clean[key] = v;
      }
    }
    return clean;
  }

  function formatToolOutputForNs(rawOut) {
    const compacted = compactForToolResult(rawOut);
    let serialized;
    try {
      serialized = JSON.stringify(compacted);
    } catch (_) {
      serialized = String(compacted);
    }
    if (serialized.length > 12000) {
      serialized = serialized.slice(0, 11950) + '...(truncated)';
    }
    return [{ result: serialized }];
  }

  function callNsLlm(provider, options) {
    const modelFamily = resolveNsModelFamily(provider.model_id);
    const mf = (llm && llm.ModelFamily) || {};
    const isCohereCmd = modelFamily === (mf.COHERE_COMMAND || 'cohere.command-a-03-2025');
    const isNsVision = modelFamily === (mf.COHERE_COMMAND_VISION || 'cohere.command-a-vision');
    const isGptOss = modelFamily === (mf.GPT_OSS || 'openai.gpt-oss-120b');

    const rawTemp = options.temperature !== undefined
      ? Number(options.temperature)
      : (provider.temperature !== undefined ? Number(provider.temperature) : 0.2);
    const maxTemp = (isCohereCmd || isNsVision) ? 1 : 2;
    const temperature = Number.isFinite(rawTemp) ? Math.min(maxTemp, Math.max(0, rawTemp)) : 0.2;

    const rawMaxTokens = Number(options.maxTokens || provider.max_tokens || 2000);
    const maxTokenLimit = isGptOss ? 16000 : 4000;
    const maxTokens = Number.isFinite(rawMaxTokens) ? Math.min(maxTokenLimit, Math.max(1, Math.round(rawMaxTokens))) : 2000;

    const req = {
      modelFamily,
      modelParameters: {
        temperature,
        maxTokens
      },
      timeout: options.timeoutMs || provider.timeout_ms || 30000
    };
    if (isGptOss && options.effort && options.effort !== 'AUTO' && llm.ReasoningEffort && llm.ReasoningEffort[options.effort]) {
      req.modelParameters.reasoningEffort = llm.ReasoningEffort[options.effort];
    }
    if (options.preamble) req.preamble = String(options.preamble);
    if (Array.isArray(options.chatHistory) && options.chatHistory.length) {
      if (options.isNativeChatHistory) {
        // Preserve native llm.ChatMessage objects directly untouched so tool-call history survives follow-up rounds
        req.chatHistory = options.chatHistory;
      } else {
        const mappedHistory = [];
        for (const m of options.chatHistory) {
          const text = String((m && m.text) || '');
          if (!text) continue;
          const role = (llm.ChatRole && llm.ChatRole[m.role]) || m.role;
          mappedHistory.push(llm.createChatMessage({ role, text }));
        }
        if (mappedHistory.length) req.chatHistory = mappedHistory;
      }
    }

    const allowTools = provider.supports_tools !== false && !isNsVision;
    if (options.imageFile && isNsVision) {
      req.image = options.imageFile;
      req.prompt = String(options.prompt || '请提取并描述图片中的关键业务信息、数字和表格内容。');
      // Vision cannot take documents or tools
    } else if (allowTools && Array.isArray(options.toolResults) && options.toolResults.length) {
      // Follow-up round: Oracle docs specify prompt is ignored when toolResults is provided; do not send documents
      req.toolResults = options.toolResults.map((tr) => llm.createToolResult({
        call: tr.rawCall || { name: tr.name, parameters: tr.parameters || {} },
        outputs: formatToolOutputForNs(Array.isArray(tr.outputs) ? tr.outputs[0] : tr.outputs)
      }));
      if (Array.isArray(options.tools) && options.tools.length) {
        req.tools = buildNsTools(options.tools);
      }
    } else {
      req.prompt = String(options.prompt || '');
      const hasTools = allowTools && Array.isArray(options.tools) && options.tools.length > 0;
      if (hasTools) {
        req.tools = buildNsTools(options.tools);
      }
      // Never send documents alongside tools on N/llm (Cohere Command A can error or ignore tools in pure-RAG mode)
      if (!hasTools && Array.isArray(options.documents) && options.documents.length && isCohereCmd) {
        req.documents = options.documents.map((d) => llm.createDocument({ id: String(d.id), data: String(d.data) }));
      }
    }

    // Strict mutual-exclusion guard: NEVER send responseFormat alongside documents, tools, or toolResults
    const hasMutuallyExclusive = Boolean((req.documents && req.documents.length) || (req.tools && req.tools.length) || (req.toolResults && req.toolResults.length));
    if (options.responseFormat && !hasMutuallyExclusive && !isNsVision) {
      req.responseFormat = options.responseFormat;
    }

    const start = Date.now();
    const res = llm.generateText(req);
    const latencyMs = Date.now() - start;
    return {
      text: res.text || '',
      toolCalls: (res.toolCalls || []).map((tc) => ({
        name: tc.name,
        parameters: tc.parameters || {},
        rawCall: tc
      })),
      citations: (res.citations || []).map((c) => ({
        documentIds: c.documentIds || [],
        start: c.start,
        end: c.end,
        text: c.text || ''
      })),
      chatHistory: res.chatHistory || [],
      usage: res.usage ? {
        promptTokens: res.usage.promptTokens || 0,
        completionTokens: res.usage.completionTokens || 0,
        totalTokens: res.usage.totalTokens || 0
      } : null,
      provider: provider.name,
      providerType: 'NS_LLM',
      model: res.model || modelFamily,
      latencyMs
    };
  }

  function extractImageContext(options) {
    const visProv = resolveVisionProvider();
    const visionPrompt = options.visionPrompt || '请识别并完整提取该图片/单据截图中的所有文字、金额、日期、单号、表格明细与关键异常信息。';
    if (visProv.provider_type === 'NS_LLM') {
      if (!options.imageFile) {
        return { text: '[图片解析跳过：需要 N/file 图片对象送入 Cohere Command A Vision]', model: visProv.model_id };
      }
      const res = callNsLlm(visProv, { prompt: visionPrompt, imageFile: options.imageFile, maxTokens: 800 });
      return { text: res.text, model: res.model, usage: res.usage };
    }
    const res = extAdapters.callExternalProvider(visProv, {
      prompt: visionPrompt,
      imageData: options.imageData,
      maxTokens: 800
    }, { isSimulator: configService.isLocalSimulator() });
    return { text: res.text, model: res.model, usage: res.usage };
  }

  function generate(options) {
    const primary = resolveProvider(options.providerId);
    let workingOptions = Object.assign({}, options);
    let visionNote = null;

    // Two-step Vision pipeline if image attached and primary cannot handle Vision together with RAG/Tools
    const mf = (llm && llm.ModelFamily) || {};
    const isPrimaryNsVision = primary.provider_type === 'NS_LLM'
      && resolveNsModelFamily(primary.model_id) === (mf.COHERE_COMMAND_VISION || 'cohere.command-a-vision');
    const hasImage = Boolean(options.imageFile || (options.imageData && options.imageData.base64));
    const needsTwoStepVision = hasImage
      && !(isPrimaryNsVision && options.imageFile)
      && (primary.provider_type === 'NS_LLM' || !primary.supports_vision);
    if (needsTwoStepVision) {
      try {
        const extracted = extractImageContext(options);
        visionNote = { model: extracted.model, summary: extracted.text };
        workingOptions.prompt = `${options.prompt || ''}\n\n[附带图片解析结果 (${extracted.model})]:\n${extracted.text}`;
        delete workingOptions.imageFile;
        delete workingOptions.imageData;
      } catch (ve) {
        log.error('Vision step failed', ve.message);
        visionNote = { error: ve.message };
      }
    }

    try {
      const result = primary.provider_type === 'NS_LLM'
        ? callNsLlm(primary, workingOptions)
        : extAdapters.callExternalProvider(primary, workingOptions, { isSimulator: configService.isLocalSimulator() });
      result.visionNote = visionNote;
      result.fallbackUsed = false;
      return result;
    } catch (err) {
      const errCode = String(err.name || err.code || '');
      const errMsg = String(err.message || err);
      const isParallelOrQuota = errCode === 'MAXIMUM_PARALLEL_REQUESTS_LIMIT_EXCEEDED' || /quota|ai unit|limit/i.test(errMsg);
      const isUnexpectedToolErr = primary.provider_type === 'NS_LLM'
        && options.tools
        && options.tools.length > 0
        && (errCode === 'UNEXPECTED_ERROR' || /tool|unexpected/i.test(errCode) || /does not support tool/i.test(errMsg));

      log.error('Primary LLM call failed', { provider: primary.name, errCode, message: errMsg });

      if (isUnexpectedToolErr) {
        return {
          text: '',
          toolCalls: [],
          citations: [],
          usage: null,
          fallbackNeeded: 'REDUCE_TOOLS',
          errorCode: errCode,
          error: errMsg,
          provider: primary.name,
          providerType: primary.provider_type,
          model: primary.model_id
        };
      }

      const fallback = resolveFallbackProvider(primary.id);
      if (fallback && (isParallelOrQuota || errCode.startsWith('HTTP_') || errCode === 'UNEXPECTED_ERROR' || errCode === 'INVALID_MODEL_FAMILY_VALUE')) {
        try {
          const fbRes = fallback.provider_type === 'NS_LLM'
            ? callNsLlm(fallback, workingOptions)
            : extAdapters.callExternalProvider(fallback, workingOptions, { isSimulator: configService.isLocalSimulator() });
          fbRes.fallbackUsed = true;
          fbRes.fallbackReason = `${errCode}: ${errMsg}`;
          fbRes.visionNote = visionNote;
          return fbRes;
        } catch (fbErr) {
          log.error('Fallback LLM call also failed', fbErr.message);
        }
      }
      throw err;
    }
  }

  function embed(inputs, options = {}) {
    return llm.embed({
      inputs: Array.isArray(inputs) ? inputs : [String(inputs)],
      embedModelFamily: llm.EmbedModelFamily.COHERE_EMBED,
      dimensions: options.dimensions || 256,
      truncate: llm.Truncate.END
    });
  }

  function reRank(prompt, documents, options = {}) {
    return llm.reRank({
      prompt: String(prompt || ''),
      documents: (documents || []).slice(0, 1000),
      topN: Math.min((documents || []).length || 1, options.topN || 5),
      reRankModelFamily: llm.ReRankModelFamily.COHERE_RERANK
    });
  }

  function testConnection(providerPayload) {
    const start = Date.now();
    try {
      let prov = providerPayload;
      if (providerPayload.id && !providerPayload.api_key && configService.isLocalSimulator()) {
        const stored = configService.getProviderById(providerPayload.id, { includeServerSecret: true });
        if (stored) prov = Object.assign({}, stored, providerPayload);
      } else if (providerPayload.api_key && configService.isLocalSimulator()) {
        prov = Object.assign({}, providerPayload, { _simulatorRawApiKey: providerPayload.api_key });
      }
      if (prov.provider_type !== 'NS_LLM') {
        const urlCheck = configService.validateExternalUrl(prov.base_url, configService.isLocalSimulator());
        if (!urlCheck.ok) {
          return { ok: false, error: urlCheck.error, latencyMs: Date.now() - start };
        }
      }
      const res = prov.provider_type === 'NS_LLM'
        ? callNsLlm(prov, { prompt: 'Reply with OK only.', maxTokens: 64, temperature: 0, effort: 'LOW' })
        : extAdapters.callExternalProvider(prov, { prompt: 'Reply with OK only.', maxTokens: 16, temperature: 0 }, { isSimulator: configService.isLocalSimulator() });
      return { ok: true, model: res.model, sample: String(res.text || '').slice(0, 80), latencyMs: Date.now() - start };
    } catch (e) {
      return { ok: false, error: e.message || String(e), code: e.name || e.code || 'ERROR', latencyMs: Date.now() - start };
    }
  }

  return {
    generate,
    embed,
    reRank,
    testConnection,
    getQuotaStatus,
    getAvailableNsModels,
    resolveNsModelFamily,
    resolveProvider,
    PROVIDER_PRESETS: extAdapters.PROVIDER_PRESETS
  };
});
