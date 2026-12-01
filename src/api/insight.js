'use strict';
/**
 * 智能研判 API：风险评分、事件脉络、观点聚类、评论词云与 HTML 研判报告。
 * 参考 BettaFish 的「多维度研判报告」形态，全部基于本地已采集数据计算，不依赖外部模型。
 */
const express = require('express');
const repo = require('../store/repo');
const hot = require('../core/hot');

const router = express.Router();

const STOP = new Set('的了是在和与也就都而及或一个我们你们他们这那有没不很更最被把为以于对从到说着过还又但其之此该等将已可会能要各种上下前后中内外里对错多少大小高低新老'.split(''));
const NOISE = new Set(['大学', '学生', '视频', '内容', '网友', '今天', '一个', '什么', '怎么', '为什么', '可以', '这个', '那个', '我们', '他们']);

function cjkRuns(text) {
  return String(text || '').match(/[\u4e00-\u9fa5]{2,}/g) || [];
}

/** 轻量中文短语抽取：2-5 元组 + 停用字过滤 + 冗余合并 */
function extractTerms(texts, limit = 30) {
  const counts = new Map();
  for (const text of texts) {
    for (const run of cjkRuns(text)) {
      const maxN = Math.min(5, run.length);
      for (let n = 2; n <= maxN; n++) {
        for (let i = 0; i + n <= run.length; i++) {
          const gram = run.slice(i, i + n);
          let bad = false;
          for (const ch of gram) { if (STOP.has(ch)) { bad = true; break; } }
          if (bad || NOISE.has(gram)) continue;
          counts.set(gram, (counts.get(gram) || 0) + 1);
        }
      }
    }
  }
  const sorted = Array.from(counts.entries())
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);

  const kept = [];
  for (const [term, count] of sorted) {
    const redundant = kept.some(k => (term.includes(k.name) && count <= k.value * 1.6) || (k.name.includes(term) && k.value >= count));
    if (redundant) continue;
    kept.push({ name: term, value: count });
    if (kept.length >= limit) break;
  }
  return kept;
}

function pct(a, b) { return b > 0 ? Math.round((a / b) * 1000) / 10 : 0; }
function clamp(n) { return Math.max(0, Math.min(100, Math.round(n))); }

