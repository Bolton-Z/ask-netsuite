/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define([], () => {
  function csvCell(val) {
    if (val === null || val === undefined) return '';
    const s = String(val);
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function rowsToCsv(columns, rows) {
    const cols = Array.isArray(columns) ? columns : [];
    const header = cols.map((c) => csvCell(typeof c === 'object' ? (c.label || c.key) : c)).join(',');
    const keys = cols.map((c) => (typeof c === 'object' ? c.key : c));
    const lines = [header];
    for (const row of rows || []) {
      lines.push(keys.map((k) => csvCell(row[k])).join(','));
    }
    // Include UTF-8 BOM so Microsoft Excel on Windows opens Chinese text cleanly
    return `\uFEFF${lines.join('\r\n')}`;
  }

  function normalizeCanvas(raw, meta = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const version = Number(meta.version || raw.version || 1);
    const kpis = Array.isArray(raw.kpis) ? raw.kpis.slice(0, 6).map((k) => ({
      label: String(k.label || ''),
      value: String(k.value ?? ''),
      sub: String(k.sub || ''),
      tone: ['neutral', 'positive', 'warning', 'danger'].includes(k.tone) ? k.tone : 'neutral'
    })) : [];
    const charts = Array.isArray(raw.charts) ? raw.charts.slice(0, 4).map((ch) => ({
      type: ['bar', 'line', 'pie'].includes(String(ch.type || '').toLowerCase()) ? String(ch.type).toLowerCase() : 'bar',
      title: String(ch.title || ''),
      labels: Array.isArray(ch.labels) ? ch.labels.map(String) : [],
      values: Array.isArray(ch.values) ? ch.values.map((v) => Number(v) || 0) : [],
      unit: String(ch.unit || '')
    })) : [];
    const table = raw.table && Array.isArray(raw.table.columns) && Array.isArray(raw.table.rows) ? {
      columns: raw.table.columns.map((c) => typeof c === 'string' ? { key: c, label: c } : { key: String(c.key), label: String(c.label || c.key) }),
      rows: raw.table.rows.slice(0, 200)
    } : null;

    return {
      title: String(raw.title || meta.title || 'AI Canvas 分析视图'),
      summary: String(raw.summary || ''),
      version,
      timestamp: meta.timestamp || new Date().toISOString(),
      sourceSql: String(raw.sourceSql || meta.sourceSql || ''),
      kpis,
      charts,
      table
    };
  }

  function formatCompactNumber(num) {
    const n = Number(num || 0);
    if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(2)}万`;
    return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  const FIELD_LABELS = {
    total: '金额',
    foreigntotal: '金额',
    amountremaining: '未结金额',
    foreignamountunpaid: '未结金额',
    amount_unpaid: '未结金额',
    balance: '余额',
    overduebalance: '逾期余额',
    qty_ordered: '数量',
    quantity: '数量',
    quantityonhand: '在手库存',
    quantityavailable: '可用库存',
    quantitycommitted: '已占用',
    reorderpoint: '安全库存',
    days_overdue: '逾期天数',
    tranid: '单号',
    companyname: '名称',
    entityname: '名称',
    displayname: '名称',
    customer: '客户',
    vendor: '供应商',
    locationname: '仓库',
    periodname: '会计期间',
    aging_bucket: '账龄区间',
    itemname: '商品',
    itemid: '商品',
    acctnumber: '科目代码',
    acctname: '科目名称',
    actual_amount: '本期实际',
    compare_amount: '对比基数',
    budget_amount: '预算金额',
    prior_amount: '上期金额',
    variance_amount: '差异金额',
    variance_pct: '差异%',
    direction: '差异方向',
    creditlimit: '信用额度',
    total_exposure: '信用总敞口',
    credit_utilization_pct: '额度使用率%',
    over_limit_amount: '超额金额',
    risk_level: '风险等级',
    quantityonorder: '在途采购',
    quantitybackordered: '缺货待交',
    rate: '单价',
    amount: '金额',
    apiversion: 'API 版本',
    upgrade_priority: '升级优先级',
    scriptid: '脚本 ID',
    scripttype: '脚本类型',
    section: '财务分类',
    accttype: '科目类型',
    current_amount: '本期金额',
    debit_amount: '借方合计',
    credit_amount: '贷方合计',
    net_balance: '净余额'
  };

  function readableLabel(key) {
    const k = String(key || '');
    return FIELD_LABELS[k.toLowerCase()] || k;
  }

  function buildFinancialStatementCanvas(reportResult, previousVersion = 0) {
    if (!reportResult || !reportResult.summary || !Array.isArray(reportResult.rows) || reportResult.rows.length === 0) {
      return null;
    }
    const s = reportResult.summary;
    const rows = reportResult.rows;
    const kpis = [];
    const charts = [];
    let columns = [];

    if (s.revenue !== undefined) {
      const isCmp = s.compareRevenue !== undefined;
      kpis.push({
        label: '营业收入',
        value: formatCompactNumber(s.revenue),
        sub: isCmp
          ? `对比 ${formatCompactNumber(s.compareRevenue)}${s.revenueVariancePct !== null && s.revenueVariancePct !== undefined ? ` (${s.revenueVariancePct >= 0 ? '+' : ''}${s.revenueVariancePct}%)` : ''}`
          : 'Total Revenue',
        tone: 'positive'
      });
      kpis.push({
        label: '毛利',
        value: formatCompactNumber(s.grossProfit),
        sub: `毛利率 ${s.grossMarginPct !== null && s.grossMarginPct !== undefined ? `${s.grossMarginPct}%` : '—'}`,
        tone: s.grossProfit >= 0 ? 'positive' : 'danger'
      });
      kpis.push({
        label: '营业费用',
        value: formatCompactNumber(s.operatingExpense),
        sub: isCmp ? `对比 ${formatCompactNumber(s.compareOperatingExpense)}` : 'Operating Expense',
        tone: 'neutral'
      });
      kpis.push({
        label: '净利润',
        value: formatCompactNumber(s.netIncome),
        sub: `净利率 ${s.netMarginPct !== null && s.netMarginPct !== undefined ? `${s.netMarginPct}%` : '—'}${isCmp ? ` | 对比 ${formatCompactNumber(s.compareNetIncome)}` : ''}`,
        tone: s.netIncome >= 0 ? 'positive' : 'danger'
      });

      charts.push({
        type: 'bar',
        title: '损益核心指标概览',
        labels: ['营业收入', '营业成本', '毛利', '营业费用', '净利润'],
        values: [s.revenue, s.cogs, s.grossProfit, s.operatingExpense, s.netIncome].map((v) => Number(v || 0)),
        unit: ''
      });
      if (isCmp) {
        charts.push({
          type: 'bar',
          title: '两期核心指标对比',
          labels: ['本期收入', '对比期收入', '本期毛利', '对比期毛利', '本期净利润', '对比期净利润'],
          values: [s.revenue, s.compareRevenue, s.grossProfit, s.compareGrossProfit, s.netIncome, s.compareNetIncome].map((v) => Number(v || 0)),
          unit: ''
        });
      } else {
        const top = rows.slice().sort((a, b) => Math.abs(b.amount || 0) - Math.abs(a.amount || 0)).slice(0, 8);
        if (top.length) {
          charts.push({
            type: 'bar',
            title: '主要科目金额 Top 8',
            labels: top.map((r) => String(r.acctname || r.acctnumber || '')),
            values: top.map((r) => Number(r.amount || 0)),
            unit: ''
          });
        }
      }
      columns = isCmp
        ? [
          { key: 'section', label: '财务分类' },
          { key: 'acctnumber', label: '科目代码' },
          { key: 'acctname', label: '科目名称' },
          { key: 'current_amount', label: '本期金额' },
          { key: 'compare_amount', label: '对比期金额' },
          { key: 'variance_amount', label: '变动额' },
          { key: 'variance_pct', label: '变动%' }
        ]
        : [
          { key: 'section', label: '财务分类' },
          { key: 'acctnumber', label: '科目代码' },
          { key: 'acctname', label: '科目名称' },
          { key: 'amount', label: '金额' }
        ];
    } else if (s.totalAssets !== undefined) {
      kpis.push({ label: '资产总计', value: formatCompactNumber(s.totalAssets), sub: `截至 ${s.asOfDate || ''}`, tone: 'positive' });
      kpis.push({ label: '负债总计', value: formatCompactNumber(s.totalLiabilities), sub: 'Total Liabilities', tone: 'warning' });
      kpis.push({ label: '所有者权益', value: formatCompactNumber(s.totalEquity), sub: 'Total Equity', tone: s.totalEquity >= 0 ? 'positive' : 'danger' });
      kpis.push({ label: '累计净损益', value: formatCompactNumber(s.cumulativeNetIncome), sub: `平衡差额 ${formatCompactNumber(s.balanceCheckDiff)}`, tone: Math.abs(s.balanceCheckDiff || 0) < 0.01 ? 'neutral' : 'warning' });
      charts.push({
        type: 'bar',
        title: '资产负债结构',
        labels: ['资产总计', '负债总计', '所有者权益'],
        values: [Number(s.totalAssets || 0), Number(s.totalLiabilities || 0), Number(s.totalEquity || 0)],
        unit: ''
      });
      columns = [
        { key: 'section', label: '财务分类' },
        { key: 'acctnumber', label: '科目代码' },
        { key: 'acctname', label: '科目名称' },
        { key: 'amount', label: '期末余额' }
      ];
    } else if (s.totalDebit !== undefined) {
      kpis.push({ label: '借方合计', value: formatCompactNumber(s.totalDebit), sub: 'Total Debit', tone: 'neutral' });
      kpis.push({ label: '贷方合计', value: formatCompactNumber(s.totalCredit), sub: 'Total Credit', tone: 'neutral' });
      kpis.push({ label: '借贷差额', value: formatCompactNumber(s.outOfBalance), sub: 'Out of Balance', tone: Math.abs(s.outOfBalance || 0) < 0.01 ? 'positive' : 'danger' });
      kpis.push({ label: '科目数', value: String(s.accountCount || rows.length), sub: 'Accounts', tone: 'neutral' });
      const top = rows.slice().sort((a, b) => Math.abs(b.net_balance || 0) - Math.abs(a.net_balance || 0)).slice(0, 10);
      charts.push({
        type: 'bar',
        title: '科目净余额 Top 10',
        labels: top.map((r) => String(r.acctname || r.acctnumber || '')),
        values: top.map((r) => Number(r.net_balance || 0)),
        unit: ''
      });
      columns = [
        { key: 'acctnumber', label: '科目代码' },
        { key: 'acctname', label: '科目名称' },
        { key: 'accttype', label: '科目类型' },
        { key: 'debit_amount', label: '借方合计' },
        { key: 'credit_amount', label: '贷方合计' },
        { key: 'net_balance', label: '净余额' }
      ];
    } else if (s.netIncomeActual !== undefined) {
      const totalExpActual = Number(s.totalExpenseActual || 0);
      kpis.push({ label: '本期收入', value: formatCompactNumber(s.totalRevenueActual), sub: `对比 ${formatCompactNumber(s.totalRevenueCompare)}`, tone: 'positive' });
      kpis.push({ label: '本期成本费用', value: formatCompactNumber(totalExpActual), sub: `对比 ${formatCompactNumber(s.totalExpenseCompare)}`, tone: 'neutral' });
      kpis.push({ label: '本期净利润', value: formatCompactNumber(s.netIncomeActual), sub: s.scopeLabel || 'Net Income', tone: s.netIncomeActual >= 0 ? 'positive' : 'danger' });
      kpis.push({ label: '对比净利润', value: formatCompactNumber(s.netIncomeCompare), sub: s.mode === 'budget' ? '预算' : '上期', tone: 'neutral' });
      const top = rows.slice(0, 10);
      charts.push({
        type: 'bar',
        title: '科目差异 Top 10',
        labels: top.map((r) => String(r.acctname || r.acctnumber || '')),
        values: top.map((r) => Number(r.variance_amount || 0)),
        unit: ''
      });
      columns = [
        { key: 'acctnumber', label: '科目代码' },
        { key: 'acctname', label: '科目名称' },
        { key: 'accttype', label: '科目类型' },
        { key: 'actual_amount', label: '本期实际' },
        { key: 'compare_amount', label: s.mode === 'budget' ? '预算金额' : '对比期金额' },
        { key: 'variance_amount', label: '变动额' },
        { key: 'variance_pct', label: '变动%' },
        { key: 'direction', label: '方向' }
      ];
    } else {
      return null;
    }

    const summaryParts = [];
    if (reportResult.purpose) summaryParts.push(reportResult.purpose);
    if (s.scopeLabel) summaryParts.push(s.scopeLabel);
    if (Array.isArray(s.caveats) && s.caveats.length) summaryParts.push(s.caveats.join('；'));

    return normalizeCanvas({
      title: reportResult.title || '财务报表画布',
      summary: summaryParts.join(' | '),
      sourceSql: reportResult.sql || '',
      kpis,
      charts,
      table: { columns, rows }
    }, { version: previousVersion + 1 });
  }

  function buildAutoCanvasFromQuery({ title, summary, rows, sql, previousVersion = 0, labelKey, valueKey }) {
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const keys = Object.keys(rows[0]);
    const numericKeys = keys.filter((k) => rows.some((r) => typeof r[k] === 'number' && !isNaN(r[k])) && !/(^id$|_id$|^entity$|^item$|^subsidiary$|^location$|^currency$|^department$|^class$|^terms$)/i.test(k));
    const textKeys = keys.filter((k) => !numericKeys.includes(k));
    const preferredLabels = ['tranid', 'companyname', 'entityname', 'customer', 'vendor', 'acctname', 'acctnumber', 'displayname', 'itemname', 'itemid', 'scriptid', 'locationname', 'periodname', 'aging_bucket', 'name', 'title', 'type', 'status'];
    const preferredLblKey = preferredLabels.map((p) => keys.find((k) => k.toLowerCase() === p)).find(Boolean);
    const lblKey = labelKey || preferredLblKey || textKeys.find((k) => !/(^id$|_id$)/i.test(k)) || textKeys[0] || keys[0];
    const valKey = valueKey || numericKeys.find((k) => /variance|actual|exposure|utilization|over_limit|amount|total|remaining|balance|rate|qty|quantity|days/i.test(k)) || numericKeys[0];
    const lblText = readableLabel(lblKey);
    const valText = readableLabel(valKey);

    const kpis = [{ label: '记录数', value: String(rows.length), sub: 'Rows Returned', tone: 'neutral' }];
    if (valKey) {
      const total = rows.reduce((s, r) => s + (Number(r[valKey]) || 0), 0);
      const maxVal = Math.max(...rows.map((r) => Number(r[valKey]) || 0));
      kpis.push({ label: `${valText} 合计`, value: formatCompactNumber(total), sub: `Total (${valKey})`, tone: total < 0 ? 'danger' : 'positive' });
      kpis.push({ label: `${valText} 峰值`, value: formatCompactNumber(maxVal), sub: `Max (${valKey})`, tone: 'warning' });
    }

    const charts = [];
    if (lblKey && valKey) {
      const top = rows.slice(0, 10);
      charts.push({
        type: /date|period|month/i.test(lblKey) ? 'line' : 'bar',
        title: `${valText} 按 ${lblText} 分布`,
        labels: top.map((r) => String(r[lblKey] ?? '')),
        values: top.map((r) => Number(r[valKey]) || 0),
        unit: ''
      });
    }

    return normalizeCanvas({
      title: title || '查询分析画布',
      summary: summary || `共返回 ${rows.length} 条记录`,
      sourceSql: sql || '',
      kpis,
      charts,
      table: {
        columns: keys.map((k) => ({ key: k, label: k })),
        rows
      }
    }, { version: previousVersion + 1 });
  }

  return { rowsToCsv, normalizeCanvas, buildFinancialStatementCanvas, buildAutoCanvasFromQuery };
});
