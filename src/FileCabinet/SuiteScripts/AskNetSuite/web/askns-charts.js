(function (global) {
  'use strict';

  const PALETTE = ['#C74634', '#1B663E', '#0F62FE', '#D97706', '#6D28D9', '#0E7490', '#9A3412', '#3F6212'];

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtVal(n) {
    const v = Number(n || 0);
    if (!Number.isFinite(v)) return '0';
    if (Math.abs(v) >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
    if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}w`;
    if (Math.abs(v) >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
    return Number.isInteger(v) ? String(v) : v.toFixed(2);
  }

  function shortLabel(s, maxLen) {
    const str = String(s == null ? '' : s);
    return str.length > maxLen ? str.slice(0, maxLen - 1) + '…' : str;
  }

  function renderBar(chart) {
    const labels = chart.labels || [];
    const values = (chart.values || []).map((v) => Number(v) || 0);
    const W = 400;
    const H = 232;
    const padL = 44;
    const padR = 14;
    const padT = 30;
    const padB = 56;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxV = Math.max(1, ...values.map((v) => Math.abs(v)));
    const count = Math.max(1, values.length);
    const step = plotW / count;
    const barW = Math.max(10, Math.min(34, step * 0.62));
    const unit = chart.unit ? ` ${esc(chart.unit)}` : '';

    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      const tick = maxV * (1 - i / 4);
      grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#E5DFDA" stroke-width="1" />`;
      grid += `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#6A635B">${esc(fmtVal(tick))}</text>`;
    }

    let bars = '';
    values.forEach((v, i) => {
      const h = (Math.abs(v) / maxV) * plotH;
      const x = padL + i * step + (step - barW) / 2;
      const y = padT + (plotH - h);
      const color = v < 0 ? '#B91C1C' : PALETTE[i % PALETTE.length];
      const lbl = labels[i] || '';
      bars += `<g><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" rx="3" fill="${color}">`;
      bars += `<title>${esc(lbl)}: ${esc(fmtVal(v))}${unit}</title></rect>`;
      bars += `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 3).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#3F3A34">${esc(fmtVal(v))}</text>`;
      bars += `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 28}" text-anchor="middle" font-size="8.5" fill="#6A635B" transform="rotate(-22 ${(x + barW / 2).toFixed(1)} ${H - 28})">${esc(shortLabel(lbl, 14))}</text></g>`;
    });

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(chart.title || 'Bar chart')}">` +
      `<text x="12" y="17" font-size="11.5" font-weight="700" fill="#161513">${esc(chart.title || '')}</text>` +
      `${grid}${bars}</svg>`;
  }

  function renderLine(chart) {
    const labels = chart.labels || [];
    const values = (chart.values || []).map((v) => Number(v) || 0);
    const W = 400;
    const H = 220;
    const padL = 44;
    const padR = 16;
    const padT = 30;
    const padB = 44;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxV = Math.max(1, ...values);
    const minV = Math.min(0, ...values);
    const span = Math.max(1, maxV - minV);
    const unit = chart.unit ? ` ${esc(chart.unit)}` : '';

    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      const tick = maxV - (span * i) / 4;
      grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#E5DFDA" stroke-width="1" />`;
      grid += `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#6A635B">${esc(fmtVal(tick))}</text>`;
    }

    const pts = values.map((v, i) => {
      const x = values.length === 1 ? padL + plotW / 2 : padL + (plotW * i) / (values.length - 1);
      const y = padT + ((maxV - v) / span) * plotH;
      return { x, y, v, lbl: labels[i] || '' };
    });

    const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPath = pts.length
      ? `M ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ` + pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ') + ` L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

    let dots = '';
    const labelStride = Math.max(1, Math.ceil(pts.length / 6));
    pts.forEach((p, i) => {
      dots += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="#C74634" stroke="#FFFFFF" stroke-width="1.5"><title>${esc(p.lbl)}: ${esc(fmtVal(p.v))}${unit}</title></circle>`;
      if (i % labelStride === 0 || i === pts.length - 1) {
        dots += `<text x="${p.x.toFixed(1)}" y="${H - 22}" text-anchor="middle" font-size="9" fill="#6A635B">${esc(shortLabel(p.lbl, 10))}</text>`;
      }
    });

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(chart.title || 'Line chart')}">` +
      `<text x="12" y="17" font-size="11.5" font-weight="700" fill="#161513">${esc(chart.title || '')}</text>` +
      `${grid}` +
      (areaPath ? `<path d="${areaPath}" fill="rgba(199,70,52,0.12)" />` : '') +
      (polyline ? `<polyline points="${polyline}" fill="none" stroke="#C74634" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />` : '') +
      `${dots}</svg>`;
  }

  function renderPie(chart) {
    const labels = chart.labels || [];
    const values = (chart.values || []).map((v) => Math.max(0, Number(v) || 0));
    const total = values.reduce((a, b) => a + b, 0) || 1;
    const W = 400;
    const H = 200;
    const cx = 100;
    const cy = 112;
    const r = 68;
    const unit = chart.unit ? ` ${esc(chart.unit)}` : '';

    let angle = -Math.PI / 2;
    let slices = '';
    let legend = '';

    values.forEach((v, i) => {
      const frac = v / total;
      const sweep = frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep);
      const y2 = cy + r * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      const color = PALETTE[i % PALETTE.length];
      const lbl = labels[i] || `Item ${i + 1}`;
      if (frac >= 0.999) {
        slices += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"><title>${esc(lbl)}: ${esc(fmtVal(v))}${unit} (100%)</title></circle>`;
      } else if (v > 0) {
        slices += `<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="#FFFFFF" stroke-width="1.5"><title>${esc(lbl)}: ${esc(fmtVal(v))}${unit} (${(frac * 100).toFixed(1)}%)</title></path>`;
      }
      if (i < 8) {
        const ly = 48 + i * 18;
        legend += `<rect x="200" y="${ly - 8}" width="9" height="9" rx="2" fill="${color}" />` +
          `<text x="215" y="${ly}" font-size="10" fill="#3F3A34">${esc(shortLabel(lbl, 14))} · ${(frac * 100).toFixed(0)}%</text>`;
      }
      angle += sweep;
    });

    // Doughnut hole for clean Redwood aesthetic
    slices += `<circle cx="${cx}" cy="${cy}" r="36" fill="#FFFFFF" />` +
      `<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#161513">${esc(fmtVal(total))}</text>`;

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(chart.title || 'Pie chart')}">` +
      `<text x="12" y="17" font-size="11.5" font-weight="700" fill="#161513">${esc(chart.title || '')}</text>` +
      `${slices}${legend}</svg>`;
  }

  function renderChart(chart) {
    if (!chart || typeof chart !== 'object') return '';
    const type = String(chart.type || 'bar').toLowerCase();
    if (type === 'line') return renderLine(chart);
    if (type === 'pie' || type === 'doughnut') return renderPie(chart);
    return renderBar(chart);
  }

  const api = { renderChart, renderBar, renderLine, renderPie };
  if (global) global.AskNsCharts = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
