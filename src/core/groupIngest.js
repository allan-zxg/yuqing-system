'use strict';
/**
 * 群聊舆情入库与预警的共享管线（QQ 群 / 微信群共用）。
 *
 * 设计：
 * - 纯函数 ingestGroupMessage(msg)：不依赖长连接，可被 QQ 事件回调、微信群转发 webhook、
 *   或测试用例直接调用。命中「学校主体 + 监测词」即落库。
 * - 对“学校专属群”（require_subject=false）：群本身即为主体语境，单独命中监测词也纳入研判。
 * - 同时写入 articles（主列表 / 规则评估 evaluate）与 platform_contents（severity 立即预警），
 *   两套既有预警管道（evaluate + severityAlert）自动覆盖，无需新增推送逻辑。
 * - 去重：以 平台|群ID|消息ID|文本 做哈希，重复消息幂等忽略。
 */
const repo = require('../store/repo');
const match = require('./match');
const sentiment = require('./sentiment');
const severity = require('./severity');

const PLATFORM_META = {
  qqgroup: { label: 'QQ群', media: '群聊', weight: 5 },
  wechatgroup: { label: '微信群', media: '群聊', weight: 5 },
};

let _matchers = null;
let _matchersAt = 0;
const CACHE_TTL = 60 * 1000;

function getMatchers() {
  if (!_matchers || Date.now() - _matchersAt > CACHE_TTL) {
    _matchers = repo.listEnabledSchemes()
      .map(s => { try { return match.compile(s); } catch { return null; } })
      .filter(Boolean);
    _matchersAt = Date.now();
  }
  return _matchers;
}
function resetMatchers() { _matchers = null; _matchersAt = 0; }

function normalizePlatform(p) {
  const k = String(p || '').toLowerCase();
  if (k === 'wechat' || k === 'wechatgroup' || k === 'wx' || k === '微信群') return 'wechatgroup';
  if (k === 'qq' || k === 'qqgroup' || k === 'QQ群') return 'qqgroup';
  return PLATFORM_META[p] ? p : 'qqgroup';
}

function parseList(v) {
  if (Array.isArray(v)) return v.map(s => String(s).trim()).filter(Boolean);
  return String(v == null ? '' : v).split(/[,，;；\s]+/).map(s => s.trim()).filter(Boolean);
}

function isGroupMonitored(groupId, settingKey) {
  const configured = parseList(repo.getSetting(settingKey, ''));
  if (!configured.length) return true; // 未指定 → 监控所有群
  return configured.includes(String(groupId));
}

/**
 * 对文本执行方案匹配，返回命中列表（兼容 requireSubject 语义）。
 */
function evaluateText(text, { requireSubject = true } = {}) {
  const out = [];
  for (const m of getMatchers()) {
    const r = match.matchText(m, text);
    let ok = false, level = 'none';
    if (r.matched) {
      ok = true; level = 'strict';
    } else if (requireSubject) {
      if (r.looseMatched) { ok = true; level = 'loose'; } // 仅主体命中 → 待研判
    } else {
      // 学校专属群：监测词单独命中即纳入（主体由群语境隐含）
      if (r.keywordHits && r.keywordHits.length > 0) {
        ok = true; level = r.subjectHits && r.subjectHits.length ? 'strict' : 'loose';
      } else if (r.looseMatched) {
        ok = true; level = 'loose';
      }
    }
    if (ok) out.push({ schemeId: m.id, schemeName: m.name, level, hits: r.hits, subjectHits: r.subjectHits, keywordHits: r.keywordHits });
  }
  return out;
}

function msgHash(platform, groupId, messageId, text) {
  return require('crypto').createHash('sha1')
    .update(`${platform}|${groupId || ''}|${messageId || ''}|${text}`).digest('hex');
}

/**
 * 处理一条群聊消息。
 * @param {object} msg { platform, groupId, groupName, senderId, senderName, messageId, text, time }
 * @param {object} [opts] { requireSubject }
 * @returns {object} { inserted, matched, level, schemes, articleId, reason }
 */
