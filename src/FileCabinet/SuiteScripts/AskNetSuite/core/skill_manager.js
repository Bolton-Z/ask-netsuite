/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', 'N/search', 'N/log', './config_service'], (record, search, log, configService) => {
  const SKILL_REC = 'customrecord_askns_skill';

  const SYSTEM_SKILLS = [
    // FINANCE (3)
    { skill_code: 'fin_ar_overdue', name: '应收账款逾期分析', name_en: 'Overdue AR Aging Analysis', category: 'FINANCE', description: '查询逾期发票、按客户汇总账龄并生成 AI Canvas 图表与催收建议。', prompt_hint: '查询所有逾期超过 30 天的未结应收发票并按金额排序生成分析画布，附带催收 SOP 建议', instructions: 'Use run_suiteql on transaction (type=CustInvc, status=Open, days_overdue>0) and search_knowledge_base for AR collection SOP. Present KPI summary, ranked customer table, and bar chart in AI Canvas.', output_mode: 'CANVAS', recommended_tools: ['run_suiteql', 'search_knowledge_base'] },
    { skill_code: 'fin_period_close', name: '月结关账检查', name_en: 'Period Close Readiness', category: 'FINANCE', description: '核查待审批日记账、未关闭会计期间和未开票订单风险。', prompt_hint: '执行本月月结关账检查，列出待审批凭证与未关闭期间', instructions: 'Check accountingperiod where closed=false, pending Journal Entries, and Sales Orders pending billing. Compare with month-end close checklist in KB.', output_mode: 'CANVAS', recommended_tools: ['run_suiteql', 'search_knowledge_base'] },
    { skill_code: 'fin_ap_priority', name: '应付账款付款优先级', name_en: 'AP Payment Prioritization', category: 'FINANCE', description: '评估逾期供应商账单并给出付款排序建议。', prompt_hint: '分析当前待付供应商账单并给出付款优先级排序', instructions: 'Query transaction where type=VendBill and status=Open. Rank by days_overdue DESC and amountremaining DESC.', output_mode: 'CANVAS', recommended_tools: ['run_suiteql'] },
    // SALES (3)
    { skill_code: 'sales_cust_360', name: '客户 360 全景洞察', name_en: 'Customer 360 Overview', category: 'SALES', description: '查看客户余额、信用额度、历史订单与逾期风险。', prompt_hint: '查询客户 360 信息（订单、发票、信用额度和逾期情况），如果未指定客户请先列出前 10 位客户', instructions: 'Call get_customer_360 with the customer name/keyword (or empty keyword to list top customers if none given) to summarize credit limit, balance, overdue exposure, and recent orders/invoices.', output_mode: 'CANVAS', recommended_tools: ['get_customer_360', 'search_records', 'run_suiteql'] },
    { skill_code: 'sales_so_to_inv', name: '销售订单转开票草稿', name_en: 'SO to Invoice Draft', category: 'SALES', description: '从已审核销售订单快速发起转换 Invoice 的审批草稿。', prompt_hint: '把 SO-2026-1001（ID 1001）转换为发票草稿供我确认', instructions: 'Inspect the salesorder using get_record_detail and call propose_transform_record (salesorder->invoice). Never bypass user confirmation.', output_mode: 'CHAT', recommended_tools: ['get_record_detail', 'propose_transform_record'] },
    { skill_code: 'sales_create_so', name: '对话创建销售订单', name_en: 'Create Sales Order Draft', category: 'SALES', description: '根据自然语言需求生成 Sales Order 草稿预览卡。', prompt_hint: '帮我新建一张销售订单（请先核对客户与商品 ID）', instructions: 'Use propose_create_record with recordType=salesorder after verifying customer and item IDs via search_records or run_suiteql.', output_mode: 'CHAT', recommended_tools: ['search_records', 'run_suiteql', 'propose_create_record'] },
    // WAREHOUSE (3)
    { skill_code: 'wh_inv_exceptions', name: '库存预警与负库存排查', name_en: 'Inventory Exceptions Review', category: 'WAREHOUSE', description: '识别负库存与低于安全库存 SKU，并输出补货/调拨建议。', prompt_hint: '排查当前所有负库存和低库存预警商品并生成看板', instructions: 'Query inventorybalance for status IN (LOW, NEGATIVE) and retrieve warehouse SOP from KB.', output_mode: 'CANVAS', recommended_tools: ['run_suiteql', 'search_knowledge_base'] },
    { skill_code: 'wh_so_fulfill', name: '销售订单发货出库草稿', name_en: 'SO to Fulfillment Draft', category: 'WAREHOUSE', description: '通过 Transform 机制将 SO 转为 Item Fulfillment 审批卡。', prompt_hint: '为销售订单 SO-2026-1001（ID 1001）生成发货单 Item Fulfillment 草稿', instructions: 'Use propose_transform_record (salesorder->itemfulfillment). Never call record.create directly on itemfulfillment.', output_mode: 'CHAT', recommended_tools: ['get_record_detail', 'propose_transform_record'] },
    { skill_code: 'wh_pending_ship', name: '待发货订单追踪', name_en: 'Pending Fulfillment Tracker', category: 'WAREHOUSE', description: '汇总 Pending Fulfillment 状态销售订单与备货优先级。', prompt_hint: '列出所有待发货的销售订单及金额', instructions: 'Query transaction where type=SalesOrd and status=Pending Fulfillment.', output_mode: 'CANVAS', recommended_tools: ['run_suiteql'] },
    // ADMIN (3)
    { skill_code: 'adm_sdf_field', name: '生成自定义字段 SDF 包', name_en: 'Generate Custom Field SDF', category: 'ADMIN', description: '生成可直接部署的标准 SDF XML 自定义字段变更包（ZIP）。', prompt_hint: '帮我在销售订单上新增一个自定义字段：项目交付阶段（custbody_delivery_stage）', instructions: 'Call generate_sdf_change_pack with kind=CUSTOM_FIELD to build downloadable SDF XML bundle.', output_mode: 'CHAT', recommended_tools: ['generate_sdf_change_pack'] },
    { skill_code: 'adm_script_diag', name: '脚本错误日志诊断', name_en: 'Script Error Diagnostics', category: 'ADMIN', description: '查询脚本错误执行日志并给出 Governance 与并发修复脚本。', prompt_hint: '诊断最近的脚本 ERROR 日志并给出优化建议', instructions: 'Call diagnose_script_logs and propose SuiteScript 2.1 remediation via propose_suitescript if asked.', output_mode: 'CHAT', recommended_tools: ['diagnose_script_logs', 'propose_suitescript'] },
    { skill_code: 'adm_saved_search', name: '对话创建 Saved Search', name_en: 'Create Saved Search', category: 'ADMIN', description: '自动预演 5 条样本并生成 Saved Search 审批卡。', prompt_hint: '帮我新建一个未结应收逾期 Saved Search 并预演前 5 条结果', instructions: 'Call propose_create_saved_search to preview sample rows before asking approval.', output_mode: 'CHAT', recommended_tools: ['propose_create_saved_search'] }
  ];

  function safeJsonParse(s, fb) { try { return JSON.parse(s || ''); } catch (_) { return fb; } }

  function listAllRaw() {
    const cols = ['custrecord_askns_sk_code', 'custrecord_askns_sk_name', 'custrecord_askns_sk_cat', 'custrecord_askns_sk_desc', 'custrecord_askns_sk_inst', 'custrecord_askns_sk_tools', 'custrecord_askns_sk_out', 'custrecord_askns_sk_sys', 'custrecord_askns_sk_owner', 'custrecord_askns_sk_hint'];
    const rows = [];
    try {
      search.create({ type: SKILL_REC, filters: [], columns: cols }).run().each((r) => {
        rows.push({
          id: String(r.id),
          skill_code: r.getValue('custrecord_askns_sk_code') || '',
          name: r.getValue('custrecord_askns_sk_name') || '',
          category: r.getValue('custrecord_askns_sk_cat') || 'CUSTOM',
          description: r.getValue('custrecord_askns_sk_desc') || '',
          instructions: r.getValue('custrecord_askns_sk_inst') || '',
          recommended_tools: safeJsonParse(r.getValue('custrecord_askns_sk_tools'), []),
          output_mode: r.getValue('custrecord_askns_sk_out') || 'CHAT',
          is_system: r.getValue('custrecord_askns_sk_sys') === true || r.getValue('custrecord_askns_sk_sys') === 'T',
          owner_user: String(r.getValue('custrecord_askns_sk_owner') || ''),
          prompt_hint: r.getValue('custrecord_askns_sk_hint') || ''
        });
        return rows.length < 200;
      });
    } catch (e) {
      log.debug('skill_manager list skipped', e.message);
    }
    return rows;
  }

  function seedSystemSkills() {
    const existing = listAllRaw();
    let count = 0;
    for (const sk of SYSTEM_SKILLS) {
      const found = existing.find((e) => e.skill_code === sk.skill_code);
      const toolsJson = JSON.stringify(sk.recommended_tools || []);
      if (found) {
        if (found.is_system && (JSON.stringify(found.recommended_tools || []) !== toolsJson || found.instructions !== sk.instructions || found.prompt_hint !== (sk.prompt_hint || ''))) {
          const upd = record.load({ type: SKILL_REC, id: found.id });
          upd.setValue({ fieldId: 'custrecord_askns_sk_inst', value: sk.instructions });
          upd.setValue({ fieldId: 'custrecord_askns_sk_tools', value: toolsJson });
          upd.setValue({ fieldId: 'custrecord_askns_sk_hint', value: sk.prompt_hint || '' });
          upd.save();
          count++;
        }
        continue;
      }
      const rec = record.create({ type: SKILL_REC });
      rec.setValue({ fieldId: 'name', value: sk.name });
      rec.setValue({ fieldId: 'custrecord_askns_sk_code', value: sk.skill_code });
      rec.setValue({ fieldId: 'custrecord_askns_sk_name', value: sk.name });
      rec.setValue({ fieldId: 'custrecord_askns_sk_cat', value: sk.category });
      rec.setValue({ fieldId: 'custrecord_askns_sk_desc', value: sk.description });
      rec.setValue({ fieldId: 'custrecord_askns_sk_inst', value: sk.instructions });
      rec.setValue({ fieldId: 'custrecord_askns_sk_tools', value: toolsJson });
      rec.setValue({ fieldId: 'custrecord_askns_sk_out', value: sk.output_mode || 'CHAT' });
      rec.setValue({ fieldId: 'custrecord_askns_sk_sys', value: true });
      rec.setValue({ fieldId: 'custrecord_askns_sk_owner', value: 'SYSTEM' });
      rec.setValue({ fieldId: 'custrecord_askns_sk_hint', value: sk.prompt_hint || '' });
      rec.save();
      count++;
    }
    return count;
  }

  function listSkillsForUser(currentUser, rolePolicy) {
    const all = listAllRaw();
    if (configService.isAdminUser(currentUser)) return all;
    const allowedCats = new Set((rolePolicy && rolePolicy.skill_categories) || []);
    return all.filter((sk) => {
      if (!sk.is_system && String(sk.owner_user) === String(currentUser.id)) return true;
      if (sk.category === 'ADMIN' && !(rolePolicy && rolePolicy.can_admin_studio)) return false;
      if (allowedCats.size === 0) return sk.category !== 'ADMIN';
      return allowedCats.has(sk.category) || sk.category === 'CUSTOM';
    });
  }

  function getSkillByCode(code) {
    if (!code) return null;
    const found = listAllRaw().find((s) => s.skill_code === code || s.id === String(code)) || null;
    if (!found) return null;
    if (found.is_system) {
      const sys = SYSTEM_SKILLS.find((s) => s.skill_code === found.skill_code);
      if (sys) {
        return Object.assign({}, found, {
          recommended_tools: sys.recommended_tools || found.recommended_tools,
          instructions: sys.instructions || found.instructions
        });
      }
    }
    return found;
  }

  function saveSkill(payload, currentUser) {
    const isAdmin = configService.isAdminUser(currentUser);
    let rec;
    if (payload.id) {
      rec = record.load({ type: SKILL_REC, id: payload.id });
      const isSys = rec.getValue({ fieldId: 'custrecord_askns_sk_sys' }) === true || rec.getValue({ fieldId: 'custrecord_askns_sk_sys' }) === 'T';
      const owner = String(rec.getValue({ fieldId: 'custrecord_askns_sk_owner' }) || '');
      if (isSys && !isAdmin) throw Object.assign(new Error('System skills are read-only'), { code: 'FORBIDDEN' });
      if (!isSys && owner !== String(currentUser.id) && !isAdmin) throw Object.assign(new Error('Forbidden'), { code: 'FORBIDDEN' });
    } else {
      rec = record.create({ type: SKILL_REC });
      rec.setValue({ fieldId: 'custrecord_askns_sk_sys', value: false });
      rec.setValue({ fieldId: 'custrecord_askns_sk_owner', value: String(currentUser.id) });
    }
    const name = String(payload.name || 'Custom Skill');
    rec.setValue({ fieldId: 'name', value: name });
    rec.setValue({ fieldId: 'custrecord_askns_sk_code', value: String(payload.skill_code || `cust_${Date.now()}`) });
    rec.setValue({ fieldId: 'custrecord_askns_sk_name', value: name });
    rec.setValue({ fieldId: 'custrecord_askns_sk_cat', value: isAdmin ? String(payload.category || 'CUSTOM') : 'CUSTOM' });
    rec.setValue({ fieldId: 'custrecord_askns_sk_desc', value: String(payload.description || '') });
    rec.setValue({ fieldId: 'custrecord_askns_sk_inst', value: String(payload.instructions || '') });
    rec.setValue({ fieldId: 'custrecord_askns_sk_tools', value: JSON.stringify(Array.isArray(payload.recommended_tools) ? payload.recommended_tools : []) });
    rec.setValue({ fieldId: 'custrecord_askns_sk_out', value: payload.output_mode === 'CANVAS' ? 'CANVAS' : 'CHAT' });
    rec.setValue({ fieldId: 'custrecord_askns_sk_hint', value: String(payload.prompt_hint || '') });
    const id = rec.save();
    return listAllRaw().find((s) => s.id === String(id));
  }

  function deleteSkill(id, currentUser) {
    const isAdmin = configService.isAdminUser(currentUser);
    const rec = record.load({ type: SKILL_REC, id });
    const isSys = rec.getValue({ fieldId: 'custrecord_askns_sk_sys' }) === true || rec.getValue({ fieldId: 'custrecord_askns_sk_sys' }) === 'T';
    const owner = String(rec.getValue({ fieldId: 'custrecord_askns_sk_owner' }) || '');
    if (isSys) throw Object.assign(new Error('Cannot delete system skill'), { code: 'FORBIDDEN' });
    if (owner !== String(currentUser.id) && !isAdmin) throw Object.assign(new Error('Forbidden'), { code: 'FORBIDDEN' });
    record.delete({ type: SKILL_REC, id });
    return { deleted: true, id: String(id) };
  }

  return { SYSTEM_SKILLS, seedSystemSkills, listSkillsForUser, getSkillByCode, saveSkill, deleteSkill };
});
