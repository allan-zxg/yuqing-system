'use strict';
/** 报告生成：日报 / 周报 / 月报 / 年报，输出结构化数据与可打印 HTML，支持自动持久化 */
const repo = require('../store/repo');
const { label } = require('../push/wecom');

function rangeOf(type, date = new Date()) {
  const d = new Date(date);
  if (type === 'weekly') {
    const end = new Date(d); end.setHours(23, 59, 59, 999);
    const start = new Date(end.getTime() - 7 * 24 * 3600e3);
    return { start, end, label: `${fmt(start)} 至 ${fmt(end)}（近 7 天）` };
  }
  if (type === 'monthly') {
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
    return { start, end, label: `${d.getFullYear()}年${d.getMonth() + 1}月 月度报告` };
  }
  if (type === 'yearly') {
    const start = new Date(d.getFullYear(), 0, 1);
    const end = new Date(d.getFullYear(), 11, 31, 23, 59, 59, 999);
    return { start, end, label: `${d.getFullYear()}年 年度报告` };
  }
  const start = new Date(d); start.setHours(0, 0, 0, 0);
  const end = new Date(d); end.setHours(23, 59, 59, 999);
  return { start, end, label: `${fmt(start)}　日报` };
}

function fmt(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 影响评估：基于负面数量、传播量、敏感词命中综合评分 */
function evaluateImpact(total, negative, sensitiveCount, violationCount) {
  const negRate = total > 0 ? negative / total : 0;
  const dangerScore = negRate * 100 + sensitiveCount * 3 + violationCount * 2;
  if (dangerScore >= 40) return { level: '高', desc: `负面占比 ${(negRate * 100).toFixed(1)}%，存在较高风险，建议立即关注并制定应对方案` };
  if (dangerScore >= 20) return { level: '中', desc: `负面占比 ${(negRate * 100).toFixed(1)}%，存在一定舆情压力，建议持续监控` };
  if (dangerScore >= 5) return { level: '低', desc: `负面占比较低，整体舆情平稳，常规监控即可` };
  return { level: '低', desc: '本周期内舆情整体健康，无明显风险信号' };
}

function buildReport({ type = 'daily', schemeId = null, date = new Date() } = {}) {
  const { start, end, label: periodLabel } = rangeOf(type, date);
  let articles = repo.listArticles({ since: start.toISOString(), limit: 5000 })
    .filter(a => a.published_at <= end.toISOString());
  if (schemeId) articles = articles.filter(a => (a.matched_schemes || []).includes(String(schemeId)));

  // 同时统计多平台内容
  const platforms = repo.listPlatformContents({ since: start.toISOString(), limit: 5000 })
    .filter(a => a.published_at <= end.toISOString() && !a.deleted);

  const bySentiment = { positive: 0, neutral: 0, negative: 0 };
  for (const a of articles) bySentiment[a.sentiment] = (bySentiment[a.sentiment] || 0) + 1;
  for (const p of platforms) bySentiment[p.sentiment] = (bySentiment[p.sentiment] || 0) + 1;

  const counter = new Map();
  for (const a of articles) for (const h of a.hits || []) {
    const t = typeof h === 'string' ? h : h.term;
    if (t) counter.set(t, (counter.get(t) || 0) + 1);
  }
  for (const p of platforms) {
    const ms = p.matched_schemes || [];
    for (const m of ms) counter.set(m, (counter.get(m) || 0) + 1);
  }
  const keywords = [...counter.entries()].sort((x, y) => y[1] - x[1]).slice(0, 15).map(([name, value]) => ({ name, value }));

  const sources = {};
  for (const a of articles) sources[a.source_name] = (sources[a.source_name] || 0) + 1;
  for (const p of platforms) sources[p.platform] = (sources[p.platform] || 0) + 1;

  const negatives = articles.filter(a => a.sentiment === 'negative').slice(0, 20);
  const sensitive = articles.filter(a => a.sensitive).slice(0, 20);

  const totalAll = articles.length + platforms.length;
  const sensitiveCount = articles.filter(a => a.sensitive).length + platforms.filter(p => p.sensitive).length;
  const violationCount = platforms.filter(p => p.violation).length;
  const deletedCount = platforms.filter(p => p.deleted).length;
  const impact = evaluateImpact(totalAll, bySentiment.negative, sensitiveCount, violationCount);

  return {
    type, schemeId, periodLabel,
    start: start.toISOString(), end: end.toISOString(),
    total: totalAll, bySentiment, sensitiveCount, violationCount, deletedCount,
    impact, keywords,
    sources: Object.entries(sources).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
    negatives, sensitive, articles, platforms,
  };
}

/** 生成自动报告并持久化 */
function generateReport(type = 'daily', date = new Date()) {
  const report = buildReport({ type, date });
  const saved = repo.createAutoReport({
    report_type: type,
    period_start: report.start,
    period_end: report.end,
    total_count: report.total,
    positive_count: report.bySentiment.positive,
    neutral_count: report.bySentiment.neutral,
    negative_count: report.bySentiment.negative,
    deleted_count: report.deletedCount,
    sensitive_count: report.sensitiveCount,
    top_keywords: report.keywords,
    impact_level: report.impact.level,
    impact_desc: report.impact.desc,
    report_data: {
      periodLabel: report.periodLabel, sources: report.sources,
      negatives: report.negatives.map(a => ({ title: a.title, source: a.source_name, score: a.score, url: a.url })),
      violations: report.violationCount,
    },
  });
  console.log(`[报告] ${type} 报告已生成：${report.periodLabel}，共 ${report.total} 条，影响 ${report.impact.level}`);
  return saved;
}

function renderHtml(report, title = '舆情监测报告') {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const kw = report.keywords.map(k => `<span style="display:inline-block;margin:2px 6px 2px 0;padding:3px 10px;background:#EEF4FF;color:#0B5FFF;border-radius:12px;font-size:12px;">${esc(k.name)} · ${k.value}</span>`).join('');
  const rows = report.negatives.map(a => `
    <tr><td style="padding:8px 10px;border-bottom:1px solid #E8EAF0;">${esc(a.title)}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #E8EAF0;color:#6B7280;white-space:nowrap;">${esc(a.source_name || '')}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #E8EAF0;color:#D93025;white-space:nowrap;">${a.score}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #E8EAF0;white-space:nowrap;">${esc((a.published_at || '').slice(0, 16).replace('T', ' '))}</td></tr>`).join('');

  const impactColor = report.impact.level === '高' ? '#D93025' : report.impact.level === '中' ? '#F59E0B' : '#0F9D58';

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:'Microsoft YaHei',Arial,sans-serif;color:#1A202C;max-width:900px;margin:32px auto;padding:0 24px;}
h1{font-size:24px;} .kpi{display:flex;gap:16px;margin:16px 0;flex-wrap:wrap;} .kpi div{flex:1;min-width:120px;padding:14px;background:#F5F7FA;border-radius:8px;}
.kpi b{display:block;font-size:26px;} table{width:100%;border-collapse:collapse;font-size:13px;}
th{text-align:left;padding:8px 10px;background:#F5F7FA;color:#6B7280;font-weight:600;}</style></head>
<body><h1>${esc(title)}</h1><div style="color:#6B7280;font-size:13px;">统计周期：${esc(report.periodLabel)}</div>
<div class="kpi">
  <div><b>${report.total}</b><span style="color:#6B7280;font-size:12px;">命中信息总量</span></div>
  <div><b style="color:#D93025;">${report.bySentiment.negative || 0}</b><span style="color:#6B7280;font-size:12px;">负面</span></div>
  <div><b style="color:#0F9D58;">${report.bySentiment.positive || 0}</b><span style="color:#6B7280;font-size:12px;">正面</span></div>
  <div><b style="color:#6B7280;">${report.bySentiment.neutral || 0}</b><span style="color:#6B7280;font-size:12px;">中性</span></div>
  <div><b style="color:${impactColor};">${esc(report.impact.level)}</b><span style="color:#6B7280;font-size:12px;">影响等级</span></div>
</div>
<div style="padding:12px 16px;background:#FFFBEB;border-left:4px solid ${impactColor};border-radius:4px;margin:12px 0;font-size:13px;color:#92400E;">
  <b>影响评估：</b>${esc(report.impact.desc)}
</div>
<h2 style="font-size:16px;">热点关键词</h2><div>${kw || '<span style="color:#9098A8;">本期无</span>'}</div>
<h2 style="font-size:16px;margin-top:24px;">负面信息（Top ${report.negatives.length}）</h2>
<table><thead><tr><th>标题</th><th>来源</th><th>分值</th><th>时间</th></tr></thead><tbody>${rows || '<tr><td colspan="4" style="padding:12px;color:#9098A8;">本期无负面信息</td></tr>'}</tbody></table>
<div style="margin-top:28px;color:#9098A8;font-size:12px;">本报告由「舆情监控系统」自动生成　${new Date().toLocaleString('zh-CN')}</div>
</body></html>`;
}

module.exports = { buildReport, generateReport, renderHtml, rangeOf, fmt, label, evaluateImpact };
