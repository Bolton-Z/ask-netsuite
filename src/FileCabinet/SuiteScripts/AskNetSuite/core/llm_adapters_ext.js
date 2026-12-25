/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/https', 'N/log'], (https, log) => {
  const PROVIDER_PRESETS = [
    {
      preset_id: 'deepseek',
      name: 'DeepSeek (OpenAI 兼容)',
      provider_type: 'OPENAI_COMPATIBLE',
      base_url: 'https://api.deepseek.com/v1',
      model_id: 'deepseek-chat',
      vision_model_id: '',
      supports_tools: true,
      supports_vision: false,
      supports_json_schema: true,
      notes: '国内直连合规，性价比极高，推荐配合 N/llm Vision 或其他多模态模型处理图片'
    },
    {
      preset_id: 'qwen_dashscope',
      name: '阿里云百炼 / 通义千问 (Qwen)',
      provider_type: 'OPENAI_COMPATIBLE',
      base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model_id: 'qwen-plus',
      vision_model_id: 'qwen-vl-max',
      supports_tools: true,
      supports_vision: true,
      supports_json_schema: true,
      notes: '中国境内已备案服务，支持 Tool Calling 与多模态 VL'
    },
    {
      preset_id: 'doubao_ark',
      name: '火山方舟 / 豆包 (Doubao)',
      provider_type: 'OPENAI_COMPATIBLE',
      base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      model_id: 'doubao-1-5-pro-32k',
      vision_model_id: 'doubao-1-5-vision-pro-32k',
      supports_tools: true,
      supports_vision: true,
      supports_json_schema: true,
      notes: '火山引擎方舟端点（model_id 可替换为您的 Endpoint ID）'
    },
    {
      preset_id: 'zhipu_glm',
      name: '智谱 GLM',
      provider_type: 'OPENAI_COMPATIBLE',
      base_url: 'https://open.bigmodel.cn/api/paas/v4',
      model_id: 'glm-4-plus',
      vision_model_id: 'glm-4v-plus',
      supports_tools: true,
      supports_vision: true,
      supports_json_schema: true,
      notes: '智谱开放平台 OpenAI 兼容协议'
    },
    {
      preset_id: 'openai',
      name: 'OpenAI (注意属地合规条款)',
      provider_type: 'OPENAI_COMPATIBLE',
      base_url: 'https://api.openai.com/v1',
      model_id: 'gpt-4o',
      vision_model_id: 'gpt-4o',
      supports_tools: true,
      supports_vision: true,
      supports_json_schema: true,
      notes: '提示：仅限位于 OpenAI 支持国家/地区的团队使用'
    },
    {
      preset_id: 'anthropic_claude',
      name: 'Anthropic Claude',
      provider_type: 'ANTHROPIC',
      base_url: 'https://api.anthropic.com',
      model_id: 'claude-sonnet-4-20250514',
      vision_model_id: 'claude-sonnet-4-20250514',
      supports_tools: true,
      supports_vision: true,
      supports_json_schema: false,
      notes: '原生 /v1/messages 协议，强推理与工具编排能力'
    },
    {
      preset_id: 'google_gemini',
      name: 'Google Gemini',
      provider_type: 'GEMINI',
      base_url: 'https://generativelanguage.googleapis.com',
      model_id: 'gemini-2.5-flash',
      vision_model_id: 'gemini-2.5-flash',
      supports_tools: true,
      supports_vision: true,
      supports_json_schema: true,
      notes: 'Google Generative Language API'
    },
    {
      preset_id: 'custom_openai',
      name: '自定义私有网关 (OpenAI 兼容)',
      provider_type: 'OPENAI_COMPATIBLE',
      base_url: 'https://llm-gateway.your-company.com/v1',
      model_id: 'custom-model',
      vision_model_id: '',
      supports_tools: true,
      supports_vision: false,
      supports_json_schema: true,
      notes: '适用于企业内部 OneAPI / LiteLLM / vLLM 统一 HTTPS 网关'
    }
  ];

  function buildAuthValue(provider, isSimulator, prefix) {
    const p = prefix || '';
    if (provider.secret_script_id) {
      return https.createSecureString({ input: `${p}{${provider.secret_script_id}}` });
    }
    if (isSimulator && provider._simulatorRawApiKey) {
      return `${p}${provider._simulatorRawApiKey}`;
    }
    return '';
  }

  function trimSlash(u) {
    return String(u || '').replace(/\/+$/, '');
  }

  function toOpenAiTools(tools) {
    if (!Array.isArray(tools) || !tools.length) return undefined;
    return tools.map((tool) => {
      const properties = {};
      const required = [];
      for (const param of tool.parameters || []) {
        const pType = String(param.type || 'string').toLowerCase();
        properties[param.name] = {
          type: pType === 'integer' ? 'integer' : (pType === 'number' ? 'number' : (pType === 'boolean' ? 'boolean' : 'string')),
          description: param.description || ''
        };
        if (param.required) required.push(param.name);
      }
      return {
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description || '',
          parameters: { type: 'object', properties, required }
        }
      };
    });
  }

  function callOpenAICompatible(provider, req, ctx) {
    const base = trimSlash(provider.base_url);
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const model = (req.imageData && provider.vision_model_id) ? provider.vision_model_id : (provider.model_id || 'gpt-4o-mini');
    const messages = [];
    if (req.preamble) messages.push({ role: 'system', content: req.preamble });
    for (const h of req.chatHistory || []) {
      const role = h.role === 'CHATBOT' || h.role === 'assistant' ? 'assistant' : 'user';
      messages.push({ role, content: String(h.text || h.content || '') });
    }
    if (req.imageData && req.imageData.base64) {
      const mime = req.imageData.mimeType || 'image/png';
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: String(req.prompt || '请分析这张图片') },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${req.imageData.base64}` } }
        ]
      });
    } else if (req.prompt) {
      messages.push({ role: 'user', content: String(req.prompt) });
    }
    if (Array.isArray(req.toolResults) && req.toolResults.length) {
      for (const tr of req.toolResults) {
        messages.push({
          role: 'user',
          content: `[TOOL_RESULT:${tr.name}] ${JSON.stringify(tr.outputs)}`
        });
      }
    }

    const bodyObj = {
      model,
      messages,
      temperature: req.temperature !== undefined ? req.temperature : (provider.temperature !== undefined ? provider.temperature : 0.2),
      max_tokens: req.maxTokens || provider.max_tokens || 2000
    };
    const oaTools = toOpenAiTools(req.tools);
    if (oaTools && provider.supports_tools !== false && !req.toolResults) {
      bodyObj.tools = oaTools;
      bodyObj.tool_choice = 'auto';
    }
    if (req.responseFormat && provider.supports_json_schema !== false && !oaTools) {
      bodyObj.response_format = { type: 'json_object' };
    }

    const headers = Object.assign({ 'Content-Type': 'application/json' }, provider.custom_headers || {});
    const auth = buildAuthValue(provider, ctx.isSimulator, 'Bearer ');
    if (auth) headers.Authorization = auth;

    const start = Date.now();
    const resp = https.post({ url, headers, body: JSON.stringify(bodyObj) });
    const latencyMs = Date.now() - start;
    if (Number(resp.code) < 200 || Number(resp.code) >= 300) {
      const err = new Error(`External OpenAI-compatible API error HTTP ${resp.code}: ${String(resp.body || '').slice(0, 300)}`);
      err.code = `HTTP_${resp.code}`;
      throw err;
    }
    const parsed = JSON.parse(resp.body || '{}');
    const choice = (parsed.choices && parsed.choices[0]) || {};
    const msg = choice.message || {};
    const toolCalls = (msg.tool_calls || []).map((tc) => {
      let args = {};
      try { args = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch (_) { args = {}; }
      return { id: tc.id || '', name: tc.function ? tc.function.name : '', parameters: args };
    });
    const u = parsed.usage || {};
    return {
      text: typeof msg.content === 'string' ? msg.content : '',
      toolCalls,
      citations: [],
      usage: { promptTokens: u.prompt_tokens || 0, completionTokens: u.completion_tokens || 0, totalTokens: u.total_tokens || 0 },
      provider: provider.name,
      providerType: 'OPENAI_COMPATIBLE',
      model: parsed.model || model,
      latencyMs
    };
  }

  function callAnthropic(provider, req, ctx) {
    const base = trimSlash(provider.base_url);
    const url = base.endsWith('/v1/messages') ? base : `${base}/v1/messages`;
    const model = provider.model_id || 'claude-sonnet-4-20250514';
    const messages = [];
    for (const h of req.chatHistory || []) {
      messages.push({ role: h.role === 'CHATBOT' || h.role === 'assistant' ? 'assistant' : 'user', content: String(h.text || h.content || '') });
    }
    if (req.imageData && req.imageData.base64) {
      messages.push({
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: req.imageData.mimeType || 'image/png', data: req.imageData.base64 } },
          { type: 'text', text: String(req.prompt || '请分析这张图片') }
        ]
      });
    } else if (req.prompt) {
      messages.push({ role: 'user', content: String(req.prompt) });
    }
    if (Array.isArray(req.toolResults) && req.toolResults.length) {
      messages.push({ role: 'user', content: req.toolResults.map((tr) => `[TOOL_RESULT:${tr.name}] ${JSON.stringify(tr.outputs)}`).join('\n') });
    }

    const bodyObj = {
      model,
      max_tokens: req.maxTokens || provider.max_tokens || 2000,
      temperature: req.temperature !== undefined ? req.temperature : (provider.temperature !== undefined ? provider.temperature : 0.2),
      messages
    };
    if (req.preamble) bodyObj.system = req.preamble;
    if (Array.isArray(req.tools) && req.tools.length && provider.supports_tools !== false && !req.toolResults) {
      bodyObj.tools = req.tools.map((tool) => {
        const properties = {};
        const required = [];
        for (const p of tool.parameters || []) {
          properties[p.name] = { type: String(p.type || 'string').toLowerCase(), description: p.description || '' };
          if (p.required) required.push(p.name);
        }
        return { name: tool.name, description: tool.description || '', input_schema: { type: 'object', properties, required } };
      });
    }

    const headers = Object.assign({ 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' }, provider.custom_headers || {});
    const keyVal = buildAuthValue(provider, ctx.isSimulator, '');
    if (keyVal) headers['x-api-key'] = keyVal;

    const start = Date.now();
    const resp = https.post({ url, headers, body: JSON.stringify(bodyObj) });
    const latencyMs = Date.now() - start;
    if (Number(resp.code) < 200 || Number(resp.code) >= 300) {
      const err = new Error(`External Anthropic API error HTTP ${resp.code}: ${String(resp.body || '').slice(0, 300)}`);
      err.code = `HTTP_${resp.code}`;
      throw err;
    }
    const parsed = JSON.parse(resp.body || '{}');
    let text = '';
    const toolCalls = [];
    for (const block of parsed.content || []) {
      if (block.type === 'text') text += block.text || '';
      if (block.type === 'tool_use') toolCalls.push({ id: block.id || '', name: block.name, parameters: block.input || {} });
    }
    const u = parsed.usage || {};
    return {
      text,
      toolCalls,
      citations: [],
      usage: { promptTokens: u.input_tokens || 0, completionTokens: u.output_tokens || 0, totalTokens: (u.input_tokens || 0) + (u.output_tokens || 0) },
      provider: provider.name,
      providerType: 'ANTHROPIC',
      model: parsed.model || model,
      latencyMs
    };
  }

  function callGemini(provider, req, ctx) {
    const base = trimSlash(provider.base_url);
    const model = provider.model_id || 'gemini-2.5-flash';
    const url = base.includes(':generateContent') ? base : `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const contents = [];
    for (const h of req.chatHistory || []) {
      contents.push({ role: h.role === 'CHATBOT' || h.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(h.text || h.content || '') }] });
    }
    const parts = [];
    if (req.prompt) parts.push({ text: String(req.prompt) });
    if (req.imageData && req.imageData.base64) {
      parts.push({ inline_data: { mime_type: req.imageData.mimeType || 'image/png', data: req.imageData.base64 } });
    }
    if (Array.isArray(req.toolResults) && req.toolResults.length) {
      parts.push({ text: req.toolResults.map((tr) => `[TOOL_RESULT:${tr.name}] ${JSON.stringify(tr.outputs)}`).join('\n') });
    }
    if (parts.length) contents.push({ role: 'user', parts });

    const bodyObj = {
      contents,
      generationConfig: {
        temperature: req.temperature !== undefined ? req.temperature : (provider.temperature !== undefined ? provider.temperature : 0.2),
        maxOutputTokens: req.maxTokens || provider.max_tokens || 2000
      }
    };
    if (req.preamble) bodyObj.systemInstruction = { parts: [{ text: req.preamble }] };
    if (Array.isArray(req.tools) && req.tools.length && provider.supports_tools !== false && !req.toolResults) {
      bodyObj.tools = [{
        functionDeclarations: req.tools.map((tool) => {
          const properties = {};
          const required = [];
          for (const p of tool.parameters || []) {
            properties[p.name] = { type: String(p.type || 'STRING').toUpperCase(), description: p.description || '' };
            if (p.required) required.push(p.name);
          }
          return { name: tool.name, description: tool.description || '', parameters: { type: 'OBJECT', properties, required } };
        })
      }];
    }

    const headers = Object.assign({ 'Content-Type': 'application/json' }, provider.custom_headers || {});
    const keyVal = buildAuthValue(provider, ctx.isSimulator, '');
    if (keyVal) headers['x-goog-api-key'] = keyVal;

    const start = Date.now();
    const resp = https.post({ url, headers, body: JSON.stringify(bodyObj) });
    const latencyMs = Date.now() - start;
    if (Number(resp.code) < 200 || Number(resp.code) >= 300) {
      const err = new Error(`External Gemini API error HTTP ${resp.code}: ${String(resp.body || '').slice(0, 300)}`);
      err.code = `HTTP_${resp.code}`;
      throw err;
    }
    const parsed = JSON.parse(resp.body || '{}');
    const candidate = (parsed.candidates && parsed.candidates[0]) || {};
    const outParts = (candidate.content && candidate.content.parts) || [];
    let text = '';
    const toolCalls = [];
    for (const p of outParts) {
      if (p.text) text += p.text;
      if (p.functionCall) toolCalls.push({ id: '', name: p.functionCall.name, parameters: p.functionCall.args || {} });
    }
    const u = parsed.usageMetadata || {};
    return {
      text,
      toolCalls,
      citations: [],
      usage: { promptTokens: u.promptTokenCount || 0, completionTokens: u.candidatesTokenCount || 0, totalTokens: u.totalTokenCount || 0 },
      provider: provider.name,
      providerType: 'GEMINI',
      model,
      latencyMs
    };
  }

  function callExternalProvider(provider, req, ctx = {}) {
    const pType = String(provider.provider_type || '').toUpperCase();
    log.debug('Calling external LLM provider', { name: provider.name, type: pType, model: provider.model_id });
    if (pType === 'OPENAI_COMPATIBLE') return callOpenAICompatible(provider, req, ctx);
    if (pType === 'ANTHROPIC') return callAnthropic(provider, req, ctx);
    if (pType === 'GEMINI') return callGemini(provider, req, ctx);
    throw new Error(`Unsupported external provider_type: ${pType}`);
  }

  return {
    PROVIDER_PRESETS,
    callExternalProvider,
    callOpenAICompatible,
    callAnthropic,
    callGemini
  };
});
