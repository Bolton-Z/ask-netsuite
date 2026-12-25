/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['./tool_analytics', './tool_records', './tool_admin', './tool_navigation'], (analytics, records, admin, nav) => {
  const TOOL_DEFS = [
    { name: 'discover_schema', description: 'Discover NetSuite tables, enabled features, and custom fields for SuiteQL queries.', category: 'READ', parameters: [{ name: 'topic', description: 'Domain topic such as finance, sales, warehouse', type: 'STRING' }] },
    { name: 'run_suiteql', description: 'Execute a read-only SELECT SuiteQL query against NetSuite ERP data.', category: 'READ', parameters: [{ name: 'sql', description: 'Read-only SELECT SuiteQL query', type: 'STRING', required: true }, { name: 'purpose', description: 'Short explanation of what this query retrieves', type: 'STRING' }] },
    { name: 'list_saved_searches', description: 'List available Saved Searches by keyword or type.', category: 'READ', parameters: [{ name: 'keyword', description: 'Optional keyword', type: 'STRING' }, { name: 'type', description: 'Optional record type', type: 'STRING' }] },
    { name: 'run_saved_search', description: 'Run an existing Saved Search by ID and return rows.', category: 'READ', parameters: [{ name: 'searchId', description: 'Saved search ID', type: 'STRING', required: true }] },
    { name: 'get_record_detail', description: 'Load a NetSuite record header fields and item lines.', category: 'READ', parameters: [{ name: 'recordType', description: 'Record type (e.g. salesorder, customer)', type: 'STRING', required: true }, { name: 'recordId', description: 'Internal ID', type: 'STRING', required: true }] },
    { name: 'search_knowledge_base', description: 'Search company SOPs and knowledge base documents.', category: 'READ', parameters: [{ name: 'query', description: 'Search keywords', type: 'STRING', required: true }] },
    { name: 'navigate_netsuite', description: 'Resolve a clickable link to a NetSuite record, saved search, or setup page.', category: 'READ', parameters: [{ name: 'target', description: 'Target page key', type: 'STRING' }, { name: 'recordType', description: 'Optional record type', type: 'STRING' }, { name: 'recordId', description: 'Optional record ID', type: 'STRING' }] },
    { name: 'propose_create_record', description: 'Create a pending approval draft to create a new NetSuite record (except itemfulfillment which requires transform).', category: 'WRITE', parameters: [{ name: 'recordType', description: 'Record type', type: 'STRING', required: true }, { name: 'fields', description: 'JSON string or object of body fields', type: 'STRING', required: true }, { name: 'summary', description: 'Human-readable summary', type: 'STRING' }] },
    { name: 'propose_transform_record', description: 'Create a pending approval draft to transform salesorder->itemfulfillment, salesorder->invoice, or purchaseorder->vendorbill.', category: 'WRITE', parameters: [{ name: 'fromType', description: 'Source record type', type: 'STRING', required: true }, { name: 'fromId', description: 'Source internal ID', type: 'STRING', required: true }, { name: 'toType', description: 'Target record type', type: 'STRING', required: true }, { name: 'summary', description: 'Human-readable summary', type: 'STRING' }] },
    { name: 'propose_update_record', description: 'Create a pending approval draft to update header or regular sublist lines of an existing record.', category: 'WRITE', parameters: [{ name: 'recordType', description: 'Record type', type: 'STRING', required: true }, { name: 'recordId', description: 'Record internal ID', type: 'STRING', required: true }, { name: 'fields', description: 'JSON object of fields to update', type: 'STRING', required: true }, { name: 'summary', description: 'Summary', type: 'STRING' }] },
    { name: 'propose_create_saved_search', description: 'Dry-run preview and propose saving a new NetSuite Saved Search.', category: 'SEARCH_SAVE', parameters: [{ name: 'title', description: 'Saved Search title', type: 'STRING', required: true }, { name: 'type', description: 'Record type', type: 'STRING', required: true }, { name: 'columns', description: 'JSON array of column IDs', type: 'STRING', required: true }, { name: 'filters', description: 'JSON array of filter expressions', type: 'STRING' }] },
    { name: 'propose_suitescript', description: 'Propose saving a generated SuiteScript 2.1 file to File Cabinet after Admin approval.', category: 'ADMIN', parameters: [{ name: 'fileName', description: 'JS filename', type: 'STRING', required: true }, { name: 'code', description: 'SuiteScript 2.1 source code', type: 'STRING', required: true }, { name: 'summary', description: 'Description', type: 'STRING' }] },
    { name: 'generate_sdf_change_pack', description: 'Generate downloadable SDF XML change pack (CUSTOM_FIELD, WORKFLOW, SCRIPT, CUSTOM_RECORD, CUSTOM_FORM guide).', category: 'ADMIN', parameters: [{ name: 'kind', description: 'CUSTOM_FIELD | WORKFLOW | SCRIPT | CUSTOM_RECORD | CUSTOM_FORM', type: 'STRING', required: true }, { name: 'spec', description: 'JSON spec object', type: 'STRING', required: true }] },
    { name: 'diagnose_script_logs', description: 'Read recent NetSuite script execution logs for error troubleshooting.', category: 'ADMIN', parameters: [{ name: 'scriptId', description: 'Optional script ID filter', type: 'STRING' }, { name: 'limit', description: 'Max rows', type: 'INTEGER' }] }
  ];

  function parseMaybeJson(val, fb) {
    if (val === null || val === undefined) return fb;
    if (typeof val === 'object') return val;
    try { return JSON.parse(val); } catch (_) { return fb; }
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

    switch (name) {
      case 'discover_schema': return analytics.discoverSchema(args);
      case 'run_suiteql': return analytics.runSuiteQl(args);
      case 'list_saved_searches': return { ok: true, searches: analytics.listSavedSearches(args) };
      case 'run_saved_search': return analytics.runSavedSearch(args);
      case 'get_record_detail': return records.getRecordDetail(args);
      case 'search_knowledge_base': return nav.searchKnowledgeBase(args, ctx.currentUser);
      case 'navigate_netsuite': return nav.navigateNetSuite(args);
      case 'propose_create_record': return records.proposeCreateRecord(Object.assign({}, args, { fields: parseMaybeJson(args.fields, {}), sublists: parseMaybeJson(args.sublists, {}) }), ctx);
      case 'propose_transform_record': return records.proposeTransformRecord(Object.assign({}, args, { fields: parseMaybeJson(args.fields, {}) }), ctx);
      case 'propose_update_record': return records.proposeUpdateRecord(Object.assign({}, args, { fields: parseMaybeJson(args.fields, {}), sublists: parseMaybeJson(args.sublists, {}) }), ctx);
      case 'propose_create_saved_search': return records.proposeCreateSavedSearch(Object.assign({}, args, { columns: parseMaybeJson(args.columns, []), filters: parseMaybeJson(args.filters, []) }), ctx);
      case 'propose_suitescript': return admin.proposeSuiteScript(args, ctx);
      case 'generate_sdf_change_pack': return admin.generateSdfChangePack({ kind: args.kind, spec: parseMaybeJson(args.spec, {}) }, ctx);
      case 'diagnose_script_logs': return admin.diagnoseScriptLogs(args, ctx);
      default: return { ok: false, error: `Unhandled tool: ${name}` };
    }
  }

  return { TOOL_DEFS, getToolsForPolicy, executeTool };
});
