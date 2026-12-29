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
    scripttype: '脚本类型'
  };

  function readableLabel(key) {
    const k = String(key || '');
    return FIELD_LABELS[k.toLowerCase()] || k;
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

  return { rowsToCsv, normalizeCanvas, buildAutoCanvasFromQuery };
});
