'use strict';
/**
 * 严重舆情提醒：扫描未通知的 critical 内容，通过邮件 / 短信 / 企业微信通知管理员。
 * 至少一个渠道发送成功才标记为已通知；未配置渠道时保留待通知状态。
 */
const repo = require('../store/repo');
const mail = require('../push/mail');
const sms = require('../push/sms');
const wecom = require('../push/wecom');

function isEnabled() {
  return repo.getSetting('severity_alert_enabled', 'true') !== 'false';
}

function channelConfig() {
  const smtpHost = repo.getSetting('smtp_host');
  const smtpUser = repo.getSetting('smtp_user');
  const mailTo = repo.getSetting('mail_to') || smtpUser;
  return {
    email: !!(smtpHost && smtpUser && mailTo),
    sms: !!(repo.getSetting('sms_webhook') && repo.getSetting('sms_to')),
    wecom: !!repo.getSetting('wecom_webhook'),
    mailTo,
    smsTo: repo.getSetting('sms_to'),
  };
}

function toAlert(item) {
  const reason = item.severity_reason || '';
  const title = item.title || String(item.content || '').slice(0, 60) || `舆情内容 #${item.id}`;
  return {
    id: item.id,
    level: '高',
    title: `【严重】${title}`,
    url: item.post_url || '',
    sentiment: item.sentiment || 'neutral',
    score: item.severity_score || 0,
    reason,
  };
}

async function notifySevere({ limit = 20 } = {}) {
  if (!isEnabled()) return { count: 0, skipped: '严重舆情提醒已关闭' };

  const items = repo.listUnnotifiedSevere(limit);
  if (!items.length) return { count: 0 };

  const cfg = channelConfig();
  const configured = cfg.email || cfg.sms || cfg.wecom;
  if (!configured) {
    return { count: items.length, skipped: '未配置邮件/SMS/企业微信渠道', channels: cfg };
  }

  const alerts = items.map(toAlert);
  const docs = items.map(it => ({
    level: '严重',
    title: it.title || String(it.content || '').slice(0, 60),
    platform: it.platform,
    sentiment: it.sentiment,
    score: it.severity_score,
    reason: it.severity_reason,
    url: it.post_url,
  }));

  const jobs = [];
  if (cfg.email) {
    jobs.push(mail.pushAlerts(alerts, [{ channel: 'email', target: cfg.mailTo }], '严重舆情预警')
      .then(rs => ({ channel: 'email', ok: rs.some(r => r.ok), results: rs })));
  }
  if (cfg.sms) {
    jobs.push(sms.pushSevere(docs).then(r => ({ channel: 'sms', ok: r.ok, error: r.error })));
  }
  if (cfg.wecom) {
    jobs.push(wecom.pushAlerts(alerts, [], '严重舆情预警')
      .then(rs => ({ channel: 'wecom', ok: rs.some(r => r.ok), results: rs })));
  }

  const channelResults = await Promise.all(jobs);
  const anyOk = channelResults.some(r => r.ok);
  if (anyOk) repo.markSeverityNotified(items.map(it => it.id));

  return {
    count: items.length,
    notified: anyOk,
    ids: items.map(it => it.id),
    channels: channelResults.map(r => ({ channel: r.channel, ok: r.ok })),
    skipped: anyOk ? undefined : '所有渠道发送失败',
  };
}

module.exports = { notifySevere, channelConfig, isEnabled };
