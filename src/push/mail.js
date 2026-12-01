'use strict';
/** 邮箱推送：nodemailer SMTP，HTML 富文本预警报告 */
const nodemailer = require('nodemailer');
const { insertPush, getSetting } = require('../store/repo');
const { label } = require('./wecom');

function smtpConfig() {
  return {
    host: getSetting('smtp_host'),
    port: parseInt(getSetting('smtp_port', '465'), 10),
    secure: getSetting('smtp_secure', 'true') === 'true',
    auth: { user: getSetting('smtp_user'), pass: getSetting('smtp_pass') },
  };
}

function createTransport() {
  const c = smtpConfig();
  if (!c.host || !c.auth.user) return null;
  return nodemailer.createTransport(c);
}

const LEVEL_COLOR = { '高': '#D93025', '中': '#E8710A', '低': '#0B5FFF' };

function buildHtml(alerts, title = '舆情预警通报') {
  const rows = alerts.slice(0, 30).map(a => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #E8EAF0;vertical-align:top;width:64px;">
        <span style="display:inline-block;padding:2px 8px;border-radius:4px;background:${LEVEL_COLOR[a.level] || '#0B5FFF'};color:#fff;font-size:12px;">${a.level}级</span>
      </td>
      <td style="padding:10px 12px;border-bottom:1px solid #E8EAF0;">
        <div style="font-size:14px;color:#1A202C;font-weight:600;line-height:1.5;">${esc(a.title)}</div>
        <div style="font-size:12px;color:#6B7280;margin-top:4px;">
          情感：<b style="color:${a.sentiment === 'negative' ? '#D93025' : a.sentiment === 'positive' ? '#0F9D58' : '#6B7280'}">${label(a.sentiment)}</b>
          ｜ 分值：${a.score}
          ${a.reason ? `｜ 命中词：${esc(a.reason)}` : ''}
        </div>
        ${a.url ? `<div style="margin-top:6px;"><a href="${esc(a.url)}" style="color:#0B5FFF;font-size:12px;">查看原文 →</a></div>` : ''}
      </td>
    </tr>`).join('');

  return `<!doctype html><html><body style="margin:0;background:#F5F7FA;font-family:'Microsoft YaHei',Arial,sans-serif;">
  <div style="max-width:680px;margin:24px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.06);">
    <div style="background:#0B5FFF;padding:20px 24px;color:#fff;">
      <div style="font-size:18px;font-weight:700;">${esc(title)}</div>
      <div style="font-size:12px;opacity:.9;margin-top:6px;">触发时间：${new Date().toLocaleString('zh-CN')}　命中 ${alerts.length} 条</div>
    </div>
    <table style="width:100%;border-collapse:collapse;">${rows}</table>
    <div style="padding:16px 24px;font-size:12px;color:#9098A8;border-top:1px solid #E8EAF0;">
      本邮件由「舆情监控系统」自动发送，请勿直接回复。如需调整预警规则，请登录系统预警中心设置。
    </div>
  </div>
</body></html>`;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

async function sendMail({ subject, html, to }) {
  const t = createTransport();
  if (!t) return { ok: false, error: '未配置 SMTP 服务器或发件账号' };
  const list = Array.isArray(to) ? to.filter(Boolean) : String(to || '').split(/[,;，\s]+/).filter(Boolean);
  if (!list.length) return { ok: false, error: '未配置收件人' };
  try {
    const info = await t.sendMail({
      from: getSetting('mail_from') || getSetting('smtp_user'),
      to: list.join(','),
      subject,
      html,
    });
    return { ok: true, messageId: info.messageId, count: list.length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function pushAlerts(alerts, recipients, title) {
  const results = [];
  const html = buildHtml(alerts, title);
  const subject = `【舆情预警】${title}（${alerts.length} 条）`;
  const targets = (recipients || []).filter(r => r.channel === 'email' && r.target);
  if (!targets.length) {
    const def = getSetting('mail_to');
    if (def) targets.push({ name: '默认收件人', channel: 'email', target: def });
  }
  for (const t of targets) {
    const r = await sendMail({ subject, html, to: t.target });
    insertPush({ alert_id: alerts[0] && alerts[0].id, channel: 'email', target: t.target, status: r.ok ? 'success' : 'failed', error: r.error || '' });
    results.push(r);
  }
  return results;
}

module.exports = { sendMail, buildHtml, pushAlerts, createTransport };
