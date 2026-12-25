/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/url', '../core/kb_service'], (url, kbService) => {
  const PAGE_MAP = {
    saved_searches: { label: 'Saved Searches 列表', path: '/app/common/search/savedsearches.nl' },
    custom_fields: { label: '交易体自定义字段', path: '/app/common/custom/bodycustfields.nl' },
    entry_forms: { label: '自定义 Entry Forms', path: '/app/common/custom/custforms.nl' },
    transaction_forms: { label: '自定义 Transaction Forms', path: '/app/common/custom/custforms.nl?type=TRANSACTION' },
    workflows: { label: 'SuiteFlow 工作流列表', path: '/app/common/workflow/workflowlist.nl' },
    scripts: { label: 'SuiteScript 脚本列表', path: '/app/common/scripting/scriptlist.nl' },
    ai_unit_usage: { label: 'AI Units 用量看板', path: '/app/setup/aiunitusage.nl' },
    workbench: { label: 'Ask NetSuite 工作台', scriptId: 'customscript_askns_sl_workbench', deploymentId: 'customdeploy_askns_sl_workbench' }
  };

  function navigateNetSuite({ target, recordType, recordId, searchId }) {
    if (recordType) {
      const link = url.resolveRecord({ recordType, recordId: recordId || '', isEditMode: false });
      return { ok: true, label: `${recordType} ${recordId ? '#' + recordId : ''}`.trim(), url: link };
    }
    if (searchId) {
      return { ok: true, label: `Saved Search ${searchId}`, url: `/app/common/search/searchresults.nl?searchid=${encodeURIComponent(searchId)}` };
    }
    const entry = PAGE_MAP[String(target || '').toLowerCase()];
    if (entry) {
      const link = entry.scriptId
        ? url.resolveScript({ scriptId: entry.scriptId, deploymentId: entry.deploymentId })
        : entry.path;
      return { ok: true, label: entry.label, url: link };
    }
    return { ok: false, error: `Unknown navigation target: ${target}` };
  }

  function searchKnowledgeBase({ query }, currentUser) {
    const docs = kbService.retrieveRelevantDocs(query, currentUser, { maxDocs: 4 });
    return {
      ok: true,
      count: docs.length,
      documents: docs.map((d) => ({ id: d.id, title: d.title, category: d.category, fileId: d.fileId, excerpt: d.data.slice(0, 600) }))
    };
  }

  return { navigateNetSuite, searchKnowledgeBase };
});