function buildInsight({ days = 7, platform, scheme } = {}) {
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  let items = repo.listPlatformContents({ platform, since, limit: 2000 });
  if (scheme) items = items.filter(it => (it.matched_schemes || []).includes(scheme));

  const total = items.length;
  const bySentiment = { positive: 0, neutral: 0, negative: 0 };
  let sensitiveCount = 0;
  let violationCount = 0;
  const platforms = {};
  const dayMap = {};

  for (const it of items) {
    bySentiment[it.sentiment] = (bySentiment[it.sentiment] || 0) + 1;
    if (it.sensitive) sensitiveCount++;
    if (it.violation) violationCount++;
    if (!platforms[it.platform]) platforms[it.platform] = { total: 0, negative: 0 };
    platforms[it.platform].total++;
    if (it.sentiment === 'negative') platforms[it.platform].negative++;
    const day = String(it.published_at || '').slice(0, 10);
    if (day) {
      if (!dayMap[day]) dayMap[day] = { date: day, total: 0, negative: 0, positive: 0 };
      dayMap[day].total++;
      if (it.sentiment === 'negative') dayMap[day].negative++;
      if (it.sentiment === 'positive') dayMap[day].positive++;
    }
  }

  const negatives = items.filter(it => it.sentiment === 'negative')
    .sort((a, b) => (a.score || 0) - (b.score || 0)).slice(0, 12);
  const deletedCount = repo.platformDeletedCount(since);

  const terms = extractTerms(items.map(it => `${it.title || ''} ${it.content || ''}`), 24);

  // 观点聚类：先按命中的监测方案归组，再按高频短语补充
  const clusters = [];
  const used = new Set();
  const pushCluster = (name, group) => {
    if (!group.length) return;
    group.forEach(it => used.add(it.id));
    const neg = group.filter(it => it.sentiment === 'negative').length;
    clusters.push({
      name,
      count: group.length,
      negative: neg,
      negativeRatio: pct(neg, group.length),
      samples: group.slice(0, 3).map(it => ({
        id: it.id, platform: it.platform, title: it.title, sentiment: it.sentiment, url: it.post_url,
      })),
    });
  };

  const schemeCount = {};
  for (const it of items) {
    for (const s of (it.matched_schemes || [])) schemeCount[s] = (schemeCount[s] || 0) + 1;
  }
  for (const [name] of Object.entries(schemeCount).sort((a, b) => b[1] - a[1]).slice(0, 3)) {
    pushCluster(name, items.filter(it => !used.has(it.id) && (it.matched_schemes || []).includes(name)));
  }
  for (const t of terms.slice(0, 8)) {
    if (clusters.length >= 7) break;
    const group = items.filter(it => !used.has(it.id) && `${it.title || ''} ${it.content || ''}`.includes(t.name));
    if (group.length < 2) continue;
    pushCluster(t.name, group);
  }

  const negRatio = total ? bySentiment.negative / total : 0;
  const sensRatio = total ? sensitiveCount / total : 0;
  const violRatio = total ? violationCount / total : 0;
  const volume = Math.min(1, total / 200);
  const concentration = clusters.length
    ? Math.max(...clusters.map(c => (c.negativeRatio / 100) * (c.count / total)))
    : 0;

  const score = clamp(negRatio * 170 + sensRatio * 110 + violRatio * 110 + volume * 28 + concentration * 90);
  const level = score >= 65 ? '高' : score >= 35 ? '中' : '低';

  const actions = [];
  if (bySentiment.negative > 0) {
    actions.push(`负面信息 ${bySentiment.negative} 条（占比 ${pct(bySentiment.negative, total)}%），建议 2 小时内完成首轮核实并统一回应口径。`);
  }
  if (sensitiveCount > 0) {
    actions.push(`检出敏感信息 ${sensitiveCount} 条，建议固定证据、评估平台举报与线下沟通的先后顺序。`);
  }
  if (violationCount > 0) {
    actions.push(`检出违规词/敏感词 ${violationCount} 条，建议优先处置高风险主贴，并持续跟踪评论区扩散。`);
  }
  const worst = clusters.slice().sort((a, b) => b.negative - a.negative)[0];
  if (worst && worst.negative > 0) {
    actions.push(`「${worst.name}」相关负面最集中（${worst.negative} 条），建议指定专人跟进该话题。`);
  }
  if (deletedCount > 0) {
    actions.push(`监测期内有 ${deletedCount} 条内容已被删除，建议留存快照以支撑后续复盘。`);
  }
  if (!actions.length) actions.push('整体舆情平稳，建议保持日常监测与关键词巡检频率。');

  const dims = [
    { name: '负面占比', value: clamp(negRatio * 220) },
    { name: '敏感风险', value: clamp(sensRatio * 320) },
    { name: '违规风险', value: clamp(violRatio * 320) },
    { name: '传播热度', value: clamp(volume * 100) },
    { name: '争议集中', value: clamp(concentration * 130) },
  ];

  const channelList = Object.entries(platforms).map(([key, v]) => ({
    key, name: hot.PLATFORM_NAMES[key] || key, total: v.total, negative: v.negative,
    negativeRatio: pct(v.negative, v.total),
  })).sort((a, b) => b.total - a.total);

  const verdict = total === 0
    ? '当前时间范围内暂无可用数据，建议先完成一次采集或放宽筛选条件。'
    : `共分析 ${total} 条内容，负面 ${bySentiment.negative} 条、正面 ${bySentiment.positive} 条、中性 ${bySentiment.neutral} 条；` +
      `综合负面占比、敏感与违规信息、传播热度，研判影响等级为「${level}」。` +
      (level === '高' ? '建议立即启动应急响应，明确责任人与对外口径。' : level === '中' ? '建议加强跟踪，准备回应预案。' : '整体可控，保持常规监测即可。');

  return {
    range: { days, since, platform: platform || '', scheme: scheme || '' },
    summary: {
      total, ...bySentiment, negativeRatio: pct(bySentiment.negative, total),
      positiveRatio: pct(bySentiment.positive, total), sensitiveCount, violationCount, deletedCount,
    },
    risk: { score, level, dimensions: dims, verdict },
    timeline: Object.values(dayMap).sort((a, b) => a.date.localeCompare(b.date)),
    clusters,
    channels: channelList,
    terms,
    negatives: negatives.map(it => ({
      id: it.id, platform: it.platform, platformName: hot.PLATFORM_NAMES[it.platform] || it.platform,
      title: it.title, content: String(it.content || '').slice(0, 160), score: it.score,
      violation: it.violation, published_at: it.published_at, url: it.post_url,
    })),
    actions,
    generatedAt: new Date().toISOString(),
  };
}

