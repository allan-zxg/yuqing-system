'use strict';
/** 群聊监控管理 API：状态、QQ 启停、二维码查看、模拟入库测试 */
const express = require('express');
const fs = require('fs');
const repo = require('../store/repo');
const qqgroup = require('../fetch/qqgroup');
const wechatgroup = require('../fetch/wechatgroup');
const groupIngest = require('../core/groupIngest');

const router = express.Router();

router.get('/status', (_req, res) => {
  const qqStatus = qqgroup.getStatus();
  res.json({
    qq: {
      enabled: repo.getSetting('qq_enabled', 'false') === 'true',
      uin: repo.getSetting('qq_uin', ''),
      groups: repo.getSetting('qq_groups', ''),
      require_subject: repo.getSetting('qq_require_subject', 'true') === 'true',
      running: qqStatus.running,
      online: qqStatus.online,
      qrPath: repo.getSetting('qq_qr_path', ''),
      qrAt: repo.getSetting('qq_qr_at', ''),
      lastError: qqStatus.lastError,
      icqqInstalled: !!require('icqq'),
    },
    wechat: {
      enabled: wechatgroup.isEnabled(),
      webhook_token_set: !!repo.getSetting('groupchat_webhook_token', ''),
      wecom_configured: !!(repo.getSetting('wecom_callback_token', '') && repo.getSetting('wecom_encoding_aes_key', '')),
      groups: repo.getSetting('wechat_groups', ''),
      require_subject: repo.getSetting('wechatgroup_require_subject', 'true') === 'true',
    },
    note: 'QQ 需 icqq + qq_uin；微信走 webhook 转发或企业微信回调。命中主体+监测词即入库并触发预警。',
  });
});

/** 管理员模拟一条群消息，验证匹配→入库→预警管线是否通畅 */
router.post('/test-ingest', (req, res) => {
  const b = req.body || {};
  const platform = b.platform || 'qqgroup';
  const text = String(b.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text 必填' });
  try {
    const r = groupIngest.ingestGroupMessage({
      platform,
      groupId: b.groupId || 'test-group',
      groupName: b.groupName || '测试群',
      senderName: b.senderName || '测试用户',
      messageId: b.messageId || `test-${Date.now()}`,
      text,
      time: Date.now(),
    }, { requireSubject: b.requireSubject });
    res.json(r);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/debug-match', (req, res) => {
  const text = String(req.query.text || '');
  groupIngest.resetMatchers();
  const matchers = groupIngest.getMatchers();
  const summary = matchers.map(m => ({ id: m.id, name: m.name, subjects: (m.subject || []).length, keywords: (m.keywords || []).length }));
  const r = groupIngest.evaluateText(text, { requireSubject: true });
  res.json({ matcherCount: matchers.length, matchers: summary, text, hits: r });
});

router.post('/qq/start', (_req, res) => {
  const r = qqgroup.startQQMonitor();
  res.json(r);
});

router.post('/qq/stop', (_req, res) => {
  res.json(qqgroup.stopQQMonitor());
});

/** 返回 QQ 登录二维码图片，供设置页展示 */
router.get('/qq/qr', (_req, res) => {
  const p = qqgroup.QR_PATH;
  if (!fs.existsSync(p)) return res.status(404).json({ error: '暂无二维码，请先启动 QQ 监控' });
  res.sendFile(p);
});

module.exports = router;
