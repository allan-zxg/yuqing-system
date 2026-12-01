'use strict';
/** 监测方案 API（主体词 / 分析词组 / 排除词 / 歧义词） */
const express = require('express');
const repo = require('../store/repo');
const match = require('../core/match');

const router = express.Router();

router.get('/meta', (req, res) => {
  res.json({
    maxGroups: match.MAX_GROUPS,
    maxTerms: match.MAX_TERMS,
    maxKeywords: match.MAX_KEYWORDS,
    industries: Object.keys(match.INDUSTRY_PRESETS),
    industryPresets: match.INDUSTRY_PRESETS,
    rules: {
      subject: '主体词一般为人物、品牌或机构名，与分析词为「与」关系',
      keywords: '监测关键词为「或」关系；设置后需同时命中主体词与任一关键词才算命中',
      groups: '分析词可添加多组，组间为「或」，组内多个词为「与」，用逗号分隔',
      excludes: '排除词命中即丢弃该条信息',
      ambiguous: '歧义词：命中且未命中主体词时丢弃（如分析词「河北」时排除「黄河北」）',
    },
  });
});

router.get('/', (req, res) => res.json({ items: repo.listSchemes() }));

router.get('/:id', (req, res) => {
  const s = repo.getScheme(Number(req.params.id));
  if (!s) return res.status(404).json({ error: '方案不存在' });
  res.json(s);
});

function validate(body) {
  const probe = {
    id: 0, name: body.name || '未命名方案',
    subject: body.subject || [], keywords: body.keywords || [], industry: body.industry || '',
    groups: body.groups || [], excludes: body.excludes || [], ambiguous: body.ambiguous || [],
  };
  match.compile(probe); // 抛出即校验失败
  return probe;
}

router.post('/', (req, res) => {
  try {
    const body = req.body || {};
    if (!String(body.name || '').trim()) return res.status(400).json({ error: '请填写方案名称' });
    validate(body);
    const created = repo.createScheme(body);
    res.json({ ok: true, id: created.id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!repo.getScheme(id)) return res.status(404).json({ error: '方案不存在' });
    const body = req.body || {};
    if (!String(body.name || '').trim()) return res.status(400).json({ error: '请填写方案名称' });
    validate(body);
    repo.updateScheme(id, body);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/:id/toggle', (req, res) => {
  const id = Number(req.params.id);
  const s = repo.getScheme(id);
  if (!s) return res.status(404).json({ error: '方案不存在' });
  repo.toggleScheme(id, !s.enabled);
  res.json({ ok: true, enabled: !s.enabled });
});

router.delete('/:id', (req, res) => {
  repo.deleteScheme(Number(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
