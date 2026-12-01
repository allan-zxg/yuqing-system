'use strict';
/**
 * QQ 群聊监控适配器（基于纯 JS 的 icqq 协议实现，无需下载二进制）。
 *
 * 运行前提（需用户提供）：
 *   1. npm install icqq（已随本项目安装）
 *   2. 设置 qq_uin（QQ 号）；可选 qq_password（密码登录）或留空走扫码登录
 *   3. 设置 qq_groups（逗号分隔群号，留空则监控已加入的所有群）
 *   4. qq_require_subject=true 时要求消息文本含学校主体别名；false 视为学校专属群
 *
 * 安全说明：扫码/密码登录使用的是用户本人 QQ 号，仅读取群消息文本，不主动发消息。
 * 腾讯对协议登录有风控，建议用小号，避免主力号被限制。
 */
const path = require('path');
const fs = require('fs');
const repo = require('../store/repo');
const groupIngest = require('../core/groupIngest');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const QR_PATH = path.join(DATA_DIR, 'qq-qrcode.png');

let bot = null;
let status = { running: false, online: false, uin: '', groups: 0, lastError: '', qrPath: '', qrAt: '' };

function loadIcqq() {
  try {
    // eslint-disable-next-line global-require
    return require('icqq');
  } catch (e) {
    return null;
  }
}

function isEnabled() {
  if (repo.getSetting('qq_enabled', 'false') !== 'true') return false;
  if (!loadIcqq()) return false;
  return !!repo.getSetting('qq_uin', '');
}

function saveQr(buffer) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(QR_PATH, buffer);
    status.qrPath = QR_PATH;
    status.qrAt = new Date().toISOString();
    repo.setSetting('qq_qr_path', QR_PATH);
    repo.setSetting('qq_qr_at', status.qrAt);
    console.log(`[QQ监控] 请用手机 QQ 扫码登录：${QR_PATH}`);
  } catch (e) {
    console.error('[QQ监控] 保存二维码失败:', e.message);
  }
}

function buildMessageText(event) {
  // icqq 的 raw_message 已将图片/表情等转义为文本，提取纯文本部分
  const raw = String(event.raw_message || '');
  return raw.replace(/\[CQ:[^\]]+\]/g, ' ').replace(/\s+/g, ' ').trim();
}

function startQQMonitor() {
  if (status.running) return { ok: true, status };
  const icqq = loadIcqq();
  if (!icqq) {
    status.lastError = '未安装 icqq 依赖，请执行 npm install icqq';
    return { ok: false, status, error: status.lastError };
  }
  const uin = repo.getSetting('qq_uin', '');
  if (!uin) {
    status.lastError = '未配置 qq_uin（QQ 号）';
    return { ok: false, status, error: status.lastError };
  }

  const password = repo.getSetting('qq_password', '');
  const platform = parseInt(repo.getSetting('qq_platform', '5'), 10) || 5;

  try {
    bot = icqq.createClient(Number(uin) || uin, { platform, log_level: 'warn' });
  } catch (e) {
    status.lastError = `创建客户端失败: ${e.message}`;
    return { ok: false, status, error: status.lastError };
  }

  bot.on('system.login.qrcode', (event) => {
    if (event && event.image) saveQr(event.image);
    // 扫码确认后再次调用 login 完成登录（icqq 扫码流要求）
    try { bot.login(); } catch (_) { /* 已在登录中 */ }
  });
  bot.on('system.login.error', (event) => {
    status.lastError = `登录错误 ${event && event.code}: ${event && event.message}`;
    console.error('[QQ监控]', status.lastError);
  });
  bot.on('system.online', () => {
    status.online = true;
    status.lastError = '';
    repo.setSetting('qq_online', 'true');
    console.log('[QQ监控] 已上线，开始监听群消息');
  });
  bot.on('system.offline', () => {
    status.online = false;
    repo.setSetting('qq_online', 'false');
    console.log('[QQ监控] 已离线');
  });

  bot.on('message.group', (event) => {
    const text = buildMessageText(event);
    if (!text) return;
    try {
      const r = groupIngest.ingestGroupMessage({
        platform: 'qqgroup',
        groupId: String(event.group_id || ''),
        groupName: event.group_name || '',
        senderId: String((event.sender && event.sender.user_id) || ''),
        senderName: (event.sender && event.sender.nickname) || '',
        messageId: String(event.message_id || ''),
        text,
        time: event.time ? event.time * 1000 : Date.now(),
      });
      if (r.inserted) {
        console.log(`[QQ监控] 入库 ${r.match_level}/${r.level} 群${event.group_id}: ${text.slice(0, 30)}`);
      }
    } catch (e) {
      console.error('[QQ监控] 处理消息失败:', e.message);
    }
  });

  status.running = true;
  status.uin = String(uin);
  try {
    bot.login(password || undefined);
  } catch (e) {
    status.lastError = `登录调用失败: ${e.message}`;
  }
  console.log(`[QQ监控] 已启动（QQ ${uin}，${password ? '密码登录' : '扫码登录'}）`);
  return { ok: true, status };
}

function stopQQMonitor() {
  if (bot) {
    try { bot.logout(); } catch (_) { /* noop */ }
    bot = null;
  }
  status.running = false;
  status.online = false;
  return { ok: true, status };
}

module.exports = {
  isEnabled,
  startQQMonitor,
  stopQQMonitor,
  ingestGroupMessage: groupIngest.ingestGroupMessage,
  getStatus: () => status,
  QR_PATH,
};
