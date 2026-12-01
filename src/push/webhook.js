'use strict';
/** 多渠道 Webhook 推送：飞书 / 钉钉（企业微信见 wecom.js） */
const { insertPush, getSetting } = require('../store/repo');

function label(s) {
  return s === 'negative' ? '负面' : s === 'positive' ? '正面' : '中性';
}

/** 纯文本摘要，适配飞书 text 消息 */
function buildPlain(alerts, title = '舆情预警通报') {
  const lines = [`【${title}】`, `触发时间：${new Date().toLocaleString('zh-CN')}`, `命中条数：${alerts.length} 条`, ''];
  alerts.slice(0, 10).forEach((a, i) => {
    lines.push(`${i + 1}. [${a.level}级] ${a.title}`);
    lines.push(`   情感：${label(a.sentiment)}　分值：${a.score}`);
    if (a.reason) lines.push(`   命中词：${a.reason}`);
    if (a.url) lines.push(`   原文：${a.url}`);
  });
  if (alerts.length > 10) lines.push(`其余 ${alerts.length - 10} 条请登录系统查看`);
  return lines.join('\n');
}

async function sendFeishu(text, webhook) {
  const url = webhook || getSetting('feishu_webhook');
  if (!url) return { ok: false, error: '未配置飞书 Webhook 地址' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msg_type: 'text', content: { text } }),
      signal: AbortSignal.timeout(12000),
    });
    const data = await res.json().catch(() => ({}));
    const code = data.code != null ? data.code : data.StatusCode;
    if (code === 0) return { ok: true };
    return { ok: false, error: `code=${code} ${data.msg || ''}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function sendDingTalk(markdown, webhook, title = '舆情预警') {
  const url = webhook || getSetting('dingtalk_webhook');
  if (!url) return { ok: false, error: '未配置钉钉 Webhook 地址' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { title, text: markdown } }),
      signal: AbortSignal.timeout(12000),
    });
    const data = await res.json().catch(() => ({}));
    if (data.errcode === 0) return { ok: true };
    return { ok: false, error: `errcode=${data.errcode} ${data.errmsg || ''}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** 向已配置的飞书 / 钉钉同时推送预警 */
async function pushAlerts(alerts, title) {
  const results = [];
  const plain = buildPlain(alerts, title);
  const md = `## ${title}\n\n> 触发时间：${new Date().toLocaleString('zh-CN')}\n> 命中条数：**${alerts.length}**\n\n` +
    alerts.slice(0, 10).map((a, i) => `**${i + 1}. [${a.level}级] ${a.title}**\n\n> 情感：${label(a.sentiment)}　分值：${a.score}\n`).join('\n');

  if (getSetting('feishu_webhook')) {
    const r = await sendFeishu(plain);
    insertPush({ alert_id: alerts[0] && alerts[0].id, channel: 'feishu', target: 'feishu_webhook', status: r.ok ? 'success' : 'failed', error: r.error || '' });
    results.push({ channel: 'feishu', ...r });
  }
  if (getSetting('dingtalk_webhook')) {
    const r = await sendDingTalk(md, null, title);
    insertPush({ alert_id: alerts[0] && alerts[0].id, channel: 'dingtalk', target: 'dingtalk_webhook', status: r.ok ? 'success' : 'failed', error: r.error || '' });
    results.push({ channel: 'dingtalk', ...r });
  }
  return results;
}

/** 设置页连通性测试 */
async function testChannel(channel, override) {
  const text = `【舆情监控系统】${channelLabel(channel)}推送连通性测试\n时间：${new Date().toLocaleString('zh-CN')}`;
  if (channel === 'feishu') return sendFeishu(text, override);
  if (channel === 'dingtalk') return sendDingTalk(`### 舆情监控系统\n\n${text}`, override);
  if (channel === 'wecom') {
    const wecom = require('./wecom');
    return wecom.sendWecom(text, override);
  }
  return { ok: false, error: '不支持的推送渠道' };
}

function channelLabel(c) {
  return { feishu: '飞书', dingtalk: '钉钉', wecom: '企业微信' }[c] || c;
}

module.exports = { sendFeishu, sendDingTalk, pushAlerts, testChannel, buildPlain };
