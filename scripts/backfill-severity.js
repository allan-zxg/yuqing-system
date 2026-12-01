'use strict';
/** 为历史多平台内容补齐严重程度分级（幂等，可重复执行） */
const repo = require('../src/store/repo');
const severity = require('../src/core/severity');
const sentiment = require('../src/core/sentiment');

function main() {
  const rows = repo.listPlatformContents({ limit: 100000 });
  const dist = { critical: 0, high: 0, normal: 0 };
  let changed = 0;

  for (const it of rows) {
    const text = `${it.title || ''} ${it.content || ''}`;
    const sent = sentiment.analyze(text);
    const sev = severity.classify({
      text,
      sentiment: it.sentiment || sent.sentiment,
      sensitive: !!it.sensitive,
      violation: it.violation || '',
      interaction: it.interaction,
      platform: it.platform,
    });
    if (sev.level !== it.severity || sev.score !== it.severity_score) changed++;
    repo.updatePlatformSeverity(it.id, sev);
    dist[sev.level] = (dist[sev.level] || 0) + 1;
  }

  console.log(`[severity] 已处理 ${rows.length} 条，更新 ${changed} 条`);
  console.log(`[severity] 严重 ${dist.critical} 条 · 一般严重 ${dist.high} 条 · 一般舆情 ${dist.normal} 条`);
}

main();