function ingestGroupMessage(msg, opts = {}) {
  const platform = normalizePlatform(msg.platform);
  const meta = PLATFORM_META[platform] || PLATFORM_META.qqgroup;
  const text = String(msg.text || msg.message || '').replace(/\s+/g, ' ').trim();
  if (!text) return { inserted: false, matched: false, reason: 'empty_text' };

  const groupId = String(msg.groupId || msg.group_id || '');
  const monitoredKey = platform === 'wechatgroup' ? 'wechat_groups' : 'qq_groups';
  if (!isGroupMonitored(groupId, monitoredKey)) {
    return { inserted: false, matched: false, reason: 'group_not_monitored' };
  }

  const requireSubject = opts.requireSubject !== undefined
    ? !!opts.requireSubject
    : repo.getSetting(`${platform}_require_subject`, 'true') === 'true';

  const hits = evaluateText(text, { requireSubject });
  if (!hits.length) return { inserted: false, matched: false, reason: 'no_match' };

  const schemeIds = [...new Set(hits.map(h => String(h.schemeId)))];
  const loose = !hits.some(h => h.level === 'strict');
  const allHits = [...new Set(hits.flatMap(h => h.hits || []))];
  const sent = sentiment.analyze(text);
  const sev = severity.classify({ text, sentiment: sent.sentiment, sensitive: sent.sensitive, platform });

  const messageId = String(msg.messageId || msg.message_id || `${groupId}-${Date.now()}`);
  const senderName = String(msg.senderName || msg.sender_name || msg.nickname || '匿名');
  const groupName = String(msg.groupName || msg.group_name || '');
  const sourceLabel = groupName ? `${meta.label}·${groupName}` : meta.label;
  const title = text.slice(0, 120);
  const syntheticUrl = `${platform}://${groupId || 'group'}/${messageId}`;
  const publishedAt = msg.time ? new Date(msg.time).toISOString() : new Date().toISOString();
  const hash = msgHash(platform, groupId, messageId, text);

  // 1) 写入 articles（主列表 + 规则评估 evaluate）
  const articleOk = repo.insertArticle({
    hash,
    title,
    url: syntheticUrl,
    source_name: sourceLabel,
    source_id: groupId || null,
    media_type: meta.media,
    author: senderName,
    summary: `[${meta.label}${groupName ? '·' + groupName : ''}] ${text}`.slice(0, 800),
    content: text.slice(0, 4000),
    published_at: publishedAt,
    matched_schemes: schemeIds,
    sentiment: sent.sentiment,
    score: sent.score,
    hits: allHits,
    sensitive: sent.sensitive,
    match_level: loose ? 'loose' : 'strict',
    collector: platform,
  });

  // 2) 写入 platform_contents（severity 立即预警管道）
  repo.insertPlatformContent({
    platform,
    post_id: messageId,
    post_url: syntheticUrl,
    author_name: senderName,
    author_id: String(msg.senderId || msg.sender_id || ''),
    title,
    content: text.slice(0, 4000),
    media_type: meta.media,
    interaction: { group: groupName, group_id: groupId },
    location_name: groupName,
    published_at: publishedAt,
    sentiment: sent.sentiment,
    score: sent.score,
    sensitive: sent.sensitive,
    violation: '',
    matched_schemes: schemeIds,
    severity: sev.level,
    severity_score: sev.score,
    severity_reason: sev.reasons.join('、'),
    severity_notified: 0,
    hash,
    deleted: 0,
  });

  return {
    inserted: articleOk,
    matched: true,
    level: sev.level,
    severityScore: sev.score,
    match_level: loose ? 'loose' : 'strict',
    schemes: schemeIds,
    hits: allHits,
    sentiment: sent.sentiment,
    articleId: articleOk ? repo.getArticleIdByHash(hash) : null,
    reason: sev.reasons.join('、'),
  };
}

module.exports = {
  PLATFORM_META,
  normalizePlatform,
  evaluateText,
  ingestGroupMessage,
  resetMatchers,
  getMatchers,
  isGroupMonitored,
};
