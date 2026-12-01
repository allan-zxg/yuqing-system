'use strict';
/** 企业微信群机器人推送：markdown 卡片 */
const { insertPush, getSetting } = require('../store/repo');

const COLOR = { '高': 'warning', '中': 'comment', '低': 'info' };

async function sendWecom(markdown, webhook) {
  const url = webhook || getSetting('wecom_webhook');
  if (!url) return { ok: false, error: '未配置企业微信 Webhook 地址' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { content: markdown } }),
      signal: AbortSignal.timeout(12000),
    });
    const data = await res.json().catch(() => ({}));
    if (data.errcode === 0) return { ok: true };
    return { ok: false, error: `errcode=${data.errcode} ${data.errmsg || ''}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** 构造企业微信告警卡片（聚合多条） */
function buildAlertMarkdown(alerts, title = '舆情预警通报') {
  const lines = [`## <font color="${COLOR['高'] || 'warning'}">${title}</font>`,
  `> 触发时间：${new Date().toLocaleString('zh-CN')}`, `> 命中条数：**${alerts.length}** 条`, ''];
  alerts.slice(0, 10).forEach((a, i) => {
    lines.push(`**${i + 1}. [${a.level}级] ${a.title}**`);
    lines.push(`> 情感倾向：${label(a.sentiment)}　分值：${a.score}`);
    if (a.reason) lines.push(`> 命中词：${a.reason}`);
    if (a.url) lines.push(`> [查看原文](${a.url})`);
    lines.push('');
  });
  if (alerts.length > 10) lines.push(`> 其余 ${alerts.length - 10} 条请登录系统查看`);
  return lines.join('\n');
}

function label(s) {
  return s === 'negative' ? '负面' : s === 'positive' ? '正面' : '中性';
}

async function pushAlerts(alerts, recipients, title) {
  const results = [];
  const md = buildAlertMarkdown(alerts, title);
  const targets = (recipients || []).filter(r => r.channel === 'wecom' && r.target);
  if (!targets.length) {
    const def = getSetting('wecom_webhook');
    if (def) targets.push({ name: '默认群机器人', channel: 'wecom', target: def });
  }
  for (const t of targets) {
    const r = await sendWecom(md, t.target);
    insertPush({ alert_id: alerts[0] && alerts[0].id, channel: 'wecom', target: t.target, status: r.ok ? 'success' : 'failed', error: r.error || '' });
    results.push(r);
  }
  return results;
}

module.exports = { sendWecom, buildAlertMarkdown, pushAlerts, label };
