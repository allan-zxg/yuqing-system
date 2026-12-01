'use strict';
/** RSS 抓取：解析 → 去重 → 关键词匹配 → 情感分析 → 入库，仅保留命中方案的舆情信息。 */
const Parser = require('rss-parser');
const repo = require('../store/repo');
const match = require('../core/match');
const sentiment = require('../core/sentiment');
const { fetchText, enqueue, domainOf, isAllowed, minIntervalFor } = require('./robots');
const { extractArticle, clean } = require('./article');

const parser = new Parser();

/** 编译所有启用的方案为匹配器，跳过非法方案 */
function buildMatchers() {
  const matchers = [];
  for (const s of repo.listEnabledSchemes()) {
    try { matchers.push(match.compile(s)); }
    catch (err) { console.warn(`[scheme] 跳过非法方案 #${s.id} ${s.name}: ${err.message}`); }
  }
  return matchers;
}

async function crawlSource(source, matchers, { fetchDetail = true, detailCap = 15 } = {}) {
  const stats = { source: source.name, url: source.url, fetched: 0, matched: 0, loose: 0, inserted: 0, error: '' };
  try {
    if (!(await isAllowed(source.url))) {
      stats.error = 'robots.txt 禁止抓取';
      repo.markSourceRun(source.id, 'robots-disallow', 0, null);
      return stats;
    }
    const interval = await minIntervalFor(source.url, Math.max(1000, (source.crawl_delay || 60) * 1000));
    const xml = await enqueue(domainOf(source.url), () => fetchText(source.url), interval);
    const feed = await parser.parseString(xml);
    const items = feed.items || [];
    stats.fetched = items.length;

    let latest = null;
    let detailUsed = 0;

    for (const item of items) {
      const title = clean(item.title);
      const link = item.link || item.guid || '';
      if (!title) continue;

      const pub = item.isoDate || (item.pubDate ? new Date(item.pubDate).toISOString() : new Date().toISOString());
      if (!latest || pub > latest) latest = pub;

      const hash = repo.articleHash(link, title);
      if (repo.articleExists(hash)) continue;

      const summary = clean(item.contentSnippet || item.summary || item.content || '').slice(0, 800);
      const hits = match.matchAll(matchers, `${title} ${summary}`, { includeLoose: true });
      if (!hits.length) continue;
      // 宽松召回仅靠校名提及，若只是“湾里校区/罗亭校区”这类弱别名则丢弃
      const hasStrict = hits.some(h => h.level === 'strict');
      const hasStrongLoose = hits.some(h => !h.subjectHits.every(match.isWeakSubject));
      if (!hasStrict && !hasStrongLoose) continue;
      stats.matched++;
      const matchLevel = hasStrict ? 'strict' : 'loose';
      if (matchLevel === 'loose') stats.loose++;

      let content = '';
      if (fetchDetail && detailUsed < detailCap && /^https?:/.test(link)) {
        const ex = await extractArticle(link);
        content = ex.content || '';
        detailUsed++;
      }

      const sent = sentiment.analyze(`${title} ${summary} ${content}`);
      const inserted = repo.insertArticle({
        hash, title, url: link,
        source_id: source.id, source_name: source.name,
        media_type: source.category || '新闻',
        published_at: pub, summary, content,
        matched_schemes: hits.map(h => String(h.schemeId)),
        sentiment: sent.sentiment, score: sent.score,
        hits: [...new Set(hits.flatMap(h => h.hits))],
        sensitive: sent.sensitive,
        match_level: matchLevel,
        collector: 'rss',
      });
      if (inserted) stats.inserted++;
    }

    repo.markSourceRun(source.id, 'ok', stats.fetched, latest);
  } catch (err) {
    stats.error = err.message;
    repo.markSourceRun(source.id, 'error: ' + err.message, stats.fetched, null);
  }
  return stats;
}

/** 抓取全部启用数据源（顺序执行，避免并发触发限速） */
async function crawlAll({ fetchDetail = true } = {}) {
  const sources = repo.listSources().filter(s => s.enabled);
  const matchers = buildMatchers();
  if (!matchers.length) return { sources: 0, results: [], note: '无启用的监测方案，未执行抓取' };
  const results = [];
  for (const s of sources) results.push(await crawlSource(s, matchers, { fetchDetail }));
  const inserted = results.reduce((n, r) => n + r.inserted, 0);
  const loose = results.reduce((n, r) => n + (r.loose || 0), 0);
  return { sources: sources.length, inserted, loose, results };
}

module.exports = { crawlAll, crawlSource, buildMatchers };
