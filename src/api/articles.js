'use strict';
/** 舆情信息 API：列表 / 详情 / 收藏 / 情感更正 / 手动导入 */
const express = require('express');
const repo = require('../store/repo');
const match = require('../core/match');
const sentiment = require('../core/sentiment');
const lexicon = require('../core/lexicon');

const router = express.Router();

router.get('/', (req, res) => {
  const q = req.query || {};
  const limit = Math.min(200, parseInt(q.limit || '50', 10) || 50);
  const offset = Math.max(0, parseInt(q.offset || '0', 10) || 0);
  const items = repo.listArticles({
    scheme: q.scheme, sentiment: q.sentiment,
    mediaType: q.mediaType, keyword: q.keyword,
    since: q.since, favorite: q.favorite === '1' || q.favorite === 'true',
    matchLevel: q.match_level || '',
    sensitive: q.sensitive === '1' || q.sensitive === 'true',
    limit, offset,
  });
  const total = repo.countArticles({
    scheme: q.scheme, sentiment: q.sentiment, mediaType: q.mediaType,
    keyword: q.keyword, since: q.since,
    favorite: q.favorite === '1' || q.favorite === 'true',
    matchLevel: q.match_level || '',
    sensitive: q.sensitive === '1' || q.sensitive === 'true',
  });
  res.json({ items, total, limit, offset });
});

router.get('/favorites', (req, res) => res.json({ items: repo.listFavorites() }));

router.get('/:id', (req, res) => {
  const a = repo.getArticle(Number(req.params.id));
  if (!a) return res.status(404).json({ error: '信息不存在' });
  res.json(a);
});

router.post('/:id/favorite', (req, res) => {
  const id = Number(req.params.id);
  if (!repo.getArticle(id)) return res.status(404).json({ error: '信息不存在' });
  res.json({ ok: true, favorite: repo.toggleFavorite(id) });
});

/** 人工更正情感：写回自定义词典，形成判准闭环 */
router.post('/:id/sentiment', (req, res) => {
  const id = Number(req.params.id);
  const article = repo.getArticle(id);
  if (!article) return res.status(404).json({ error: '信息不存在' });
  const { sentiment: labelValue, term } = req.body || {};
  if (!['positive', 'neutral', 'negative'].includes(labelValue)) {
    return res.status(400).json({ error: '情感取值须为 positive / neutral / negative' });
  }
  const score = labelValue === 'positive' ? 1 : labelValue === 'negative' ? -1 : 0;
  repo.updateArticleSentiment(id, labelValue, score);

  const word = String(term || (article.hits || [])[0] || '').trim();
  if (word && labelValue !== 'neutral') {
    repo.addCustomTerm(word, score, 'sentiment');
    lexicon.loadCustom();
  }
  res.json({ ok: true, term: word || null });
});

/** 手动导入信息（数据源失效时的兜底，同样走匹配与情感分析） */
router.post('/import', (req, res) => {
  const { title, url, summary, content, sourceName } = req.body || {};
  if (!String(title || '').trim()) return res.status(400).json({ error: '请填写标题' });

  const matchers = [];
  for (const s of repo.listEnabledSchemes()) {
    try { matchers.push(match.compile(s)); } catch (_) { /* 跳过非法方案 */ }
  }
  const hits = match.matchAll(matchers, `${title} ${summary || ''}`, { includeLoose: true });
  const sent = sentiment.analyze(`${title} ${summary || ''} ${content || ''}`);
  const matchLevel = hits.some(h => h.level === 'strict') ? 'strict' : hits.length ? 'loose' : 'none';
  const inserted = repo.insertArticle({
    hash: repo.articleHash(url || '', title),
    title, url: url || '', summary: summary || '', content: content || '',
    source_name: sourceName || '手动导入', media_type: '手动导入',
    matched_schemes: hits.map(h => String(h.schemeId)),
    sentiment: sent.sentiment, score: sent.score,
    hits: [...new Set(hits.flatMap(h => h.hits))], sensitive: sent.sensitive,
    match_level: matchLevel === 'loose' ? 'loose' : 'strict',
    collector: 'manual',
  });
  res.json({ ok: true, inserted, matched: hits.length, match_level: matchLevel === 'loose' ? 'loose' : 'strict', sentiment: sent.sentiment });
});

module.exports = router;
