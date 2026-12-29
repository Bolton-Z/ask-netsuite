'use strict';

/**
 * Rich bilingual (zh_CN / en_US) NetSuite ERP seed dataset for Local Sandbox Simulator & tests.
 */
function createInitialState() {
  const users = [
    {
      id: 101,
      name: '张敏 (Finance Manager)',
      email: 'min.zhang@example-cn.com',
      role: 1001,
      roleId: 'customrole_finance_mgr',
      roleName: '财务经理 / Finance Manager',
      isAdmin: false,
      subsidiary: 1,
      language: 'zh_CN'
    },
    {
      id: 102,
      name: '李伟 (Sales Lead)',
      email: 'wei.li@example-cn.com',
      role: 1002,
      roleId: 'customrole_sales_lead',
      roleName: '业务销售 / Sales Lead',
      isAdmin: false,
      subsidiary: 1,
      language: 'zh_CN'
    },
    {
      id: 103,
      name: '王强 (Warehouse Supervisor)',
      email: 'qiang.wang@example-cn.com',
      role: 1003,
      roleId: 'customrole_wh_sup',
      roleName: '仓库主管 / Warehouse Supervisor',
      isAdmin: false,
      subsidiary: 1,
      language: 'zh_CN'
    },
    {
      id: 1,
      name: '陈明 (Administrator)',
      email: 'admin@example-cn.com',
      role: 3,
      roleId: 'administrator',
      roleName: '系统管理员 / Administrator',
      isAdmin: true,
      subsidiary: 1,
      language: 'zh_CN'
    },
    {
      id: 104,
      name: '新员工 (Unconfigured Role)',
      email: 'guest.role@example-cn.com',
      role: 1099,
      roleId: 'customrole_unconfigured',
      roleName: '未授权角色 / Unconfigured Role',
      isAdmin: false,
      subsidiary: 1,
      language: 'zh_CN'
    }
  ];

  const subsidiaries = [
    { id: 1, name: '华东总部（上海）', currency: 'CNY', country: 'CN', isinactive: 'F' },
    { id: 2, name: '华南分公司（深圳）', currency: 'CNY', country: 'CN', isinactive: 'F' },
    { id: 3, name: '香港贸易公司 (HK)', currency: 'HKD', country: 'HK', isinactive: 'F' }
  ];

  const locations = [
    { id: 1, name: '上海主仓', fullname: '上海主仓', subsidiary: 1, isinactive: 'F' },
    { id: 2, name: '深圳分仓', fullname: '深圳分仓', subsidiary: 2, isinactive: 'F' },
    { id: 3, name: '苏州备品仓', fullname: '苏州备品仓', subsidiary: 1, isinactive: 'F' }
  ];

  const customers = [
    { id: 501, entityid: 'CUST-001', companyname: '星辰科技有限公司', email: 'ap@xingchen.cn', phone: '021-55550101', subsidiary: 1, salesrep: 102, terms: 'Net 30', creditlimit: 800000, balance: 520000, overduebalance: 520000, category: '企业客户', status: 'Active' },
    { id: 502, entityid: 'CUST-002', companyname: '远航智能制造', email: 'finance@yuanhang.cn', phone: '0755-88880202', subsidiary: 2, salesrep: 102, terms: 'Net 30', creditlimit: 600000, balance: 348000, overduebalance: 348000, category: '制造客户', status: 'Active' },
    { id: 503, entityid: 'CUST-003', companyname: '华泰医疗设备', email: 'pay@huatai-med.cn', phone: '021-66660303', subsidiary: 1, salesrep: 102, terms: 'Net 45', creditlimit: 500000, balance: 285000, overduebalance: 285000, category: '医疗客户', status: 'Active' },
    { id: 504, entityid: 'CUST-004', companyname: '明远物流集团', email: 'acc@mingyuan.cn', phone: '020-33330404', subsidiary: 2, salesrep: 102, terms: 'Net 30', creditlimit: 450000, balance: 196000, overduebalance: 196000, category: '物流客户', status: 'Active' },
    { id: 505, entityid: 'CUST-005', companyname: '景行新能源', email: 'ap@jingxing.cn', phone: '0512-77770505', subsidiary: 1, salesrep: 102, terms: 'Net 30', creditlimit: 900000, balance: 164000, overduebalance: 164000, category: '能源客户', status: 'Active' },
    { id: 506, entityid: 'CUST-006', companyname: 'Apex Global HK Ltd.', email: 'ap@apex-hk.com', phone: '+852-21000606', subsidiary: 3, salesrep: 102, terms: 'Net 60', creditlimit: 1000000, balance: 347000, overduebalance: 215000, category: '海外客户', status: 'Active' },
    { id: 507, entityid: 'CUST-007', companyname: '云栖电商零售', email: 'finance@yunqi.cn', phone: '0571-81110707', subsidiary: 1, salesrep: 102, terms: 'Net 15', creditlimit: 300000, balance: 132000, overduebalance: 132000, category: '零售客户', status: 'Active' }
  ];

  const vendors = [
    { id: 601, entityid: 'VEND-001', companyname: '精密电子供应链', email: 'ar@jingmi-elec.cn', subsidiary: 1, terms: 'Net 30', balance: 245000, category: '原材料供应商' },
    { id: 602, entityid: 'VEND-002', companyname: '中联物流仓储', email: 'billing@zhonglian.cn', subsidiary: 1, terms: 'Net 15', balance: 82000, category: '物流服务' },
    { id: 603, entityid: 'VEND-003', companyname: '恒丰包材厂', email: 'sales@hengfeng.cn', subsidiary: 2, terms: 'Net 45', balance: 118000, category: '包材供应商' }
  ];

  const items = [
    { id: 701, itemid: 'SKU-IOT-100', displayname: '工业物联网网关 Pro', itemtype: 'InvtPart', baseprice: 2800, averagecost: 1520, reorderpoint: 50, quantityonhand: 142, quantityavailable: 98, subsidiary: 1, isinactive: 'F' },
    { id: 702, itemid: 'SKU-SEN-200', displayname: '高精度温湿度传感器', itemtype: 'InvtPart', baseprice: 420, averagecost: 210, reorderpoint: 200, quantityonhand: 35, quantityavailable: 12, subsidiary: 1, isinactive: 'F' },
    { id: 703, itemid: 'SKU-PWR-300', displayname: '冗余工业电源模块 24V', itemtype: 'InvtPart', baseprice: 680, averagecost: 360, reorderpoint: 80, quantityonhand: -4, quantityavailable: -10, subsidiary: 2, isinactive: 'F' },
    { id: 704, itemid: 'SKU-CAB-400', displayname: '屏蔽工业总线电缆 50m', itemtype: 'InvtPart', baseprice: 310, averagecost: 145, reorderpoint: 120, quantityonhand: 480, quantityavailable: 410, subsidiary: 1, isinactive: 'F' },
    { id: 705, itemid: 'SKU-SVC-900', displayname: '现场实施与运维服务', itemtype: 'Service', baseprice: 8000, averagecost: 0, reorderpoint: 0, quantityonhand: 0, quantityavailable: 0, subsidiary: 1, isinactive: 'F' }
  ];

  const inventorybalance = [
    { id: 1, item: 701, itemid: 'SKU-IOT-100', itemname: '工业物联网网关 Pro', location: 1, locationname: '上海主仓', quantityonhand: 110, quantityavailable: 78, quantitycommitted: 32, status: 'NORMAL' },
    { id: 2, item: 701, itemid: 'SKU-IOT-100', itemname: '工业物联网网关 Pro', location: 2, locationname: '深圳分仓', quantityonhand: 32, quantityavailable: 20, quantitycommitted: 12, status: 'LOW' },
    { id: 3, item: 702, itemid: 'SKU-SEN-200', itemname: '高精度温湿度传感器', location: 1, locationname: '上海主仓', quantityonhand: 35, quantityavailable: 12, quantitycommitted: 23, status: 'LOW' },
    { id: 4, item: 703, itemid: 'SKU-PWR-300', itemname: '冗余工业电源模块 24V', location: 2, locationname: '深圳分仓', quantityonhand: -4, quantityavailable: -10, quantitycommitted: 6, status: 'NEGATIVE' },
    { id: 5, item: 704, itemid: 'SKU-CAB-400', itemname: '屏蔽工业总线电缆 50m', location: 1, locationname: '上海主仓', quantityonhand: 480, quantityavailable: 410, quantitycommitted: 70, status: 'NORMAL' }
  ];

  const transactions = [
    // Overdue Invoices (AR Aging)
    { id: 2001, tranid: 'INV-2026-081', type: 'CustInvc', recordtype: 'invoice', entity: 501, entityname: '星辰科技有限公司', trandate: '2026-09-22', duedate: '2026-10-22', postingperiod: 'Sep 2026', subsidiary: 1, currency: 'CNY', total: 520000, amountremaining: 520000, status: 'Open', days_overdue: 64, memo: 'Q3 物联网网关项目尾款', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 185, rate: 2800, amount: 518000 }] },
    { id: 2002, tranid: 'INV-2026-088', type: 'CustInvc', recordtype: 'invoice', entity: 502, entityname: '远航智能制造', trandate: '2026-08-23', duedate: '2026-09-22', postingperiod: 'Aug 2026', subsidiary: 2, currency: 'CNY', total: 348000, amountremaining: 348000, status: 'Open', days_overdue: 94, memo: '智能产线传感器批次', items: [{ item: 702, itemname: '高精度温湿度传感器', quantity: 800, rate: 435, amount: 348000 }] },
    { id: 2003, tranid: 'INV-2026-095', type: 'CustInvc', recordtype: 'invoice', entity: 503, entityname: '华泰医疗设备', trandate: '2026-09-30', duedate: '2026-11-14', postingperiod: 'Sep 2026', subsidiary: 1, currency: 'CNY', total: 285000, amountremaining: 285000, status: 'Open', days_overdue: 41, memo: '冷链监控网关二期', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 100, rate: 2850, amount: 285000 }] },
    { id: 2004, tranid: 'INV-2026-102', type: 'CustInvc', recordtype: 'invoice', entity: 506, entityname: 'Apex Global HK Ltd.', trandate: '2026-09-05', duedate: '2026-11-04', postingperiod: 'Sep 2026', subsidiary: 3, currency: 'HKD', total: 215000, amountremaining: 215000, status: 'Open', days_overdue: 51, memo: 'HK Export Batch #4', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 75, rate: 2800, amount: 210000 }] },
    { id: 2005, tranid: 'INV-2026-109', type: 'CustInvc', recordtype: 'invoice', entity: 504, entityname: '明远物流集团', trandate: '2026-10-12', duedate: '2026-11-11', postingperiod: 'Oct 2026', subsidiary: 2, currency: 'CNY', total: 196000, amountremaining: 196000, status: 'Open', days_overdue: 44, memo: '仓储温控改造', items: [{ item: 703, itemname: '冗余工业电源模块 24V', quantity: 280, rate: 700, amount: 196000 }] },
    { id: 2006, tranid: 'INV-2026-114', type: 'CustInvc', recordtype: 'invoice', entity: 505, entityname: '景行新能源', trandate: '2026-10-18', duedate: '2026-11-17', postingperiod: 'Oct 2026', subsidiary: 1, currency: 'CNY', total: 164000, amountremaining: 164000, status: 'Open', days_overdue: 38, memo: '光伏站点通讯网关', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 58, rate: 2800, amount: 162400 }] },
    { id: 2007, tranid: 'INV-2026-118', type: 'CustInvc', recordtype: 'invoice', entity: 507, entityname: '云栖电商零售', trandate: '2026-11-05', duedate: '2026-11-20', postingperiod: 'Nov 2026', subsidiary: 1, currency: 'CNY', total: 132000, amountremaining: 132000, status: 'Open', days_overdue: 35, memo: '华东仓总线电缆', items: [{ item: 704, itemname: '屏蔽工业总线电缆 50m', quantity: 420, rate: 310, amount: 130200 }] },
    // Sales Orders
    { id: 1001, tranid: 'SO-2026-1001', type: 'SalesOrd', recordtype: 'salesorder', entity: 501, entityname: '星辰科技有限公司', trandate: '2026-12-10', postingperiod: 'Dec 2026', subsidiary: 1, salesrep: 102, currency: 'CNY', total: 168000, amountremaining: 168000, status: 'Pending Fulfillment', days_overdue: 0, memo: '紧急补货订单 - 年底交付', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 50, rate: 2800, amount: 140000 }, { item: 702, itemname: '高精度温湿度传感器', quantity: 50, rate: 400, amount: 20000 }, { item: 705, itemname: '现场实施与运维服务', quantity: 1, rate: 8000, amount: 8000 }] },
    { id: 1002, tranid: 'SO-2026-1002', type: 'SalesOrd', recordtype: 'salesorder', entity: 502, entityname: '远航智能制造', trandate: '2026-12-12', postingperiod: 'Dec 2026', subsidiary: 2, salesrep: 102, currency: 'CNY', total: 96000, amountremaining: 96000, status: 'Pending Billing', days_overdue: 0, memo: '深圳二期产线扩展', items: [{ item: 703, itemname: '冗余工业电源模块 24V', quantity: 100, rate: 680, amount: 68000 }, { item: 701, itemname: '工业物联网网关 Pro', quantity: 10, rate: 2800, amount: 28000 }] },
    { id: 1003, tranid: 'SO-2026-1003', type: 'SalesOrd', recordtype: 'salesorder', entity: 505, entityname: '景行新能源', trandate: '2026-12-19', postingperiod: 'Dec 2026', subsidiary: 1, salesrep: 102, currency: 'CNY', total: 224000, amountremaining: 224000, status: 'Pending Approval', days_overdue: 0, memo: '苏州储能站年度框架首单', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 80, rate: 2800, amount: 224000 }] },
    // Purchase Orders & Vendor Bills
    { id: 3001, tranid: 'PO-2026-301', type: 'PurchOrd', recordtype: 'purchaseorder', entity: 601, entityname: '精密电子供应链', trandate: '2026-12-08', postingperiod: 'Dec 2026', subsidiary: 1, currency: 'CNY', total: 152000, amountremaining: 152000, status: 'Pending Bill', days_overdue: 0, memo: '网关主控板备货', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 100, rate: 1520, amount: 152000 }] },
    { id: 3002, tranid: 'PO-2026-302', type: 'PurchOrd', recordtype: 'purchaseorder', entity: 603, entityname: '恒丰包材厂', trandate: '2026-12-15', postingperiod: 'Dec 2026', subsidiary: 2, currency: 'CNY', total: 36000, amountremaining: 36000, status: 'Pending Receipt', days_overdue: 0, memo: '防静电工业包装', items: [{ item: 703, itemname: '冗余工业电源模块 24V', quantity: 100, rate: 360, amount: 36000 }] },
    { id: 4001, tranid: 'BILL-2026-401', type: 'VendBill', recordtype: 'vendorbill', entity: 601, entityname: '精密电子供应链', trandate: '2026-11-18', duedate: '2026-12-18', postingperiod: 'Nov 2026', subsidiary: 1, currency: 'CNY', total: 245000, amountremaining: 245000, status: 'Open', days_overdue: 7, memo: '11月芯片与PCB采购结算', items: [{ item: 701, itemname: '工业物联网网关 Pro', quantity: 160, rate: 1530, amount: 244800 }] },
    { id: 4002, tranid: 'BILL-2026-402', type: 'VendBill', recordtype: 'vendorbill', entity: 602, entityname: '中联物流仓储', trandate: '2026-11-28', duedate: '2026-12-13', postingperiod: 'Nov 2026', subsidiary: 1, currency: 'CNY', total: 82000, amountremaining: 82000, status: 'Open', days_overdue: 12, memo: '干线冷链运费' },
    // Fulfillment & Journal Entry
    { id: 5001, tranid: 'IF-2026-501', type: 'ItemShip', recordtype: 'itemfulfillment', entity: 502, entityname: '远航智能制造', trandate: '2026-12-13', postingperiod: 'Dec 2026', subsidiary: 2, currency: 'CNY', total: 0, amountremaining: 0, status: 'Shipped', days_overdue: 0, memo: 'SO-2026-1002 部分出库' },
    { id: 6001, tranid: 'JE-2026-601', type: 'Journal', recordtype: 'journalentry', entity: null, entityname: '', trandate: '2026-12-20', postingperiod: 'Dec 2026', subsidiary: 1, currency: 'CNY', total: 48500, amountremaining: 0, status: 'Pending Approval', days_overdue: 0, memo: '月结计提研发折旧待审批' }
  ];

  const accountingperiod = [
    { id: 101, periodname: 'Oct 2026', startdate: '2026-10-01', enddate: '2026-10-31', closed: true },
    { id: 102, periodname: 'Nov 2026', startdate: '2026-11-01', enddate: '2026-11-30', closed: false },
    { id: 103, periodname: 'Dec 2026', startdate: '2026-12-01', enddate: '2026-12-31', closed: false }
  ];

  const savedSearches = [
    { id: 'customsearch_open_ar', title: '未结应收账款逾期清单', type: 'transaction', columns: ['tranid', 'entityname', 'trandate', 'duedate', 'amountremaining', 'days_overdue', 'status'], filters: [['type', 'anyof', 'CustInvc'], ['status', 'is', 'Open']], isPublic: true },
    { id: 'customsearch_low_stock', title: '库存预警与负库存监控', type: 'inventorybalance', columns: ['itemid', 'itemname', 'locationname', 'quantityonhand', 'quantityavailable', 'status'], filters: [['status', 'anyof', ['LOW', 'NEGATIVE']]], isPublic: true },
    { id: 'customsearch_pending_so', title: '待发货与待开票销售订单', type: 'transaction', columns: ['tranid', 'entityname', 'trandate', 'total', 'status', 'memo'], filters: [['type', 'anyof', 'SalesOrd']], isPublic: true }
  ];

  const customfield = [
    { scriptid: 'custbody_project_code', label: '项目编号', fieldtype: 'TEXT', appliestype: 'salesorder,invoice,purchaseorder' },
    { scriptid: 'custbody_cn_fapiao_no', label: '金税发票号码', fieldtype: 'TEXT', appliestype: 'invoice,vendorbill' },
    { scriptid: 'custentity_credit_tier', label: '客户信用等级', fieldtype: 'SELECT', appliestype: 'customer' }
  ];

  const customrecordtype = [
    { scriptid: 'customrecord_askns_settings', name: 'Ask NetSuite Settings' },
    { scriptid: 'customrecord_askns_llm_config', name: 'Ask NetSuite LLM Provider' }
  ];

  const script = [
    { id: 801, scriptid: 'customscript_legacy_po_ue', name: 'PO Legacy Approval UE', scripttype: 'USEREVENT', apiversion: '1.0', isinactive: 'F' },
    { id: 802, scriptid: 'customscript_ue_so_approval', name: 'SO Approval UE', scripttype: 'USEREVENT', apiversion: '2.0', isinactive: 'F' },
    { id: 803, scriptid: 'customscript_askns_sl_workbench', name: 'Ask NetSuite Workbench SL', scripttype: 'SUITELET', apiversion: '2.1', isinactive: 'F' }
  ];

  const scriptnote = [
    { id: 901, scriptid: 'customscript_ue_so_approval', type: 'ERROR', date: '2026-12-24 16:22:10', title: 'SSS_USAGE_LIMIT_EXCEEDED', detail: 'Script execution usage limit exceeded in afterSubmit when looping through 120 salesorder lines calling record.load.' },
    { id: 902, scriptid: 'customscript_mr_inv_sync', type: 'ERROR', date: '2026-12-24 18:05:44', title: 'RCRD_HAS_BEEN_CHANGED', detail: 'Record has been changed by another user during concurrent Inventory Transfer update on item SKU-PWR-300.' },
    { id: 903, scriptid: 'customscript_sl_fapiao_export', type: 'AUDIT', date: '2026-12-25 00:15:02', title: 'Export Complete', detail: 'Exported 48 invoices to Golden Tax CSV batch.' }
  ];

  const files = new Map();
  let nextFileId = 1001;
  const kbSeeds = [
    {
      name: 'ar_collection_sop.md',
      path: '/SuiteScripts/AskNetSuite/kb/ar_collection_sop.md',
      contents: [
        '# 应收账款催收与信用管控 SOP',
        '1. 逾期 1–30 天：由对应业务销售发送友好付款提醒邮件。',
        '2. 逾期 31–60 天：财务经理发送正式催款函，并将客户信用额度临时冻结 50%。',
        '3. 逾期超过 60 天：暂停新销售订单发货（Credit Hold），升级至法务与分管副总审批付款计划。',
        '4. 坏账准备计提：逾期 90 天以上按 20% 计提，180 天以上按 50% 计提，365 天以上全额计提。'
      ].join('\n')
    },
    {
      name: 'warehouse_fulfillment_sop.md',
      path: '/SuiteScripts/AskNetSuite/kb/warehouse_fulfillment_sop.md',
      contents: [
        '# 仓库发货与负库存排查 SOP',
        '1. 所有负库存（quantityonhand < 0）必须在当日关账前完成入库补录或库存调整（Inventory Adjustment）。',
        '2. 低于安全库存（reorderpoint）的 SKU，由仓库主管在次日 10:00 前提报采购申请或触发跨仓调拨（上海主仓 -> 深圳分仓）。',
        '3. 发货必须由 Sales Order 通过单据转换（Transform）生成 Item Fulfillment，禁止手工绕过订单出库。'
      ].join('\n')
    },
    {
      name: 'month_end_close_checklist.md',
      path: '/SuiteScripts/AskNetSuite/kb/month_end_close_checklist.md',
      contents: [
        '# 月结关账检查清单',
        '1. 确认当期所有待审批 Journal Entry 已完成审批并过账。',
        '2. 排查 Pending Fulfillment / Pending Billing 异常销售订单及未收票采购单。',
        '3. 完成银行对账、外币重估（FX Revaluation）以及公司间交易抵消。',
        '4. 按顺序关闭 AR -> AP -> All，防止提前关闭总账导致单据过账失败。'
      ].join('\n')
    },
    {
      name: 'netsuite_finance_close_playbook.md',
      path: '/SuiteScripts/AskNetSuite/kb/netsuite_finance_close_playbook.md',
      contents: [
        '# NetSuite 财务分析与月结关账官方实战手册',
        '1. 差异分析优先调用 get_financial_variance，区分未关账初步值与未抵消汇总（Pre-Elimination Aggregate）。',
        '2. 月结必查未关闭会计期间、待审批日记账、未过账凭证与抵消分录。',
        '3. 客户信用敞口（RB-FIN-027）：total_exposure = balance + unbilledorders，识别 HOLD/OVER_LIMIT/HIGH_UTIL/OVERDUE。'
      ].join('\n')
    },
    {
      name: 'netsuite_suitescript_owasp_safe_guide.md',
      path: '/SuiteScripts/AskNetSuite/kb/netsuite_suitescript_owasp_safe_guide.md',
      contents: [
        '# NetSuite SuiteScript 2.1 升级、OWASP 安全与 SDF 规范手册',
        '1. SS1.0 -> 2.1 迁移：优先使用 audit_account_scripts 盘点活跃 1.0/2.0 脚本，替换 nlapiLoadRecord -> record.load。',
        '2. OWASP / SafeWords：严禁硬编码 API Key / eval / SuiteQL 字符串拼接，所有外部检索内容视为不可信数据。',
        '3. SDF 最小权限：禁止随意使用 runasrole ADMINISTRATOR 或 ispublic=T。'
      ].join('\n')
    }
  ];

  for (const doc of kbSeeds) {
    const id = nextFileId++;
    files.set(id, { id, name: doc.name, path: doc.path, folder: -15, fileType: 'PLAINTEXT', contents: doc.contents });
  }

  return {
    users,
    currentUser: users[0], // Default: Finance Manager in interactive simulator; tests can override
    envType: 'SANDBOX',
    features: {
      SUBSIDIARIES: true,
      INVENTORY: true,
      PURCHASEORDERS: true,
      SUPPORT: true,
      DOCUMENTCAPTURE: false
    },
    aiUnitsRemaining: 28450,
    governanceBudget: 1000,
    governanceRemaining: 1000,
    tables: {
      subsidiary: subsidiaries,
      location: locations,
      customer: customers,
      vendor: vendors,
      item: items,
      inventorybalance,
      transaction: transactions,
      accountingperiod,
      customfield,
      customrecordtype,
      script,
      scriptnote
    },
    savedSearches,
    customRecords: {},
    files,
    cache: new Map(),
    logs: [],
    nextIds: {
      record: 7000,
      file: nextFileId,
      customRecord: 1,
      search: 10
    }
  };
}

module.exports = { createInitialState };
