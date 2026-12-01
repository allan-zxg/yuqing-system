'use strict';
/**
 * 短信推送：通用 HTTP 网关。
 * 约定：POST JSON { to, content }，可选 Authorization: Bearer <token>。
 * 若使用阿里云/腾讯云等厂商网关，可在网关侧做一层转发适配。
 */
const { insertPush, getSetting } = require('../store/repo');

function truncate(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

async function sendSms(content, to, webhook, token) {
  const url = webhook || getSetting('sms_webhook');
  const phone = to || getSetting('sms_to');
  if (!url) return { ok: false, error: '未配置短信网关地址' };
  if (!phone) return { ok: false, error: '未配置接收手机号' };

  const headers = { 'Content-Type': 'application/json' };
  const auth = token || getSetting('sms_token');
  if (auth) headers.Authorization = `Bearer ${auth}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to: phone, content: truncate(content, 280) }),
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text().catch(() => '');
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { /* 非 JSON 响应按 HTTP 状态判断 */ }
    const explicitFail = data.success === false || data.ok === false || (data.code != null && ![0, 200, '0', '200'].includes(data.code));
    if (res.ok && !explicitFail) return { ok: true, response: text.slice(0, 200) };
    return { ok: false, error: `HTTP ${res.status} ${data.message || data.msg || text}`.slice(0, 200) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** 将严重舆情聚合为一条短信发送 */
async function pushSevere(items) {
  if (!items || !items.length) return { results: [] };
  const first = items[0];
  const lines = items.slice(0, 3).map((it, i) => {
    const title = truncate(it.title || it.content, 40);
    return `${i + 1}.【${it.platform}】${title}`;
  });
  const content = `【严重舆情】发现 ${items.length} 条严重舆情：${lines.join('；')}。请登录舆情系统处置。`;
  const r = await sendSms(content);
  insertPush({
    alert_id: null, channel: 'sms', target: getSetting('sms_to') || '',
    status: r.ok ? 'success' : 'failed', error: r.error || '',
  });
  return r;
}

module.exports = { sendSms, pushSevere, truncate };
