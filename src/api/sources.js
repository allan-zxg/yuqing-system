'use strict';
/** 数据源 API */
const express = require('express');
const repo = require('../store/repo');
const { crawlAll } = require('../fetch/feeds');

const router = express.Router();

router.get('/', (req, res) => res.json({ items: repo.listSources() }));

router.post('/', (req, res) => {
  const { name, url, category, crawl_delay } = req.body || {};
  if (!String(name || '').trim() || !String(url || '').trim()) {
    return res.status(400).json({ error: '请填写数据源名称与地址' });
  }
  try {
    const s = repo.addSource({ name: name.trim(), url: url.trim(), category: category || '综合', crawl_delay: parseInt(crawl_delay, 10) || 60 });
    res.json({ ok: true, id: s.id });
  } catch (err) {
    res.status(400).json({ error: '添加失败：' + err.message });
  }
});

router.post('/:id/toggle', (req, res) => {
  const id = Number(req.params.id);
  const src = repo.listSources().find(s => s.id === id);
  if (!src) return res.status(404).json({ error: '数据源不存在' });
  repo.toggleSource(id, !src.enabled);
  res.json({ ok: true, enabled: !src.enabled });
});

router.delete('/:id', (req, res) => {
  repo.deleteSource(Number(req.params.id));
  res.json({ ok: true });
});

/** 手动触发一次抓取（同步等待结果，便于演示与验证） */
router.post('/crawl', async (req, res) => {
  try {
    const result = await crawlAll({ fetchDetail: req.body && req.body.detail !== false });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
