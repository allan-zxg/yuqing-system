'use strict';
/**
 * 微信群聊监控适配器：提供公网 webhook 入口，供外部转发器投递群消息。
 *
 * 两条接入路径：
 *   1) 通用 JSON 转发  POST /api/groupchat/incoming
 *      任何能读取微信消息的工具（WeChatFerry / wechaty / 自己的脚本）将群消息 POST 到这里即可。
 *      可选共享密钥 groupchat_webhook_token 做鉴权。
 *   2) 企业微信接收消息回调  /api/groupchat/wecom
 *      在企业微信管理后台配置「接收消息」回调 URL + Token + EncodingAESKey，
 *      本模块完成签名校验与 AES 解密，自动入库。这是唯一官方允许的微信群消息获取方式。
 *
 * 个人微信 Hook 工具（WeChatFerry 等）需在装有微信 PC 端的机器上运行，存在账号封禁风险，
 * 建议优先使用企业微信路径；若用个人号，请使用小号并遵守平台规则。
 */
const crypto = require('crypto');
const repo = require('../store/repo');
const groupIngest = require('../core/groupIngest');

function isEnabled() {
  return repo.getSetting('wechat_enabled', 'false') === 'true';
}

function safeToken(req) {
  return String((req.body && req.body.token) || req.query.token || '');
}

function incomingHandler(req, res) {
  const body = req.body || {};
  const token = repo.getSetting('groupchat_webhook_token', '');
  if (token && safeToken(req) !== token) {
    return res.status(401).json({ ok: false, error: 'invalid token' });
  }
  try {
    const r = groupIngest.ingestGroupMessage({
      platform: body.platform || body.source || 'wechatgroup',
      groupId: body.groupId || body.group_id,
      groupName: body.groupName || body.group_name,
      senderId: body.senderId || body.sender_id || body.fromUserName,
      senderName: body.senderName || body.sender_name || body.fromUser,
      messageId: body.messageId || body.message_id || body.msgId,
      text: body.text || body.message || body.content,
      time: body.time || body.timestamp,
    });
    res.json({ ok: true, ...r });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
}

/* ---------------- 企业微信回调：签名校验 + AES 解密 ---------------- */

function wecomSign(token, timestamp, nonce, encrypt) {
  const s = [token, timestamp, nonce, encrypt].filter(v => v != null && v !== '').sort().join('');
  return crypto.createHash('sha1').update(s).digest('hex');
}

function wecomDecrypt(encodingAesKey, encrypt) {
  const key = Buffer.from(encodingAesKey + '=', 'base64');
  if (key.length !== 32) throw new Error('EncodingAESKey 长度应为 43 个字符');
  const iv = key.slice(0, 16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(false);
  let dec = Buffer.concat([decipher.update(Buffer.from(encrypt, 'base64')), decipher.final()]);
  // 去 PKCS7 padding
  const pad = dec[dec.length - 1];
  if (pad > 0 && pad <= 16) dec = dec.slice(0, dec.length - pad);
  // 结构：16 字节随机串 + 4 字节网络序消息长度 + 消息明文 + CorpID
  const contentLen = dec.readUInt32BE(16);
  const content = dec.slice(20, 20 + contentLen).toString('utf8');
  const corpId = dec.slice(20 + contentLen).toString('utf8');
  return { content, corpId };
}

function xmlTag(xml, tag) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, '$1').trim() : '';
}

function wecomVerifyHandler(req, res) {
  const token = repo.getSetting('wecom_callback_token', '');
  const aesKey = repo.getSetting('wecom_encoding_aes_key', '');
  const corpId = repo.getSetting('wecom_corp_id', '');
  const { msg_signature, timestamp, nonce, echostr } = req.query;
  if (!token || !aesKey) return res.status(500).send('未配置 wecom_callback_token / wecom_encoding_aes_key');
  const expected = wecomSign(token, timestamp, nonce, echostr);
  if (msg_signature !== expected) return res.status(403).send('signature mismatch');
  try {
    const { content, corpId: got } = wecomDecrypt(aesKey, echostr);
    if (corpId && got !== corpId) return res.status(403).send('corpid mismatch');
    res.send(content);
  } catch (e) {
    res.status(500).send('decrypt error: ' + e.message);
  }
}

function wecomMessageHandler(req, res) {
  const token = repo.getSetting('wecom_callback_token', '');
  const aesKey = repo.getSetting('wecom_encoding_aes_key', '');
  const corpId = repo.getSetting('wecom_corp_id', '');
  const { msg_signature, timestamp, nonce } = req.query;
  const raw = typeof req.body === 'string' ? req.body : (req.body && req.body.toString ? req.body.toString() : '');
  const encrypt = xmlTag(raw, 'Encrypt');
  if (!token || !aesKey || !encrypt) return res.status(400).send('bad request');
  if (msg_signature !== wecomSign(token, timestamp, nonce, encrypt)) return res.status(403).send('signature mismatch');
  try {
    const { content, corpId: got } = wecomDecrypt(aesKey, encrypt);
    if (corpId && got !== corpId) return res.status(403).send('corpid mismatch');
    const msgType = xmlTag(content, 'MsgType');
    const fromUser = xmlTag(content, 'FromUserName');
    const chatId = xmlTag(content, 'ChatId');
    const text = msgType === 'text' ? xmlTag(content, 'Content') : `[${msgType}]`;
    const r = groupIngest.ingestGroupMessage({
      platform: 'wechatgroup',
      groupId: chatId,
      groupName: chatId ? `企业微信群(${chatId})` : '',
      senderName: fromUser,
      messageId: xmlTag(content, 'MsgId') || `${chatId}-${Date.now()}`,
      text,
      time: Date.now(),
    });
    res.json({ ok: true, ...r });
  } catch (e) {
    res.status(500).send('decrypt error: ' + e.message);
  }
}

/** 在 Express app 上挂载公开的群聊 webhook 路由（应在鉴权中间件之前挂载） */
function mountWebhook(app) {
  app.get('/api/groupchat/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));
  app.post('/api/groupchat/incoming', incomingHandler);
  app.get('/api/groupchat/wecom', wecomVerifyHandler);
  app.post('/api/groupchat/wecom', wecomMessageHandler);
}

module.exports = {
  isEnabled,
  mountWebhook,
  ingestGroupMessage: groupIngest.ingestGroupMessage,
  wecomSign,
  wecomDecrypt,
};
