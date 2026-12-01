'use strict';
/** 舆情举报 API + 自动报告 API */
const express = require('express');
const repo = require('../store/repo');

const router = express.Router();

/* ==================== 舆情举报 ==================== */

/** 创建举报（小程序用户提交） */
router.post('/', (req, res) => {
  const body = req.body || {};
  const { target_type, target_id, keyword, reason, reporter, contact, priority } = body;
  if (!['article', 'platform_content', 'comment'].includes(target_type)) {
    return res.status(400).json({ error: 'target_type 须为 article / platform_content / comment' });
  }

  // 自动获取目标内容和 URL
  let targetContent = body.target_content || '';
  let targetUrl = body.target_url || '';
  let targetPlatform = body.target_platform || '';

  try {
    if (target_type === 'article') {
      const art = repo.getArticle(Number(target_id));
      if (art) { targetContent = art.title + ' ' + (art.summary || ''); targetUrl = art.url || ''; }
    } else if (target_type === 'platform_content') {
      const pc = repo.getPlatformContent(Number(target_id));
      if (pc) { targetContent = (pc.title || '') + ' ' + (pc.content || ''); targetUrl = pc.post_url || ''; targetPlatform = pc.platform; }
    } else if (target_type === 'comment') {
      const c = repo.getComment(Number(target_id));
      if (c) { targetContent = c.content || ''; targetPlatform = c.platform || ''; }
    }
  } catch (_) { /* 忽略获取失败，用户提供的内容也可提交 */ }

  const r = repo.createReport({
    target_type, target_id: target_id || null, target_platform: targetPlatform,
    target_url: targetUrl, target_content: targetContent,
    keyword, reason, reporter, contact, priority,
  });
  res.json({ ok: true, id: r.id, status: r.status });
});

/** 举报列表 */
router.get('/', (req, res) => {
  const q = req.query || {};
  const items = repo.listReports({
    status: q.status, targetType: q.targetType,
    limit: Math.min(200, parseInt(q.limit || '100', 10)),
  });
  res.json({ items, total: items.length });
});

/** 处理举报 */
router.post('/:id/handle', (req, res) => {
  const { status, handle_note, handled_by } = req.body || {};
  repo.handleReport(Number(req.params.id), { status, handle_note, handled_by });
  res.json({ ok: true });
});

/** 获取单条举报 */
router.get('/:id', (req, res) => {
  const r = repo.getReport(Number(req.params.id));
  if (!r) return res.status(404).json({ error: '不存在' });
  res.json(r);
});

/* ==================== 自动报告 ==================== */

/** 自动报告列表 */
router.get('/auto/list', (req, res) => {
  const q = req.query || {};
  const items = repo.listAutoReports({ reportType: q.reportType });
  res.json({ items, total: items.length });
});

/** 自动报告详情 */
router.get('/auto/:id', (req, res) => {
  const r = repo.getAutoReport(Number(req.params.id));
  if (!r) return res.status(404).json({ error: '不存在' });
  res.json(r);
});

/** 手动触发生成自动报告 */
router.post('/auto/generate', (req, res) => {
  const { reportType } = req.body || {};
  const { generateReport } = require('../jobs/reports');
  try {
    const r = generateReport(reportType || 'daily');
    res.json({ ok: true, report: r });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
