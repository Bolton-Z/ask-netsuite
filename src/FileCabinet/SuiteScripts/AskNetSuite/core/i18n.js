/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define([], () => {
  const DICTS = {
    zh_CN: {
      appName: 'Ask NetSuite',
      newChat: '新对话',
      searchChats: '搜索会话标题...',
      pinnedChats: '置顶会话',
      groups: '会话分组',
      recentChats: '最近会话',
      customInstructions: '个人指令',
      adminSettings: '系统与模型配置',
      send: '发送',
      composerPlaceholder: '向 Ask NetSuite 提问，例如：查询逾期超过 30 天的客户并生成图表...',
      showExplanation: '查看解释',
      openCanvas: '打开画布',
      exportCsv: '导出 CSV',
      printPdf: '打印 / 导出 PDF',
      approve: '确认执行',
      reject: '取消',
      pendingActionTitle: '受保护操作待确认',
      executed: '已执行',
      rejected: '已取消',
      expired: '已过期',
      aiUnitsRemaining: '剩余 AI Units',
      accessDenied: '当前角色未获授权使用 Ask NetSuite，请联系管理员在角色策略中开通。',
      rateLimitExceeded: '您本小时的提问次数已达上限，请稍后再试。',
      adminRequired: '此操作仅限管理员或拥有 Admin Studio 权限的角色执行。',
      writeDenied: '当前角色未开启单据写入权限。',
      searchSaveDenied: '当前角色未开启 Saved Search 保存权限。',
      govCircuitBreak: '剩余脚本 Governance 不足（已触发保护熔断），以下为基于已检索数据的阶段性汇总：',
      downloadZip: '下载 SDF 变更包 (.zip)',
      sidecarDeploy: '通过 Sidecar 部署到 Sandbox',
      customFormManualNotice: '自定义表单不支持增量 SDF XML，请使用导入合并步骤或上传原 XML 打补丁。',
      sandboxOnlySidecar: '安全拦截：Sidecar 自动部署仅允许在 SANDBOX 环境中执行。',
      invalidUrlProtocol: '外部模型端点必须使用 HTTPS 协议。',
      invalidUrlPrivate: '安全拦截：生产环境禁止访问内网或回环地址。',
      rawKeyNotAllowed: '生产 NetSuite 环境请使用 API Secret（custsecret_*），禁止保存明文 API Key。',
      testSuccess: '连接测试成功',
      testFailed: '连接测试失败'
    },
    en_US: {
      appName: 'Ask NetSuite',
      newChat: 'New Chat',
      searchChats: 'Search chat titles...',
      pinnedChats: 'Pinned Chats',
      groups: 'Groups',
      recentChats: 'Recent Chats',
      customInstructions: 'Custom Instructions',
      adminSettings: 'Settings & Models',
      send: 'Send',
      composerPlaceholder: 'Ask NetSuite anything — e.g. analyze AR overdue over 30 days and chart it...',
      showExplanation: 'Show Explanation',
      openCanvas: 'Open Canvas',
      exportCsv: 'Export CSV',
      printPdf: 'Print / PDF',
      approve: 'Approve & Execute',
      reject: 'Cancel',
      pendingActionTitle: 'Protected Action Approval',
      executed: 'Executed',
      rejected: 'Cancelled',
      expired: 'Expired',
      aiUnitsRemaining: 'AI Units Remaining',
      accessDenied: 'Your role is not authorized to access Ask NetSuite. Please ask an Administrator to enable it in Role Policy.',
      rateLimitExceeded: 'Hourly request limit reached. Please try again later.',
      adminRequired: 'This operation requires Administrator or Admin Studio permission.',
      writeDenied: 'Your role does not have permission to create or modify records.',
      searchSaveDenied: 'Your role does not have permission to save Saved Searches.',
      govCircuitBreak: 'Remaining script governance hit safety floor; summarizing results gathered so far:',
      downloadZip: 'Download SDF Change Pack (.zip)',
      sidecarDeploy: 'Deploy to Sandbox via Sidecar',
      customFormManualNotice: 'Custom Forms do not support delta SDF XML. Use object:import merge steps or upload original XML for patching.',
      sandboxOnlySidecar: 'Security block: Sidecar auto-deploy is restricted to SANDBOX environments.',
      invalidUrlProtocol: 'External LLM endpoints must use HTTPS.',
      invalidUrlPrivate: 'Security block: Private or loopback addresses are blocked outside simulator.',
      rawKeyNotAllowed: 'Production NetSuite requires an API Secret ID (custsecret_*). Raw API keys are disallowed.',
      testSuccess: 'Connection test succeeded',
      testFailed: 'Connection test failed'
    }
  };

  function resolveLanguage(override, nsLang) {
    if (override === 'zh_CN' || override === 'en_US') return override;
    const raw = String(nsLang || '').toLowerCase();
    if (raw.startsWith('en')) return 'en_US';
    return 'zh_CN';
  }

  function t(lang, key, params) {
    const dict = DICTS[lang === 'en_US' ? 'en_US' : 'zh_CN'];
    let text = dict[key] || DICTS.zh_CN[key] || key;
    if (params && typeof params === 'object') {
      for (const k of Object.keys(params)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(params[k]));
      }
    }
    return text;
  }

  function getDictionary(lang) {
    return DICTS[lang === 'en_US' ? 'en_US' : 'zh_CN'];
  }

  return { resolveLanguage, t, getDictionary };
});
