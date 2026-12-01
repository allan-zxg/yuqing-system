'use strict';
/** 预警中心 API：规则 / 记录 / 人工预警 / 立即评估 / 通道测试 */
const express = require('express');
const repo = require('../store/repo');
const { evaluate } = require('../jobs/evaluate');
const wecom = require('../push/wecom');
const mail = require('../push/mail');

const router = express.Router();

/* -------- 预警规则 -------- */

router.get('/rules', (req, res) => res.json({ items: repo.listRules() }));

router.post('/rules', (req, res) => {
  const b = req.body || {};
  if (!b.scheme_id) return res.status(400).json({ error: '请选择关联的监测方案' });
  repo.createRule({
    scheme_id: Number(b.scheme_id), enabled: b.enabled !== false, level: b.level || '中',
    sentiments: b.sentiments || ['negative'], media_types: b.media_types || [],
    frequency: b.frequency || 'realtime', threshold: parseInt(b.threshold, 10) || 1,
    recipients: b.recipients || [],
  });
  res.json({ ok: true });
});

router.put('/rules/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!repo.getRule(id)) return res.status(404).json({ error: '规则不存在' });
  const b = req.body || {};
  repo.updateRule(id, {
    scheme_id: b.scheme_id ? Number(b.scheme_id) : null, enabled: b.enabled !== false, level: b.level || '中',
    sentiments: b.sentiments || ['negative'], media_types: b.media_types || [],
    frequency: b.frequency || 'realtime', threshold: parseInt(b.threshold, 10) || 1,
    recipients: b.recipients || [],
  });
  res.json({ ok: true });
});

router.delete('/rules/:id', (req, res) => {
  repo.deleteRule(Number(req.params.id));
  res.json({ ok: true });
});

/* -------- 预警记录 -------- */

router.get('/', (req, res) => {
  const manual = req.query.manual === undefined ? undefined : req.query.manual === '1';
  res.json({ items: repo.listAlerts({ manual, limit: Math.min(300, parseInt(req.query.limit || '100', 10) || 100) }) });
});

/** 人工预警：对指定信息手动上报 */
router.post('/manual', (req, res) => {
  const { article_id, level, reason } = req.body || {};
  const article = repo.getArticle(Number(article_id));
  if (!article) return res.status(404).json({ error: '信息不存在' });
  const alert = repo.createAlert({
    article_id: article.id, level: level || '中', title: article.title, url: article.url,
    sentiment: article.sentiment, score: article.score,
    reason: reason || '人工预警：' + (article.hits || []).join('、'), manual: true,
  });

  // 人工预警同步推送
  const recipients = repo.listEnabledRules().flatMap(r => r.recipients || []);
  Promise.all([
    wecom.pushAlerts([alert], recipients, '人工舆情预警'),
    mail.pushAlerts([alert], recipients, '人工舆情预警'),
  ]).catch(() => { });
  res.json({ ok: true, id: alert.id });
});

/** 立即执行一次预警评估 */
router.post('/evaluate', async (req, res) => {
  try {
    const summary = await evaluate();
    res.json({ ok: true, ...summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* -------- 推送记录与通道测试 -------- */

router.get('/pushes', (req, res) => res.json({ items: repo.listPushes(Math.min(200, parseInt(req.query.limit || '50', 10) || 50)) }));

router.post('/test-wecom', async (req, res) => {
  const webhook = (req.body && req.body.webhook) || repo.getSetting('wecom_webhook');
  const r = await wecom.sendWecom(
    `## <font color="info">舆情监控系统 · 通道测试</font>\n> 发送时间：${new Date().toLocaleString('zh-CN')}\n> 若收到本条消息，说明企业微信推送已配置成功。`,
    webhook);
  res.json(r);
});

router.post('/test-mail', async (req, res) => {
  const to = (req.body && req.body.to) || repo.getSetting('mail_to');
  const r = await mail.sendMail({
    subject: '【舆情监控系统】邮件通道测试',
    html: mail.buildHtml([{ level: '高', title: '这是一封测试邮件，收到即表示 SMTP 配置成功', sentiment: 'negative', score: -1, reason: '通道测试' }], '邮件通道测试'),
    to,
  });
  res.json(r);
});

module.exports = router;