router.get('/', (req, res) => {
  const q = req.query || {};
  const days = Math.min(90, Math.max(1, parseInt(q.days || '7', 10) || 7));
  res.json(buildInsight({ days, platform: q.platform || undefined, scheme: q.scheme || undefined }));
});

/** 评论/内容词云 */
router.get('/wordcloud', (req, res) => {
  const q = req.query || {};
  const days = Math.min(90, Math.max(1, parseInt(q.days || '7', 10) || 7));
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const contents = repo.listPlatformContents({ platform: q.platform, keyword: q.keyword, since, limit: 1000 });
  const comments = repo.listComments({ platform: q.platform, keyword: q.keyword, since, limit: 1000 });
  const texts = [
    ...contents.map(c => `${c.title || ''} ${c.content || ''}`),
    ...comments.map(c => c.content || ''),
  ];
  res.json({ days, total: texts.length, terms: extractTerms(texts, 60) });
});

/** 导出独立 HTML 研判报告 */
router.get('/export', (req, res) => {
  const q = req.query || {};
  const days = Math.min(90, Math.max(1, parseInt(q.days || '7', 10) || 7));
  const data = buildInsight({ days, platform: q.platform || undefined, scheme: q.scheme || undefined });
  const html = renderInsightHtml(data);
  const name = encodeURIComponent(`舆情研判报告_${new Date().toISOString().slice(0, 10)}.html`);
  res.setHeader('Content-Disposition', `attachment; filename="insight-report.html"; filename*=UTF-8''${name}`);
  res.type('html').send(html);
});

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderInsightHtml(d) {
  const riskColor = d.risk.level === '高' ? '#B23A2E' : d.risk.level === '中' ? '#C07C1E' : '#3F6E5A';
  const kpi = [
    ['信息总量', d.summary.total], ['负面', d.summary.negative], ['正面', d.summary.positive],
    ['中性', d.summary.neutral], ['敏感信息', d.summary.sensitiveCount], ['已删除', d.summary.deletedCount],
  ].map(([k, v]) => `<div class="kpi"><b>${v}</b><span>${k}</span></div>`).join('');

  const dims = d.risk.dimensions.map(x => `
    <div class="dim"><div class="dim-k"><span>${esc(x.name)}</span><b>${x.value}</b></div>
    <div class="bar"><i style="width:${x.value}%;background:${riskColor}"></i></div></div>`).join('');

  const timeline = d.timeline.map(t => `
    <tr><td>${esc(t.date)}</td><td>${t.total}</td><td style="color:#B23A2E">${t.negative}</td><td style="color:#3F6E5A">${t.positive}</td></tr>`).join('');

  const clusters = d.clusters.map(c => `
    <div class="cluster"><div class="cluster-h"><b>${esc(c.name)}</b><span>${c.count} 条 · 负面 ${c.negative}（${c.negativeRatio}%）</span></div>
    ${c.samples.map(s => `<div class="sample">· ${esc(s.title)}</div>`).join('')}</div>`).join('');

  const negs = d.negatives.map((n, i) => `
    <tr><td>${i + 1}</td><td>${esc(n.platformName)}</td><td>${esc(n.title)}</td><td style="color:#B23A2E">${n.score}</td>
    <td>${esc((n.published_at || '').slice(0, 16).replace('T', ' '))}</td></tr>`).join('');

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>舆情智能研判报告</title>
<style>
  :root{--ink:#1B1F27;--muted:#6B7280;--line:#E6E2D8;--paper:#FBF8F1;--seal:#B23A2E;--jade:#3F6E5A;}
  body{margin:0;background:#EFEBE1;color:var(--ink);font-family:"Songti SC","Microsoft YaHei",serif;}
  .page{max-width:980px;margin:28px auto;background:var(--paper);padding:48px 56px;box-shadow:0 20px 60px rgba(0,0,0,.18);}
  h1{font-size:30px;letter-spacing:.12em;margin:0 0 6px;}
  .sub{color:var(--muted);font-size:13px;letter-spacing:.06em;}
  .risk{display:flex;align-items:center;gap:28px;margin:28px 0;padding:22px 26px;border:1px solid var(--line);background:#fff;}
  .score{font-size:64px;font-weight:700;line-height:1;color:${riskColor};}
  .score small{font-size:13px;font-weight:400;color:var(--muted);display:block;letter-spacing:.1em;}
  .verdict{font-size:14px;line-height:2;}
  .kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:10px;margin:20px 0 28px;}
  .kpi{background:#fff;border:1px solid var(--line);padding:12px 14px;}
  .kpi b{display:block;font-size:24px;}
  .kpi span{font-size:12px;color:var(--muted);}
  h2{font-size:16px;letter-spacing:.14em;margin:30px 0 12px;border-left:3px solid ${riskColor};padding-left:10px;}
  .dims{display:grid;grid-template-columns:1fr 1fr;gap:10px 28px;}
  .dim-k{display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:5px;color:var(--muted);}
  .bar{height:6px;background:#E9E4D9;border-radius:3px;overflow:hidden;}
  .bar i{display:block;height:100%;}
  table{width:100%;border-collapse:collapse;font-size:12.5px;background:#fff;}
  th{background:#F3EFE6;text-align:left;padding:8px 10px;color:var(--muted);font-weight:600;}
  td{padding:8px 10px;border-bottom:1px solid #EEE9DE;}
  .cluster{border:1px solid var(--line);background:#fff;padding:12px 14px;margin-bottom:8px;}
  .cluster-h{display:flex;justify-content:space-between;font-size:13px;}
  .cluster-h span{color:var(--muted);font-size:12px;}
  .sample{font-size:12.5px;color:#4A4F58;margin-top:5px;}
  ol.actions{padding-left:20px;font-size:13.5px;line-height:2;}
  .foot{margin-top:34px;padding-top:14px;border-top:1px solid var(--line);color:var(--muted);font-size:11.5px;letter-spacing:.06em;}
</style></head><body><div class="page">
  <h1>舆情智能研判报告</h1>
  <div class="sub">分析周期：最近 ${d.range.days} 天　·　生成时间：${new Date(d.generatedAt).toLocaleString('zh-CN')}</div>
  <div class="risk">
    <div class="score">${d.risk.score}<small>RISK SCORE</small></div>
    <div><div style="font-size:18px;letter-spacing:.1em;color:${riskColor}">影响等级：${esc(d.risk.level)}</div>
    <div class="verdict">${esc(d.risk.verdict)}</div></div>
  </div>
  <div class="kpis">${kpi}</div>
  <h2>风险维度</h2><div class="dims">${dims}</div>
  <h2>事件脉络</h2>
  <table><thead><tr><th>日期</th><th>总量</th><th>负面</th><th>正面</th></tr></thead><tbody>${timeline || '<tr><td colspan="4">暂无数据</td></tr>'}</tbody></table>
  <h2>观点聚类</h2>${clusters || '<div class="sub">暂无可聚类观点</div>'}
  <h2>负面信息明细</h2>
  <table><thead><tr><th>#</th><th>平台</th><th>标题</th><th>情感分</th><th>时间</th></tr></thead><tbody>${negs || '<tr><td colspan="5">本期无负面信息</td></tr>'}</tbody></table>
  <h2>处置建议</h2><ol class="actions">${d.actions.map(a => `<li>${esc(a)}</li>`).join('')}</ol>
  <div class="foot">本报告由「舆情监控系统 · 智能研判」自动生成，数据来源为本地采集快照。</div>
</div></body></html>`;
}

module.exports = router;
module.exports.buildInsight = buildInsight;
