'use strict';
/** 评论区舆情 API */
const express = require('express');
const repo = require('../store/repo');
const sentiment = require('../core/sentiment');

const router = express.Router();

/** 列表查询：支持父内容/平台/情感/关键词/违规筛选 */
router.get('/', (req, res) => {
  const q = req.query || {};
  const limit = Math.min(200, parseInt(q.limit || '100', 10) || 100);
  const offset = Math.max(0, parseInt(q.offset || '0', 10) || 0);
  const items = repo.listComments({
    parentType: q.parentType, parentId: q.parentId ? Number(q.parentId) : null,
    platform: q.platform, sentiment: q.sentiment,
    keyword: q.keyword, violation: q.violation === '1',
    negativeOnly: q.negativeOnly === '1' || q.negativeOnly === 'true',
    limit, offset,
  });
  const total = repo.countComments({
    parentType: q.parentType, parentId: q.parentId ? Number(q.parentId) : null,
    negativeOnly: q.negativeOnly === '1' || q.negativeOnly === 'true',
    violation: q.violation === '1',
  });
  res.json({ items, total, limit, offset });
});

/** 检索评论区负面内容（含违规词/敏感词） */
router.get('/negative', (req, res) => {
  const q = req.query || {};
  const limit = Math.min(200, parseInt(q.limit || '100', 10) || 100);
  const items = repo.listComments({
    parentType: q.parentType, parentId: q.parentId ? Number(q.parentId) : null,
    platform: q.platform, keyword: q.keyword,
    negativeOnly: true,
    limit,
  });
  res.json({ items, total: items.length, desc: '评论区负面内容，含违规词/敏感词命中' });
});

/** 批量导入评论（用于演示/模拟） */
router.post('/', (req, res) => {
  const body = req.body || {};
  const list = Array.isArray(body) ? body : (body.comments || [body]);
  let inserted = 0;
  const results = [];

  for (const c of list) {
    if (!c.platform || !c.parent_type || !c.parent_id || !String(c.content || '').trim()) continue;
    const sent = sentiment.analyze(c.content);
    const violations = [];
    if (sent.violations && sent.violations.length) violations.push(...sent.violations.map(v => `${v.type}:${v.word}`));
    if (sent.sensitive) violations.push('敏感词:' + (sent.sensitiveWords || []).join('/'));
    const ok = repo.insertComment({
      ...c,
      sentiment: sent.sentiment, score: sent.score,
      sensitive: sent.sensitive,
      violation: [...new Set(violations)].join(','),
    });
    if (ok) inserted++;
    results.push({ content: c.content.slice(0, 40), sentiment: sent.sentiment, ok });
  }
  res.json({ ok: true, inserted, total: list.length, results });
});

module.exports = router;
