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
    script_logs: { label: '脚本执行日志', path: '/app/common/scripting/scriptnotelist.nl' },
    ar_aging: { label: '应收账款账龄报表', path: '/app/reporting/reportrunner.nl?cr=117' },
    ap_aging: { label: '应付账款账龄报表', path: '/app/reporting/reportrunner.nl?cr=121' },
    income_statement: { label: '利润表 (Income Statement)', path: '/app/reporting/reportrunner.nl?cr=-200' },
    balance_sheet: { label: '资产负债表 (Balance Sheet)', path: '/app/reporting/reportrunner.nl?cr=-202' },
    trial_balance: { label: '试算平衡表 (Trial Balance)', path: '/app/reporting/reportrunner.nl?cr=-205' },
    manage_periods: { label: '管理会计期间与月结关账', path: '/app/accounting/transactions/periodclose.nl' },
    role_list: { label: '角色与权限列表', path: '/app/setup/rolelist.nl' },
    enable_features: { label: '启用功能 (Enable Features)', path: '/app/setup/features.nl' },
    item_list: { label: '商品主数据列表', path: '/app/common/item/itemlist.nl' },
    customer_list: { label: '客户列表', path: '/app/common/entity/custjoblist.nl' },
    vendor_list: { label: '供应商列表', path: '/app/common/entity/vendorlist.nl' },
    ai_unit_usage: { label: 'AI Units 用量看板', path: '/app/setup/aiunitusage.nl' },
    workbench: { label: 'Ask NetSuite 工作台', scriptId: 'customscript_askns_sl_workbench', deploymentId: 'customdeploy_askns_sl_workbench' }
  };

  const RECORD_FALLBACK_PATHS = {
    salesorder: '/app/accounting/transactions/salesord.nl',
    salesord: '/app/accounting/transactions/salesord.nl',
    invoice: '/app/accounting/transactions/custinvc.nl',
    custinvc: '/app/accounting/transactions/custinvc.nl',
    vendorbill: '/app/accounting/transactions/vendbill.nl',
    vendbill: '/app/accounting/transactions/vendbill.nl',
    purchaseorder: '/app/accounting/transactions/purchord.nl',
    purchord: '/app/accounting/transactions/purchord.nl',
    itemfulfillment: '/app/accounting/transactions/itemship.nl',
    itemship: '/app/accounting/transactions/itemship.nl',
    journalentry: '/app/accounting/transactions/journal.nl',
    journal: '/app/accounting/transactions/journal.nl',
    creditmemo: '/app/accounting/transactions/credmemo.nl',
    custcred: '/app/accounting/transactions/credmemo.nl',
    customerpayment: '/app/accounting/transactions/custpymt.nl',
    custpymt: '/app/accounting/transactions/custpymt.nl',
    customer: '/app/common/entity/custjob.nl',
    vendor: '/app/common/entity/vendor.nl',
    employee: '/app/common/entity/employee.nl',
    item: '/app/common/item/item.nl',
    script: '/app/common/scripting/script.nl'
  };

  function navigateNetSuite({ target, recordType, recordId, searchId }) {
    if (recordType) {
      let link = '';
      try {
        link = url.resolveRecord({ recordType, recordId: recordId || '', isEditMode: false });
      } catch (_) {
        const base = RECORD_FALLBACK_PATHS[String(recordType).toLowerCase()];
        if (base) {
          link = recordId ? `${base}?id=${encodeURIComponent(String(recordId))}` : base;
        }
      }
      if (!link) return { ok: false, error: `Unable to resolve URL for recordType: ${recordType}` };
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
