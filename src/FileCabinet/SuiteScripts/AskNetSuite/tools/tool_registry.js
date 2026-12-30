/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['./tool_analytics', './tool_records', './tool_admin', './tool_navigation'], (analytics, records, admin, nav) => {
  const TOOL_DEFS = [
    { name: 'get_customer_360', description: "Retrieve a NetSuite customer's full 360 profile: credit limit, balance, overdue balance, unbilled orders, and recent sales orders/invoices/payments. Prefer this for any customer 360 or customer credit/order/invoice inquiry.", category: 'READ', parameters: [{ name: 'keyword', description: 'Customer name, Chinese or English company name, entity ID, or numeric internal ID', type: 'STRING' }, { name: 'customerId', description: 'Optional internal customer ID', type: 'STRING' }] },
    { name: 'get_inventory_exceptions', description: 'Find negative stock, out-of-stock, and low-stock warning items (by AggregateItemLocation/inventorybalance with N/search fallback and JS status classification). ALWAYS prefer this over raw SuiteQL on inventorybalance.', category: 'READ', parameters: [{ name: 'keyword', description: 'Optional item SKU/name keyword', type: 'STRING' }, { name: 'locationId', description: 'Optional numeric location ID filter', type: 'STRING' }, { name: 'maxRows', description: 'Max rows to return (default 50)', type: 'INTEGER' }] },
    { name: 'get_ar_aging', description: 'Analyze open/overdue customer invoices (AR aging buckets, unpaid amounts, overdue days, top customers). ALWAYS prefer this over raw SuiteQL with days_overdue or amountremaining.', category: 'READ', parameters: [{ name: 'customerKeyword', description: 'Optional customer name/keyword filter', type: 'STRING' }, { name: 'minDaysOverdue', description: 'Optional minimum overdue days filter (e.g. 30)', type: 'INTEGER' }, { name: 'maxRows', description: 'Max rows to return (default 50)', type: 'INTEGER' }] },
    { name: 'get_ap_aging', description: 'Analyze open/overdue vendor bills (AP aging buckets, payment priority, unpaid amounts, top vendors). ALWAYS prefer this over raw SuiteQL on VendBill.', category: 'READ', parameters: [{ name: 'vendorKeyword', description: 'Optional vendor name/keyword filter', type: 'STRING' }, { name: 'minDaysOverdue', description: 'Optional minimum overdue days filter', type: 'INTEGER' }, { name: 'maxRows', description: 'Max rows to return (default 50)', type: 'INTEGER' }] },
    { name: 'get_period_close_status', description: 'Run month-end period close readiness check: open accounting periods, pending-approval Journal Entries, unposted transactions, elimination entries, and pending-billing orders.', category: 'READ', parameters: [{ name: 'maxRows', description: 'Max rows per check (default 20)', type: 'INTEGER' }] },
    { name: 'run_financial_report', description: 'Run a NetSuite GL-based financial statement report (income_statement, comparative_income_statement, balance_sheet, or trial_balance) using transactionaccountingline, account, accountingperiod, primary accountingbook, and consolidatedexchangerate. ALWAYS use this for profit/loss (利润表/利润对比/损益分析), Balance Sheet (资产负债表), Trial Balance (试算平衡表), or "run report" requests. Accepts YYYY-MM-DD, YYYY, YYYY-MM, or YYYY-Qn dates. Auto-discovers available fiscal years when a requested period has no GL data and returns a 1-click native NetSuite report link.', category: 'READ', parameters: [{ name: 'reportType', description: 'income_statement | comparative_income_statement | balance_sheet | trial_balance (default income_statement; auto comparative when compare dates provided)', type: 'STRING' }, { name: 'startDate', description: 'Start date (YYYY-MM-DD, YYYY, YYYY-MM, or YYYY-Qn)', type: 'STRING' }, { name: 'endDate', description: 'End date (YYYY-MM-DD, YYYY, YYYY-MM, or YYYY-Qn)', type: 'STRING' }, { name: 'compareStartDate', description: 'Optional comparison period start date (YYYY-MM-DD, YYYY, YYYY-MM, or YYYY-Qn)', type: 'STRING' }, { name: 'compareEndDate', description: 'Optional comparison period end date (YYYY-MM-DD, YYYY, YYYY-MM, or YYYY-Qn)', type: 'STRING' }, { name: 'subsidiaryId', description: 'Optional numeric subsidiary ID', type: 'STRING' }, { name: 'maxRows', description: 'Max accounts to return (default 100)', type: 'INTEGER' }] },
    { name: 'get_financial_variance', description: 'Analyze P&L financial variance (Actuals vs Budget with auto-fallback to Prior Period, or Actuals vs Prior Period). Applies GL normal balance sign rules and flags open periods & pre-elimination aggregates.', category: 'READ', parameters: [{ name: 'mode', description: 'prior_period or budget (default prior_period)', type: 'STRING' }, { name: 'startDate', description: 'Start date YYYY-MM-DD or YYYY/YYYY-MM/YYYY-Qn', type: 'STRING' }, { name: 'endDate', description: 'End date YYYY-MM-DD or YYYY/YYYY-MM/YYYY-Qn', type: 'STRING' }, { name: 'priorStartDate', description: 'Optional prior period start YYYY-MM-DD or YYYY/YYYY-MM/YYYY-Qn', type: 'STRING' }, { name: 'priorEndDate', description: 'Optional prior period end YYYY-MM-DD or YYYY/YYYY-MM/YYYY-Qn', type: 'STRING' }, { name: 'subsidiaryId', description: 'Optional numeric subsidiary ID', type: 'STRING' }, { name: 'maxRows', description: 'Max accounts to return (default 50)', type: 'INTEGER' }] },
    { name: 'get_credit_exposure', description: 'Analyze customer credit exposure (balance + unbilled orders vs creditlimit, utilization %, over-limit amount, credit hold status per Oracle RB-FIN-027).', category: 'READ', parameters: [{ name: 'customerKeyword', description: 'Optional customer name/keyword filter', type: 'STRING' }, { name: 'onlyExceptions', description: 'If true, return only HOLD/OVER_LIMIT/HIGH_UTIL/OVERDUE customers', type: 'BOOLEAN' }, { name: 'maxRows', description: 'Max rows to return (default 50)', type: 'INTEGER' }] },
    { name: 'get_item_availability', description: 'Lookup per-location inventory availability (on hand, available, committed, on order, backordered, reorder point) plus incoming open Purchase Orders (per Oracle RB-OPS-005).', category: 'READ', parameters: [{ name: 'keyword', description: 'Optional item SKU or display name keyword', type: 'STRING' }, { name: 'itemId', description: 'Optional numeric item internal ID', type: 'STRING' }, { name: 'locationId', description: 'Optional numeric location ID', type: 'STRING' }, { name: 'maxRows', description: 'Max rows to return (default 50)', type: 'INTEGER' }] },
    { name: 'get_item_purchasing_history', description: 'Analyze historical Purchase Orders and Vendor Bills for an item to compare suppliers, latest/min/max unit rates, and open POs (per Oracle RB-OPS-016 / RB-OPS-012).', category: 'READ', parameters: [{ name: 'keyword', description: 'Optional item SKU, name, vendor, or PO keyword', type: 'STRING' }, { name: 'itemId', description: 'Optional numeric item internal ID', type: 'STRING' }, { name: 'maxRows', description: 'Max lines to return (default 40)', type: 'INTEGER' }] },
    { name: 'get_pending_orders', description: 'List pending Sales Orders or Purchase Orders by stage (pending_fulfillment, pending_approval, pending_billing, pending_receipt, all).', category: 'READ', parameters: [{ name: 'orderType', description: 'salesorder or purchaseorder (default salesorder)', type: 'STRING' }, { name: 'stage', description: 'pending_fulfillment | pending_approval | pending_billing | pending_receipt | all', type: 'STRING' }, { name: 'customerKeyword', description: 'Optional customer/vendor name keyword', type: 'STRING' }, { name: 'maxRows', description: 'Max rows to return (default 30)', type: 'INTEGER' }] },
    { name: 'get_order_fulfillment_status', description: 'Check fulfillment/shipment status, ordered vs shipped line quantities, and linked Item Fulfillments for a Sales Order (by tranId like SO1168, internal orderId, or customer name). Prefer this for any order fulfillment/shipping status inquiry.', category: 'READ', parameters: [{ name: 'tranId', description: 'Optional Sales Order number (e.g. SO1168, SO-2026-1001)', type: 'STRING' }, { name: 'orderId', description: 'Optional internal Sales Order ID', type: 'STRING' }, { name: 'customerKeyword', description: 'Optional customer name/keyword to list their Sales Orders and fulfillment status', type: 'STRING' }] },
    { name: 'describe_record_fields', description: 'Inspect mandatory fields, key optional fields, and valid subsidiary-scoped location options for a NetSuite record type before creating a draft.', category: 'READ', parameters: [{ name: 'recordType', description: 'Record type (e.g. salesorder, purchaseorder, invoice, vendorbill, inventorytransfer)', type: 'STRING', required: true }, { name: 'entityId', description: 'Optional customer/vendor internal ID to scope subsidiary options', type: 'STRING' }, { name: 'subsidiaryId', description: 'Optional subsidiary internal ID', type: 'STRING' }] },
    { name: 'search_records', description: 'Search NetSuite records (customer, vendor, item, location, subsidiary, department, class, currency, account, term, transaction, salesorder, invoice, purchaseorder, vendorbill, employee) by name, number, or keyword.', category: 'READ', parameters: [{ name: 'recordType', description: 'Record type: customer, vendor, item, location, subsidiary, department, class, currency, account, term, transaction, salesorder, invoice, purchaseorder, vendorbill, or employee', type: 'STRING', required: true }, { name: 'keyword', description: 'Optional search keyword or document number', type: 'STRING' }, { name: 'limit', description: 'Max rows to return (default 20)', type: 'INTEGER' }] },
    { name: 'discover_schema', description: 'Discover NetSuite tables, enabled features, and custom fields for SuiteQL queries.', category: 'READ', parameters: [{ name: 'topic', description: 'Domain topic such as finance, sales, warehouse', type: 'STRING' }] },
    { name: 'run_suiteql', description: 'Execute a read-only SELECT SuiteQL query against NetSuite ERP data.', category: 'READ', parameters: [{ name: 'sql', description: 'Read-only SELECT SuiteQL query', type: 'STRING', required: true }, { name: 'purpose', description: 'Short explanation of what this query retrieves', type: 'STRING' }] },
    { name: 'list_saved_searches', description: 'List available Saved Searches by keyword or type.', category: 'READ', parameters: [{ name: 'keyword', description: 'Optional keyword', type: 'STRING' }, { name: 'type', description: 'Optional record type', type: 'STRING' }] },
    { name: 'run_saved_search', description: 'Run an existing Saved Search by ID and return rows.', category: 'READ', parameters: [{ name: 'searchId', description: 'Saved search ID', type: 'STRING', required: true }] },
    { name: 'get_record_detail', description: 'Load a NetSuite record header fields and item lines.', category: 'READ', parameters: [{ name: 'recordType', description: 'Record type (e.g. salesorder, customer)', type: 'STRING', required: true }, { name: 'recordId', description: 'Internal ID', type: 'STRING', required: true }] },
    { name: 'search_knowledge_base', description: 'Search company SOPs and knowledge base documents.', category: 'READ', parameters: [{ name: 'query', description: 'Search keywords', type: 'STRING', required: true }] },
    { name: 'navigate_netsuite', description: 'Resolve a clickable link to a NetSuite record, saved search, or setup page.', category: 'READ', parameters: [{ name: 'target', description: 'Target page key', type: 'STRING' }, { name: 'recordType', description: 'Optional record type', type: 'STRING' }, { name: 'recordId', description: 'Optional record ID', type: 'STRING' }] },
    { name: 'propose_create_record', description: 'Create a pending approval draft to create a new NetSuite record (except itemfulfillment which requires transform). Put body/header fields in fields and line arrays (e.g. item lines) in sublists.', category: 'WRITE', parameters: [{ name: 'recordType', description: 'Record type', type: 'STRING', required: true }, { name: 'fields', description: 'JSON string or object of body/header fields only (e.g. {"entity":1037,"memo":"..."})', type: 'STRING', required: true }, { name: 'sublists', description: 'Optional JSON object of sublist line arrays, e.g. {"item":[{"item":151,"quantity":2}]}', type: 'STRING' }, { name: 'summary', description: 'Human-readable summary', type: 'STRING' }] },
    { name: 'propose_transform_record', description: 'Create a pending approval draft to transform salesorder->itemfulfillment, salesorder->invoice, or purchaseorder->vendorbill.', category: 'WRITE', parameters: [{ name: 'fromType', description: 'Source record type', type: 'STRING', required: true }, { name: 'fromId', description: 'Source internal ID', type: 'STRING', required: true }, { name: 'toType', description: 'Target record type', type: 'STRING', required: true }, { name: 'fields', description: 'Optional JSON string or object of body/header fields', type: 'STRING' }, { name: 'sublists', description: 'Optional JSON object of sublist line arrays', type: 'STRING' }, { name: 'summary', description: 'Human-readable summary', type: 'STRING' }] },
    { name: 'propose_update_record', description: 'Create a pending approval draft to update header or regular sublist lines of an existing record.', category: 'WRITE', parameters: [{ name: 'recordType', description: 'Record type', type: 'STRING', required: true }, { name: 'recordId', description: 'Record internal ID', type: 'STRING', required: true }, { name: 'fields', description: 'JSON object of fields to update', type: 'STRING', required: true }, { name: 'sublists', description: 'Optional JSON object of sublist line operations/arrays', type: 'STRING' }, { name: 'summary', description: 'Summary', type: 'STRING' }] },
    { name: 'propose_create_saved_search', description: 'Dry-run preview and propose saving a new NetSuite Saved Search. Always use valid N/search filter tuples like [["mainline","is","T"],"AND",["status","anyof","SalesOrd:E","SalesOrd:F"]] and valid search columns (tranid, entity, trandate, duedate, statusref, amount, total, amountremaining, memo). Status codes: SalesOrd A=Pending Approval, B=Pending Fulfillment, D=Partially Fulfilled, E=Pending Billing/Partially Fulfilled, F=Pending Billing, G=Billed, H=Closed; PurchOrd A=Pending Approval, B=Pending Receipt, D=Partially Received, E/F=Pending Bill; CustInvc:A=Open; VendBill:A=Open.', category: 'SEARCH_SAVE', parameters: [{ name: 'title', description: 'Saved Search title', type: 'STRING', required: true }, { name: 'type', description: 'Record type (e.g. salesorder, purchaseorder, invoice, vendorbill, transaction, customer)', type: 'STRING', required: true }, { name: 'columns', description: 'JSON array of N/search column IDs (e.g. ["tranid","entity","trandate","statusref","total","memo"])', type: 'STRING', required: true }, { name: 'filters', description: 'JSON array of N/search filter expressions (e.g. [["mainline","is","T"],"AND",["status","anyof","SalesOrd:E","SalesOrd:F"]])', type: 'STRING' }] },
    { name: 'propose_suitescript', description: 'Propose saving a generated SuiteScript 2.1 file to File Cabinet after Admin approval (runs OWASP/SAFE static security check).', category: 'ADMIN', parameters: [{ name: 'fileName', description: 'JS filename', type: 'STRING', required: true }, { name: 'code', description: 'SuiteScript 2.1 source code', type: 'STRING', required: true }, { name: 'summary', description: 'Description', type: 'STRING' }] },
    { name: 'audit_account_scripts', description: 'Scan account SuiteScript API version inventory (1.0/2.0/2.1 retirement readiness) or perform OWASP/SAFE/SS1.0->2.1 static security audit on supplied code.', category: 'ADMIN', parameters: [{ name: 'scriptId', description: 'Optional script ID/name filter for inventory scan', type: 'STRING' }, { name: 'code', description: 'Optional SuiteScript source code to statically audit', type: 'STRING' }, { name: 'limit', description: 'Max scripts to scan (default 30)', type: 'INTEGER' }] },
    { name: 'generate_sdf_change_pack', description: 'Generate downloadable SDF XML change pack (CUSTOM_FIELD, WORKFLOW, SCRIPT, CUSTOM_RECORD, CUSTOM_FORM guide).', category: 'ADMIN', parameters: [{ name: 'kind', description: 'CUSTOM_FIELD | WORKFLOW | SCRIPT | CUSTOM_RECORD | CUSTOM_FORM', type: 'STRING', required: true }, { name: 'spec', description: 'JSON spec object', type: 'STRING', required: true }] },
    { name: 'diagnose_script_logs', description: 'Read recent NetSuite script execution logs for error troubleshooting.', category: 'ADMIN', parameters: [{ name: 'scriptId', description: 'Optional script ID filter', type: 'STRING' }, { name: 'limit', description: 'Max rows', type: 'INTEGER' }] }
  ];

  function parseMaybeJson(val, fb) {
    if (val === null || val === undefined) return fb;
    if (typeof val === 'object') return val;
    try { return JSON.parse(val); } catch (_) { return fb; }
  }

  function parseSearchArg(val, kind) {
    if (val === null || val === undefined) return [];
    if (typeof val === 'object') return val;
    const s = String(val).trim();
    if (!s) return [];
    try { return JSON.parse(s); } catch (_) {
      if (kind === 'columns') return s.split(',').map((c) => c.trim()).filter(Boolean);
      return [s];
    }
  }

  function getToolsForPolicy(rolePolicy) {
    return TOOL_DEFS.filter((td) => {
      if (td.category === 'READ') return true;
      if (td.category === 'WRITE') return Boolean(rolePolicy && rolePolicy.can_write_records);
      if (td.category === 'SEARCH_SAVE') return Boolean(rolePolicy && rolePolicy.can_save_search);
      if (td.category === 'ADMIN') return Boolean(rolePolicy && rolePolicy.can_admin_studio);
      return false;
    });
  }

  function executeTool(name, rawArgs, ctx) {
    const args = rawArgs || {};
    const def = TOOL_DEFS.find((t) => t.name === name);
    if (!def) return { ok: false, error: `Unknown tool: ${name}` };
    const allowed = getToolsForPolicy(ctx.rolePolicy).some((t) => t.name === name);
    if (!allowed) return { ok: false, code: 'FORBIDDEN', error: `Current role is not authorized to invoke tool: ${name}` };

    try {
      switch (name) {
        case 'get_customer_360': return analytics.getCustomer360(args);
        case 'get_inventory_exceptions': return analytics.getInventoryExceptions(args);
        case 'get_ar_aging': return analytics.getArAging(args);
        case 'get_ap_aging': return analytics.getApAging(args);
        case 'get_period_close_status': return analytics.getPeriodCloseStatus(args);
        case 'run_financial_report': return analytics.runFinancialReport(args);
        case 'get_financial_variance': return analytics.getFinancialVariance(args);
        case 'get_credit_exposure': return analytics.getCreditExposure(args);
        case 'get_item_availability': return analytics.getItemAvailability(args);
        case 'get_item_purchasing_history': return analytics.getItemPurchasingHistory(args);
        case 'get_pending_orders': return analytics.getPendingOrders(args);
        case 'get_order_fulfillment_status': return analytics.getOrderFulfillmentStatus(args);
        case 'describe_record_fields': return records.describeRecordFields(args);
        case 'search_records': return analytics.searchRecords(args);
        case 'discover_schema': return analytics.discoverSchema(args);
        case 'run_suiteql': return analytics.runSuiteQl(args);
        case 'list_saved_searches': return { ok: true, searches: analytics.listSavedSearches(args) };
        case 'run_saved_search': return analytics.runSavedSearch(args);
        case 'get_record_detail': return records.getRecordDetail(args);
        case 'search_knowledge_base': return nav.searchKnowledgeBase(args, ctx.currentUser);
        case 'navigate_netsuite': return nav.navigateNetSuite(args);
        case 'propose_create_record': return records.proposeCreateRecord(Object.assign({}, args, { fields: parseMaybeJson(args.fields, {}), sublists: parseMaybeJson(args.sublists, {}) }), ctx);
        case 'propose_transform_record': return records.proposeTransformRecord(Object.assign({}, args, { fields: parseMaybeJson(args.fields, {}), sublists: parseMaybeJson(args.sublists, {}) }), ctx);
        case 'propose_update_record': return records.proposeUpdateRecord(Object.assign({}, args, { fields: parseMaybeJson(args.fields, {}), sublists: parseMaybeJson(args.sublists, {}) }), ctx);
        case 'propose_create_saved_search': return records.proposeCreateSavedSearch(Object.assign({}, args, { columns: parseSearchArg(args.columns, 'columns'), filters: parseSearchArg(args.filters, 'filters') }), ctx);
        case 'propose_suitescript': return admin.proposeSuiteScript(args, ctx);
        case 'audit_account_scripts': return admin.auditAccountScripts(args, ctx);
        case 'generate_sdf_change_pack': return admin.generateSdfChangePack({ kind: args.kind, spec: parseMaybeJson(args.spec, {}) }, ctx);
        case 'diagnose_script_logs': return admin.diagnoseScriptLogs(args, ctx);
        default: return { ok: false, error: `Unhandled tool: ${name}` };
      }
    } catch (err) {
      return {
        ok: false,
        code: (err && err.name) || 'TOOL_ERROR',
        error: (err && err.message) || String(err)
      };
    }
  }

  return { TOOL_DEFS, getToolsForPolicy, executeTool };
});
