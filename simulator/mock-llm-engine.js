'use strict';

/**
 * Deterministic bilingual (zh_CN / en_US) Mock LLM Engine driving real Ask NetSuite tools
 * inside the Local Sandbox Simulator without requiring external API keys.
 */
function createMockLlmHandler() {
  return function handleLlmCall(opts) {
    const prompt = String(opts.prompt || '');
    const pLower = prompt.toLowerCase();
    const isEn = /[a-z]{4,}/i.test(prompt) && !/[\u4e00-\u9fa5]/.test(prompt);
    const toolResults = Array.isArray(opts.toolResults) ? opts.toolResults : [];
    const docs = Array.isArray(opts.documents) ? opts.documents : [];
    const model = opts.modelFamily || 'cohere.command-a-03-2025';
    const hasImage = Boolean(opts.imageFile || opts.imageData);

    // 2-step Vision extraction pass (called by llm_gateway with COHERE_COMMAND_VISION)
    if (String(model).toUpperCase().includes('VISION') || (hasImage && !opts.tools)) {
      return {
        text: JSON.stringify({
          documentType: '增值税电子普通发票 / Vendor Bill',
          vendor: '精密电子供应链',
          invoiceNo: 'FP-2026-88910',
          date: '2026-12-20',
          amount: 12800,
          currency: 'CNY',
          memo: '传感器校准与配件费'
        }, null, 2),
        model,
        toolCalls: [],
        citations: [],
        usage: { promptTokens: 280, completionTokens: 90, totalTokens: 370 }
      };
    }

    // Round 2: synthesize response after real ERP tool execution
    if (toolResults.length > 0) {
      const tr = toolResults[0];
      const toolName = tr.name || (tr.call && tr.call.name) || '';
      const rawOut = (tr.outputs && tr.outputs[0]) || {};
      let out = rawOut;
      if (typeof rawOut.result === 'string') {
        try { out = JSON.parse(rawOut.result); } catch (_) { out = { text: rawOut.result }; }
      } else if (rawOut.result && typeof rawOut.result === 'object') {
        out = rawOut.result;
      }
      const cite = docs.length ? [{ documentIds: [String(docs[0].id)], text: isEn ? 'Referenced internal SOP from Knowledge Base' : '已引用企业知识库相关 SOP 规范' }] : [];

      if (toolName === 'get_customer_360') {
        if (!out.ok) {
          return {
            text: isEn ? `Customer 360 query failed: ${out.error}` : `客户 360 查询失败：${out.error}`,
            model, toolCalls: [], citations: [],
            usage: { promptTokens: 260, completionTokens: 45, totalTokens: 305 }
          };
        }
        if (out.matched === false) {
          const list = (out.rows || []).slice(0, 8).map((r) => `- **${r.companyname || r.entityid}**（ID: \`${r.id}\`，余额: ${Number(r.balance || 0).toLocaleString('en-US')}）`).join('\n');
          return {
            text: isEn
              ? `No exact customer match for **${out.keyword}**. Here are sample customers in the account:\n\n${list}`
              : `未精确匹配到客户「**${out.keyword}**」，以下为系统中部分客户供您核对（点击可继续查询）：\n\n${list || '- 暂无客户记录'}`,
            model, toolCalls: [], citations: cite,
            usage: { promptTokens: 340, completionTokens: 90, totalTokens: 430 }
          };
        }
        const s = out.summary || {};
        const util = s.creditUtilizationPct != null ? `${s.creditUtilizationPct}%` : '—';
        return {
          text: isEn
            ? `**Customer 360: ${s.displayName}**\n\n- Credit Limit: **${Number(s.creditLimit || 0).toLocaleString('en-US')}** (Utilization: **${util}**)\n- Balance: **${Number(s.balance || 0).toLocaleString('en-US')}** | Overdue: **${Number(s.overdueBalance || 0).toLocaleString('en-US')}**\n- Recent Transactions: **${s.transactionCount || 0}** (${s.salesOrderCount || 0} SOs, ${s.invoiceCount || 0} Invoices, ${s.overdueInvoiceCount || 0} Overdue)\n\nSee full breakdown and chart in **AI Canvas**.`
            : `已为您调取 **${s.displayName}** 的客户 360 全景信息：\n\n- 信用额度：**${Number(s.creditLimit || 0).toLocaleString('en-US')}**（额度使用率：**${util}**）\n- 当前应收余额：**${Number(s.balance || 0).toLocaleString('en-US')}** | 逾期余额：**${Number(s.overdueBalance || 0).toLocaleString('en-US')}**\n- 未开票订单：**${Number(s.unbilledOrders || 0).toLocaleString('en-US')}**\n- 近期关联单据：**${s.transactionCount || 0} 笔**（销售订单 **${s.salesOrderCount || 0}**、发票 **${s.invoiceCount || 0}**、未结发票 **${s.openInvoiceCount || 0}**、逾期发票 **${s.overdueInvoiceCount || 0}**）\n\n完整单据明细与可视化看板已在 **AI Canvas** 中打开。`,
          model, toolCalls: [], citations: cite,
          usage: { promptTokens: 430, completionTokens: 140, totalTokens: 570 }
        };
      }

      if (toolName === 'get_order_fulfillment_status') {
        if (!out.ok) {
          return {
            text: isEn ? `Order fulfillment lookup failed: ${out.error}` : `订单发货状态查询失败：${out.error}`,
            model, toolCalls: [], citations: [],
            usage: { promptTokens: 260, completionTokens: 45, totalTokens: 305 }
          };
        }
        if (out.matched === false) {
          return {
            text: isEn
              ? `No matching sales order found for the given criteria.`
              : `未找到匹配的销售订单，请核对订单号（如 \`SO-2026-1001\` / \`SO1168\`）或客户名称。`,
            model, toolCalls: [], citations: cite,
            usage: { promptTokens: 280, completionTokens: 55, totalTokens: 335 }
          };
        }
        const s = out.summary || {};
        return {
          text: isEn
            ? `**Fulfillment Status: ${s.matchedOrder}**\n\n- Customer: **${s.customer || '—'}**\n- Status: **${s.status || '—'}**\n- Ordered Qty: **${s.totalOrderedQty || 0}** | Fulfilled: **${s.totalFulfilledQty || 0}** | Remaining: **${s.remainingToFulfillQty || 0}**\n- Linked Item Fulfillments: **${s.fulfillmentCount || 0}**`
            : `已为您查询销售订单 **${s.matchedOrder}** 的发货与履行进度：\n\n- 客户：**${s.customer || '—'}**\n- 订单状态：**${s.status || '—'}**\n- 数量汇总：订购 **${s.totalOrderedQty || 0}** | 已发货 **${s.totalFulfilledQty || 0}** | 待发货 **${s.remainingToFulfillQty || 0}**\n- 关联发货单：**${s.fulfillmentCount || 0} 张**\n\n明细已在 **AI Canvas** 中就绪。`,
          model, toolCalls: [], citations: cite,
          usage: { promptTokens: 390, completionTokens: 120, totalTokens: 510 }
        };
      }

      if (toolName === 'search_records') {
        const rows = Array.isArray(out.rows) ? out.rows : [];
        if (out.ok === false) {
          return {
            text: isEn ? `Search failed: ${out.error}` : `记录搜索失败：${out.error}`,
            model, toolCalls: [], citations: [],
            usage: { promptTokens: 240, completionTokens: 40, totalTokens: 280 }
          };
        }
        const preview = rows.slice(0, 6).map((r) => `- \`${r.tranid || r.entityid || r.itemid || r.id}\` · **${r.companyname || r.entityname || r.displayname || r.memo || ''}**`).join('\n');
        return {
          text: isEn
            ? `Found **${rows.length}** matching \`${out.recordType}\` record(s):\n\n${preview || '- None'}`
            : `共搜索到 **${rows.length} 条** \`${out.recordType}\` 记录：\n\n${preview || '- 暂无匹配记录'}\n\n如需查看某条记录详情或客户 360，请直接告诉我名称或单号。`,
          model, toolCalls: [], citations: cite,
          usage: { promptTokens: 320, completionTokens: 85, totalTokens: 405 }
        };
      }

      if (toolName === 'run_suiteql') {
        const rows = Array.isArray(out.rows) ? out.rows : [];
        if (out.ok === false) {
          return {
            text: isEn ? `Query failed: ${out.error}` : `查询执行失败：${out.error}`,
            model, toolCalls: [], citations: [],
            usage: { promptTokens: 240, completionTokens: 40, totalTokens: 280 }
          };
        }
        const totalAmt = rows.reduce((s, r) => s + (Number(r.amountremaining ?? r.total ?? 0) || 0), 0);
        const topRow = rows[0] || {};
        if (/CustInvc/i.test(out.sql || '')) {
          const maxDays = Math.max(0, ...rows.map((r) => Number(r.days_overdue || 0)));
          return {
            text: isEn
              ? `Found **${rows.length} overdue invoices** totaling **${totalAmt.toLocaleString('en-US')}** (max overdue: **${maxDays} days**).\n\n- Highest risk: **${topRow.tranid || ''}** (${topRow.entityname || ''})\n- Per AR Collection SOP, accounts overdue > 60 days should trigger **Credit Hold** review.\n\nSee KPI cards, chart, and sortable table in **AI Canvas** →.`
              : `已为您实时查询到 **${rows.length} 笔未结逾期应收发票**，合计应收余额 **${totalAmt.toLocaleString('en-US')}**，最长逾期 **${maxDays} 天**。\n\n- 最高风险单据：**${topRow.tranid || ''}**（${topRow.entityname || ''}，逾期 ${topRow.days_overdue || 0} 天）\n- 根据企业《应收账款催收 SOP》：逾期 **31–60 天**需发送正式催款函；逾期 **>60 天**建议暂停新销售订单发货（Credit Hold）并升级审批。\n\n已在右侧 **AI Canvas** 自动生成 KPI 指标、可视化图表与可排序明细表（支持导出 CSV 与打印 PDF）。`,
            model, toolCalls: [], citations: cite,
            usage: { promptTokens: 420, completionTokens: 135, totalTokens: 555 }
          };
        }
        if (/inventorybalance/i.test(out.sql || '')) {
          const neg = rows.filter((r) => Number(r.quantityonhand) < 0 || r.status === 'NEGATIVE');
          return {
            text: isEn
              ? `Detected **${rows.length} inventory exception(s)** (${neg.length} negative stock). Per Warehouse SOP, negative stock must be adjusted before daily close.`
              : `共排查出 **${rows.length} 条库存异常记录**（含 **${neg.length} 条负库存**）。\n\n- 重点异常：**${topRow.itemname || topRow.itemid || ''}**（${topRow.locationname || ''}，在手数量 ${topRow.quantityonhand}）\n- 依据《仓库发货与负库存排查 SOP》：负库存必须在当日关账前完成入库补录或 Inventory Adjustment；低库存 SKU 建议次日 10:00 前提报采购或跨仓调拨。\n\n详细看板与图表已同步至右侧 **AI Canvas**。`,
            model, toolCalls: [], citations: cite,
            usage: { promptTokens: 380, completionTokens: 120, totalTokens: 500 }
          };
        }
        if (/accountingperiod/i.test(out.sql || '')) {
          return {
            text: isEn
              ? `Period close check returned **${rows.length} open accounting period(s)**. Review unapproved Journal Entries and pending orders before closing AR → AP → All.`
              : `月结关账核查完成，当前共有 **${rows.length} 个未关闭会计期间**（详见右侧 **AI Canvas**）。\n\n建议按《月结关账检查清单》依次确认：\n1. 审批并过账待审批 Journal Entry（如 **JE-2026-601**）；\n2. 清理 Pending Fulfillment / Pending Billing 销售订单；\n3. 按 **AR → AP → All** 顺序关账。`,
            model, toolCalls: [], citations: cite,
            usage: { promptTokens: 360, completionTokens: 110, totalTokens: 470 }
          };
        }
        return {
          text: isEn
            ? `Query completed with **${rows.length} row(s)**. Inspect full data and chart in **AI Canvas**.`
            : `实时查询完成，共返回 **${rows.length} 条 ERP 记录**（合计金额参考：${totalAmt.toLocaleString('en-US')}）。\n\n完整明细、图表与 SuiteQL 来源已在右侧 **AI Canvas** 展示。`,
          model, toolCalls: [], citations: cite,
          usage: { promptTokens: 320, completionTokens: 90, totalTokens: 410 }
        };
      }

      if (toolName === 'propose_create_record' || toolName === 'propose_transform_record' || toolName === 'propose_update_record' || toolName === 'propose_create_saved_search') {
        if (!out.ok) {
          return {
            text: isEn ? `Cannot prepare approval card: ${out.error}` : `无法生成审批卡：${out.error}`,
            model, toolCalls: [], citations: [],
            usage: { promptTokens: 260, completionTokens: 50, totalTokens: 310 }
          };
        }
        const pa = out.pendingAction || {};
        return {
          text: isEn
            ? `Prepared protected approval card **${(pa.preview && pa.preview.title) || pa.action_type}**. Please review the fields and click **Approve & Execute** to run under your NetSuite role permissions.`
            : `已为您生成两阶段安全审批卡：**${(pa.preview && pa.preview.title) || pa.action_type}**。\n\n请核对下方字段差异${toolName === 'propose_create_saved_search' ? '及预演样本结果' : ''}，确认无误后点击 **「确认执行」**，系统将以您当前 NetSuite 角色权限执行并写入审计日志。`,
          model, toolCalls: [], citations: cite,
          usage: { promptTokens: 340, completionTokens: 95, totalTokens: 435 }
        };
      }

      if (toolName === 'generate_sdf_change_pack') {
        if (!out.ok) {
          return {
            text: isEn ? `SDF generation blocked: ${out.error}` : `无法生成 SDF 变更包：${out.error}`,
            model, toolCalls: [], citations: [],
            usage: { promptTokens: 260, completionTokens: 45, totalTokens: 305 }
          };
        }
        const pack = out.sdfPack || {};
        const auto = pack.isAutoDeployable !== false;
        return {
          text: auto
            ? (isEn ? `Generated SDF Change-Pack **${pack.title}** (${(pack.files || []).length} files). Download the ZIP below or push to your Sandbox Sidecar.` : `已生成标准 SDF 变更包 **${pack.title}**（共 ${(pack.files || []).length} 个文件，含 \`manifest.xml\` 与 \`deploy.xml\`）。\n\n您可以直接点击下方标签预览 XML，或点击 **「下载 SDF ZIP」** 导入 SuiteCloud 项目部署。`)
            : (isEn ? `Generated safe **Custom Form merge guide** for **${pack.title}** (partial XML overwrite is blocked for safety).` : `已生成 **${pack.title}** 安全变更指引。\n\n由于 NetSuite 不支持用残缺 \`<entryForm>\` / \`<transactionForm>\` 覆盖已有表单，请在下方粘贴导出的完整表单 XML 使用安全补丁器，或按指引逐项调整。`),
          model, toolCalls: [], citations: [],
          usage: { promptTokens: 340, completionTokens: 100, totalTokens: 440 }
        };
      }

      if (toolName === 'propose_suitescript') {
        return {
          text: out.ok
            ? (isEn ? `Generated SuiteScript 2.1 draft and approval card. Review the code and approve to save it into File Cabinet.` : `已生成 **SuiteScript 2.1** 脚本并创建保存审批卡，核对无误后点击 **「确认执行」** 即可写入 File Cabinet \`/SuiteScripts/\`。`)
            : (isEn ? `Script proposal rejected: ${out.error}` : `脚本生成受限：${out.error}`),
          model, toolCalls: [], citations: [],
          usage: { promptTokens: 310, completionTokens: 85, totalTokens: 395 }
        };
      }

      if (toolName === 'diagnose_script_logs') {
        const logs = Array.isArray(out.logs) ? out.logs : [];
        const errList = logs.map((l) => `- \`${l.scriptid}\` (${l.type}): **${l.title}** — ${l.detail}`).join('\n');
        return {
          text: out.ok === false
            ? (isEn ? `Cannot read script logs: ${out.error}` : `无权读取脚本日志：${out.error}`)
            : (isEn
              ? `Analyzed **${logs.length} script log(s)**:\n\n${errList}\n\n**Recommendations:**\n1. Move loop \`record.load\` into SuiteQL / Map/Reduce to prevent \`SSS_USAGE_LIMIT_EXCEEDED\`.\n2. Use retry/backoff or queue serialization for \`RCRD_HAS_BEEN_CHANGED\`.`
              : `已诊断最近 **${logs.length} 条脚本执行日志**：\n\n${errList || '- 暂无异常日志'}\n\n**优化建议：**\n1. \`SSS_USAGE_LIMIT_EXCEEDED\`：避免在 ` + '`afterSubmit`' + ` 循环中调用 ` + '`record.load`' + `，建议改用 SuiteQL 批量查询或迁移至 Map/Reduce 脚本。\n2. \`RCRD_HAS_BEEN_CHANGED\`：库存并发更新冲突，建议加入指数退避重试或改为队列化单据提交。`),
          model, toolCalls: [], citations: [],
          usage: { promptTokens: 360, completionTokens: 130, totalTokens: 490 }
        };
      }

      if (toolName === 'search_knowledge_base') {
        const matched = Array.isArray(out.docs) ? out.docs : [];
        return {
          text: matched.length
            ? (isEn ? `Found **${matched.length} SOP document(s)**:\n\n${matched.map((d) => `- **${d.title}**: ${d.summary}`).join('\n')}` : `已在企业知识库检索到 **${matched.length} 份相关 SOP**：\n\n${matched.map((d) => `- **${d.title}**（${d.category}）：${d.summary || ''}`).join('\n')}`)
            : (isEn ? 'No matching SOP documents found for your role.' : '当前角色可见知识库中暂未匹配到相关文档。'),
          model, toolCalls: [], citations: matched.map((d) => ({ documentIds: [String(d.id)], text: d.title })),
          usage: { promptTokens: 280, completionTokens: 80, totalTokens: 360 }
        };
      }

      return {
        text: isEn ? 'Tool completed successfully.' : '工具已执行完成。',
        model, toolCalls: [], citations: cite,
        usage: { promptTokens: 220, completionTokens: 50, totalTokens: 270 }
      };
    }

    // --- Round 1: Intent routing -> real tool calls ---
    const allowedTools = new Set((opts.tools || []).map((t) => t.name));

    // If Vision step already injected extracted receipt info into prompt
    if (prompt.includes('发票') && prompt.includes('FP-2026-88910')) {
      return {
        text: '已通过 **2-Step Vision** 识别单据内容：\n- 供应商：**精密电子供应链**\n- 发票号：`FP-2026-88910`\n- 金额：**CNY 12,800.00**\n- 日期：`2026-12-20`\n\n如需生成 Vendor Bill 草稿，请回复「帮我创建供应商账单」。',
        model, toolCalls: [], citations: [],
        usage: { promptTokens: 320, completionTokens: 90, totalTokens: 410 }
      };
    }

    // 1. Overdue AR Aging
    if (/逾期|应收|账龄|overdue|aging|custinvc|催收/i.test(pLower) && !/saved\s*search|保存搜索|客户\s*360|customer\s*360|星辰科技|abc英语/i.test(pLower)) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'run_suiteql', parameters: { sql: "SELECT tranid, entityname, trandate, duedate, currency, amountremaining, days_overdue, status FROM transaction WHERE type = 'CustInvc' AND status = 'Open' ORDER BY days_overdue DESC", purpose: isEn ? 'Overdue AR Aging Analysis' : '未结逾期应收账款分析' } }],
        citations: [],
        usage: { promptTokens: 260, completionTokens: 45, totalTokens: 305 }
      };
    }

    // 2. Period Close
    if (/月结|关账|会计期间|period\s*close|accountingperiod/i.test(pLower)) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'run_suiteql', parameters: { sql: 'SELECT id, periodname, startdate, enddate, closed FROM accountingperiod ORDER BY id DESC', purpose: isEn ? 'Period Close Readiness' : '月结会计期间核查' } }],
        citations: [],
        usage: { promptTokens: 250, completionTokens: 40, totalTokens: 290 }
      };
    }

    // 3. AP / Vendor Bills
    if (/应付|供应商账单|付款优先|vendbill|accounts?\s*payable/i.test(pLower)) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'run_suiteql', parameters: { sql: "SELECT tranid, entityname, duedate, currency, amountremaining, days_overdue, status FROM transaction WHERE type = 'VendBill' AND status = 'Open' ORDER BY days_overdue DESC", purpose: isEn ? 'AP Payment Priority' : '应付供应商账单优先级' } }],
        citations: [],
        usage: { promptTokens: 250, completionTokens: 40, totalTokens: 290 }
      };
    }

    // 4. SO -> Invoice Transform
    if (/(转开票|转发票|转换为?发票|转换.*发票|so.{0,16}(?:invoice|发票)|salesorder.{0,16}invoice)/i.test(pLower) && allowedTools.has('propose_transform_record')) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'propose_transform_record', parameters: { fromType: 'salesorder', fromId: '1001', toType: 'invoice', summary: '将 SO-2026-1001（星辰科技有限公司）转换为 Invoice 草稿' } }],
        citations: [],
        usage: { promptTokens: 270, completionTokens: 50, totalTokens: 320 }
      };
    }

    // 4b. Order Fulfillment Status lookup (read-only)
    if (/(发货情况|发货状态|履行情况|履行状态|是否发货|发没发|物流|fulfillment\s*status|shipping\s*status)/i.test(pLower) && allowedTools.has('get_order_fulfillment_status')) {
      const tranMatch = prompt.match(/\b(SO[-A-Z0-9]*\d+)\b/i);
      const params = {};
      if (tranMatch) {
        params.tranId = tranMatch[1];
      } else if (/星辰科技/.test(prompt)) {
        params.customerKeyword = '星辰科技';
      } else if (/晶能源/.test(prompt)) {
        params.customerKeyword = '晶能源科技';
      } else {
        const custMatch = prompt.match(/查询\s*(.+?)\s*的?\s*(?:发货|履行|出库|物流)/i);
        if (custMatch && custMatch[1]) params.customerKeyword = custMatch[1].trim();
      }
      return {
        text: '',
        model,
        toolCalls: [{ name: 'get_order_fulfillment_status', parameters: params }],
        citations: [],
        usage: { promptTokens: 255, completionTokens: 45, totalTokens: 300 }
      };
    }

    // 5. SO -> Item Fulfillment Transform
    if (/(发货|出库|itemfulfillment|fulfill)/i.test(pLower) && !/待发货|pending\s*fulfill/i.test(pLower) && allowedTools.has('propose_transform_record')) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'propose_transform_record', parameters: { fromType: 'salesorder', fromId: '1001', toType: 'itemfulfillment', summary: '将 SO-2026-1001 通过 record.transform 转换为发货单 Item Fulfillment 草稿' } }],
        citations: [],
        usage: { promptTokens: 270, completionTokens: 50, totalTokens: 320 }
      };
    }

    // 6. Create Sales Order
    if (/(新建|创建).{0,8}(销售订单|so|sales\s*order)|create\s+sales\s*order/i.test(pLower) && allowedTools.has('propose_create_record')) {
      return {
        text: '',
        model,
        toolCalls: [{
          name: 'propose_create_record',
          parameters: {
            recordType: 'salesorder',
            fields: JSON.stringify({ entity: 501, memo: 'Ask NetSuite 对话创建：工业物联网网关 Pro × 10', subsidiary: 1 }),
            sublists: JSON.stringify({ item: [{ item: 701, quantity: 10, rate: 2800 }] }),
            summary: '为星辰科技有限公司创建销售订单草稿（10 台工业物联网网关 Pro）'
          }
        }],
        citations: [],
        usage: { promptTokens: 280, completionTokens: 55, totalTokens: 335 }
      };
    }

    // 7. Inventory Exceptions (LOW / NEGATIVE)
    if (/(负库存|低库存|库存预警|inventory\s*exception|库存异常|排查.*库存)/i.test(pLower)) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'run_suiteql', parameters: { sql: "SELECT itemid, itemname, locationname, quantityonhand, quantityavailable, quantitycommitted, status FROM inventorybalance WHERE status = 'NEGATIVE' OR status = 'LOW'", purpose: isEn ? 'Inventory Exceptions Review' : '库存预警与负库存排查' } }],
        citations: [],
        usage: { promptTokens: 250, completionTokens: 45, totalTokens: 295 }
      };
    }

    // 8. Pending Fulfillment Orders
    if (/(待发货|pending\s*fulfill)/i.test(pLower)) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'run_suiteql', parameters: { sql: "SELECT tranid, entityname, trandate, total, status, memo FROM transaction WHERE type = 'SalesOrd' AND status = 'Pending Fulfillment' ORDER BY total DESC", purpose: isEn ? 'Pending Fulfillment Orders' : '待发货销售订单汇总' } }],
        citations: [],
        usage: { promptTokens: 250, completionTokens: 40, totalTokens: 290 }
      };
    }

    // 9. Customer 360
    if (/(客户\s*360|星辰科技|abc英语|customer\s*360|信用额度)/i.test(pLower) && allowedTools.has('get_customer_360')) {
      let kw = '';
      if (/星辰科技/.test(prompt)) kw = '星辰科技';
      else if (/abc英语教学中心\s*\([^)]+\)/i.test(prompt)) kw = prompt.match(/abc英语教学中心\s*\([^)]+\)/i)[0];
      else if (/abc英语/i.test(prompt)) kw = 'ABC英语教学中心';
      else {
        const m = prompt.match(/查询\s*(.+?)\s*的?\s*客户\s*360/i);
        if (m && m[1]) kw = m[1].trim();
      }
      return {
        text: '',
        model,
        toolCalls: [{ name: 'get_customer_360', parameters: { keyword: kw } }],
        citations: [],
        usage: { promptTokens: 250, completionTokens: 40, totalTokens: 290 }
      };
    }

    // 9b. Search records (recent customers / orders / vendors / items)
    if (/(查找记录|搜索客户|最近.*客户|客户列表|搜索订单|search\s+record|find\s+customer)/i.test(pLower) && allowedTools.has('search_records')) {
      let recordType = 'customer';
      if (/订单|sales\s*order|so/i.test(pLower)) recordType = 'salesorder';
      else if (/发票|invoice/i.test(pLower)) recordType = 'invoice';
      else if (/供应商|vendor/i.test(pLower)) recordType = 'vendor';
      else if (/商品|物料|item/i.test(pLower)) recordType = 'item';
      return {
        text: '',
        model,
        toolCalls: [{ name: 'search_records', parameters: { recordType, keyword: '', limit: 10 } }],
        citations: [],
        usage: { promptTokens: 245, completionTokens: 40, totalTokens: 285 }
      };
    }

    // 10. Saved Search dry-run + save
    if (/(saved\s*search|保存搜索)/i.test(pLower) && allowedTools.has('propose_create_saved_search')) {
      return {
        text: '',
        model,
        toolCalls: [{
          name: 'propose_create_saved_search',
          parameters: {
            title: 'AskNetSuite - 未结应收逾期监控',
            type: 'transaction',
            columns: JSON.stringify(['tranid', 'entityname', 'amountremaining', 'days_overdue', 'status']),
            filters: JSON.stringify([['type', 'anyof', 'CustInvc'], ['status', 'is', 'Open']])
          }
        }],
        citations: [],
        usage: { promptTokens: 260, completionTokens: 50, totalTokens: 310 }
      };
    }

    // 11. Admin Studio: Custom Field SDF
    if (/(自定义字段|新增.*字段|custom\s*field|custbody_)/i.test(pLower) && allowedTools.has('generate_sdf_change_pack')) {
      return {
        text: '',
        model,
        toolCalls: [{
          name: 'generate_sdf_change_pack',
          parameters: {
            kind: 'CUSTOM_FIELD',
            spec: JSON.stringify({
              scope: 'transactionbody',
              scriptid: 'custbody_delivery_stage',
              label: '项目交付阶段',
              fieldtype: 'TEXT',
              bodysale: true,
              description: 'Created by Ask NetSuite Admin Studio'
            })
          }
        }],
        citations: [],
        usage: { promptTokens: 260, completionTokens: 50, totalTokens: 310 }
      };
    }

    // 12. Admin Studio: Workflow SDF
    if (/(工作流|workflow|suiteflow)/i.test(pLower) && allowedTools.has('generate_sdf_change_pack')) {
      return {
        text: '',
        model,
        toolCalls: [{
          name: 'generate_sdf_change_pack',
          parameters: {
            kind: 'WORKFLOW',
            spec: JSON.stringify({ scriptid: 'customworkflow_so_credit_check', name: '销售订单信用额度审批流', recordtypes: 'SALESORDER', stateName: '待财务审批' })
          }
        }],
        citations: [],
        usage: { promptTokens: 260, completionTokens: 50, totalTokens: 310 }
      };
    }

    // 13. Admin Studio: Custom Form safe guide
    if (/(更改表单|修改表单|自定义表单|custom\s*form|entryform|transactionform)/i.test(pLower) && allowedTools.has('generate_sdf_change_pack')) {
      return {
        text: '',
        model,
        toolCalls: [{
          name: 'generate_sdf_change_pack',
          parameters: {
            kind: 'CUSTOM_FORM',
            spec: JSON.stringify({ formid: 'custform_so_cn_std', recordtype: 'transaction', changes: [{ fieldId: 'custbody_delivery_stage', action: 'show', label: '项目交付阶段', mandatory: true }] })
          }
        }],
        citations: [],
        usage: { promptTokens: 260, completionTokens: 50, totalTokens: 310 }
      };
    }

    // 14. Admin Studio: SuiteScript 2.1 generation
    if (/(写脚本|suitescript|脚本生成|user\s*event)/i.test(pLower) && allowedTools.has('propose_suitescript')) {
      const code = [
        '/**',
        ' * @NApiVersion 2.1',
        ' * @NScriptType UserEventScript',
        ' */',
        "define(['N/log'], (log) => {",
        '  const beforeSubmit = (ctx) => {',
        '    const rec = ctx.newRecord;',
        "    const memo = String(rec.getValue({ fieldId: 'memo' }) || '');",
        "    log.audit('askns_so_check', { id: rec.id, type: ctx.type, memoLen: memo.length });",
        '  };',
        '  return { beforeSubmit };',
        '});'
      ].join('\n');
      return {
        text: '',
        model,
        toolCalls: [{ name: 'propose_suitescript', parameters: { fileName: 'ue_askns_so_validator.js', code, summary: 'Sales Order beforeSubmit 校验脚本草稿' } }],
        citations: [],
        usage: { promptTokens: 260, completionTokens: 60, totalTokens: 320 }
      };
    }

    // 15. Admin Studio: Script log diagnostics
    if (/(脚本.*日志|错误日志|诊断|error\s*log|diagnos)/i.test(pLower) && allowedTools.has('diagnose_script_logs')) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'diagnose_script_logs', parameters: { limit: 10 } }],
        citations: [],
        usage: { promptTokens: 250, completionTokens: 35, totalTokens: 285 }
      };
    }

    // 16. KB search fallback
    if (/(sop|制度|流程|手册|规定|checklist|知识库)/i.test(pLower)) {
      return {
        text: '',
        model,
        toolCalls: [{ name: 'search_knowledge_base', parameters: { query: prompt } }],
        citations: [],
        usage: { promptTokens: 240, completionTokens: 35, totalTokens: 275 }
      };
    }

    // General helpful answer
    return {
      text: isEn
        ? 'I am **Ask NetSuite** running on local sandbox simulation (`N/llm` Cohere Command A mock). Try asking:\n- **Overdue AR aging analysis**\n- **Inventory exceptions review**\n- **Transform SO-2026-1001 to Invoice**\n- **Create a Saved Search for overdue AR**\n- **Generate custom field SDF change pack**'
        : '您好！我是 **Ask NetSuite**（当前运行在本地仿真沙箱，模拟 `N/llm` Cohere Command A 与真实 SuiteScript 2.1 后端）。您可以直接尝试：\n- 「查询所有逾期超过 30 天的未结应收发票并画图分析」\n- 「排查当前所有负库存和低库存预警商品」\n- 「把 SO-2026-1001 转换为发票草稿」\n- 「帮我新建一个未结应收逾期 Saved Search 并预演前 5 条结果」\n- 「帮我在销售订单上新增自定义字段 `custbody_delivery_stage`」',
      model,
      toolCalls: [],
      citations: [],
      usage: { promptTokens: 220, completionTokens: 90, totalTokens: 310 }
    };
  };
}

module.exports = { createMockLlmHandler };
