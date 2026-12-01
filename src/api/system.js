'use strict';
/** 系统 API：总览统计 / 设置 / 词库 / 报告 */
const express = require('express');
const repo = require('../store/repo');
const lexicon = require('../core/lexicon');
const { buildReport, renderHtml } = require('../jobs/reports');
const webhook = require('../push/webhook');
const sms = require('../push/sms');

const router = express.Router();

const EDITABLE_KEYS = [
  'wecom_webhook', 'feishu_webhook', 'dingtalk_webhook',
  'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass',
  'mail_from', 'mail_to', 'sms_webhook', 'sms_to', 'sms_token',
  'crawl_interval_min', 'eval_interval_min', 'hot_interval_min', 'severity_interval_min',
  'severity_alert_enabled', 'daily_report_enabled',
  'searxng_url', 'web_search_enabled', 'web_search_interval_min', 'web_search_pages',
  'web_search_time_range', 'web_search_sites', 'web_search_max_queries',
  'mediacrawler_url', 'mediacrawler_enabled', 'mediacrawler_platforms', 'mediacrawler_keywords',
  'mediacrawler_limit', 'mediacrawler_max_items', 'mediacrawler_max_detail', 'mediacrawler_interval_ms',
  'mediacrawler_daily_limit', 'mediacrawler_interval_min', 'mediacrawler_timeout_ms',
  'mediacrawler_with_detail', 'mediacrawler_with_comments',
  // 群聊监控（QQ / 微信）
  'qq_enabled', 'qq_uin', 'qq_password', 'qq_groups', 'qq_require_subject', 'qq_platform',
  'wechat_enabled', 'groupchat_webhook_token', 'wechat_groups', 'wechatgroup_require_subject',
  'wecom_corp_id', 'wecom_callback_token', 'wecom_encoding_aes_key',
];
const SECRET_KEYS = ['smtp_pass', 'sms_token', 'qq_password'];

/** 总览：KPI + 趋势 + 分布 + 负面榜 + 热点词（最长 180 天） */
router.get('/overview', (req, res) => {
  const hours = Math.min(4320, Math.max(1, parseInt(req.query.hours || '24', 10) || 24));
  const since = new Date(Date.now() - hours * 3600e3).toISOString();
  res.json({
    hours,
    overview: repo.overview(since),
    trend: repo.trend(hours),
    mediaDistribution: repo.mediaDistribution(since),
    sourceDistribution: repo.sourceDistribution(8, since),
    topNegative: repo.topNegative(10, since),
    topKeywords: repo.topKeywords(12, since),
    opinionClusters: repo.opinionClusters(10, since),
    alertRecent: repo.listAlerts({ limit: 8 }),
    lexStats: lexicon.stats(),
  });
});

/** 读取设置（密钥字段脱敏） */
router.get('/settings', (req, res) => {
  const out = {};
  for (const k of EDITABLE_KEYS) {
    const v = repo.getSetting(k, '');
    out[k] = SECRET_KEYS.includes(k) ? (v ? '' : '') : v;
  }
  out.has_smtp_pass = !!repo.getSetting('smtp_pass', '');
  out.has_sms_token = !!repo.getSetting('sms_token', '');
  out.has_qq_password = !!repo.getSetting('qq_password', '');
  res.json(out);
});

/** 更新设置（密钥字段留空则保持原值不变） */
router.post('/settings', (req, res) => {
  const body = req.body || {};
  for (const k of EDITABLE_KEYS) {
    if (!(k in body)) continue;
    const v = body[k];
    if (SECRET_KEYS.includes(k) && (v === '' || v == null)) continue;
    repo.setSetting(k, v == null ? '' : v);
  }
  res.json({ ok: true });
});

/** 多渠道推送连通性测试 */
router.post('/push-test', async (req, res) => {
  const body = req.body || {};
  const channel = String(body.channel || '');
  if (!['feishu', 'dingtalk', 'wecom', 'sms'].includes(channel)) {
    return res.status(400).json({ error: '请选择飞书、钉钉、企业微信或短信' });
  }
  const r = channel === 'sms'
    ? await sms.sendSms('【舆情监控系统】短信通道测试成功，严重舆情将实时提醒管理员。', body.to || '', body.webhook || '', body.token || '')
    : await webhook.testChannel(channel, body.webhook || '');
  if (!r.ok) return res.status(400).json({ error: r.error || '推送失败' });
  res.json({ ok: true });
});

/** 自定义词典（情感更正闭环） */
router.get('/lexicon', (req, res) => res.json({ items: repo.listCustomTerms(), stats: lexicon.stats() }));

router.post('/lexicon', (req, res) => {
  const { term, polarity, kind } = req.body || {};
  if (!String(term || '').trim()) return res.status(400).json({ error: '请填写词条' });
  const p = Number(polarity);
  if (![1, -1, 0].includes(p)) return res.status(400).json({ error: '极性须为 1（正面）/ -1（负面）/ 0（中性）' });
  repo.addCustomTerm(String(term).trim(), p, kind === 'sensitive' ? 'sensitive' : 'sentiment');
  lexicon.loadCustom();
  res.json({ ok: true });
});

/** 报告数据 */
router.get('/reports', (req, res) => {
  const type = req.query.type === 'weekly' ? 'weekly' : 'daily';
  const schemeId = req.query.scheme ? Number(req.query.scheme) : null;
  const date = req.query.date ? new Date(req.query.date) : new Date();
  const report = buildReport({ type, schemeId, date });
  res.json(report);
});

/** 报告 HTML（可直接打印、另存或下载） */
router.get('/reports/html', (req, res) => {
  const type = req.query.type === 'weekly' ? 'weekly' : 'daily';
  const schemeId = req.query.scheme ? Number(req.query.scheme) : null;
  const date = req.query.date ? new Date(req.query.date) : new Date();
  const report = buildReport({ type, schemeId, date });
  const label = type === 'weekly' ? '舆情监测周报' : '舆情监测日报';
  if (req.query.download === '1') {
    const name = encodeURIComponent(`${label}_${new Date().toISOString().slice(0, 10)}.html`);
    res.setHeader('Content-Disposition', `attachment; filename="report.html"; filename*=UTF-8''${name}`);
  }
  res.type('html').send(renderHtml(report, label));
});

module.exports = router;
