'use strict';
/** 多平台舆情内容 API */
const express = require('express');
const repo = require('../store/repo');
const match = require('../core/match');
const sentiment = require('../core/sentiment');
const severity = require('../core/severity');
const severityAlert = require('../jobs/severityAlert');

const router = express.Router();

const PLATFORMS = ['weibo', 'douyin', 'xiaohongshu', 'bilibili', 'zhihu', 'toutiao', 'wechat'];

function withSeverityLabel(item) {
  return { ...item, severity_label: severity.label(item.severity) };
}

/** 列表查询：支持平台/情感/等级/关键词/定位/时间范围筛选，默认本校关键词与抖音小红书优先 */
router.get('/', (req, res) => {
  const q = req.query || {};
  const limit = Math.min(200, parseInt(q.limit || '50', 10) || 50);
  const offset = Math.max(0, parseInt(q.offset || '0', 10) || 0);
  const platforms = String(q.platforms || '').split(',').map(s => s.trim()).filter(Boolean);
  const filters = {
    platform: q.platform, platforms, sentiment: q.sentiment, severity: q.severity, keyword: q.keyword,
    location: q.location, since: q.since, until: q.until,
  };
  const items = repo.listPlatformContents({
    ...filters,
    lat: q.lat ? parseFloat(q.lat) : null,
    lng: q.lng ? parseFloat(q.lng) : null,
    radiusKm: q.radiusKm ? parseFloat(q.radiusKm) : null,
    sort: q.sort === 'time' ? 'time' : 'priority',
    limit, offset,
  }).map(withSeverityLabel);
  const total = repo.countPlatformContents(filters);
  res.json({ items, total, limit, offset, platforms: PLATFORMS });
});

/** 总览统计 */
router.get('/overview', (req, res) => {
  const q = req.query || {};
  const platforms = String(q.platforms || '').split(',').map(s => s.trim()).filter(Boolean);
  res.json(repo.platformOverview(q.since, platforms));
});

/** 精确关键词匹配筛选（整体包含式，如"江西软件职业技术大学"必须同时包含所有词） */
router.get('/search-precise', (req, res) => {
  const { keyword, platform, sentiment, since, limit = 50 } = req.query || {};
  if (!keyword) return res.status(400).json({ error: '请提供关键词' });

  // 构造一个临时 matcher：主体词就是关键词本身（精确包含）
  const tempScheme = { id: 0, name: '精准搜索', subject: [keyword], groups: [], excludes: [] };
  const matcher = match.compile(tempScheme);

  const rawItems = repo.listPlatformContents({ platform, sentiment, since, limit: 500 });
  const hitItems = rawItems.filter(item => {
    const text = `${item.title || ''} ${item.content || ''}`;
    return match.matchText(matcher, text).matched;
  }).slice(0, parseInt(limit, 10) || 50);

  res.json({ items: hitItems.map(withSeverityLabel), total: hitItems.length, keyword, rule: '整体包含式匹配' });
});

/** 按定位筛选：定位在某地点附近但没带关键词的内容 */
router.get('/by-location', (req, res) => {
  const { location, lat, lng, radiusKm = 5, excludeKeyword, limit = 50 } = req.query || {};
  if (!location && !lat) return res.status(400).json({ error: '请提供定位名称或经纬度' });

  const items = repo.listPlatformContents({
    location,
    lat: lat ? parseFloat(lat) : null,
    lng: lng ? parseFloat(lng) : null,
    radiusKm: parseFloat(radiusKm),
    limit: parseInt(limit, 10) || 50,
  });

  // 有经纬度时做精确距离过滤（bounding box 粗筛之后，按球面距离收敛到半径内）
  let scoped = items;
  if (lat && lng) {
    const R = 6371;
    const toRad = d => (d * Math.PI) / 180;
    const cLat = parseFloat(lat), cLng = parseFloat(lng), rKm = parseFloat(radiusKm);
    scoped = items
      .filter(it => it.latitude != null && it.longitude != null)
      .map(it => {
        const dLat = toRad(it.latitude - cLat);
        const dLng = toRad(it.longitude - cLng);
        const a = Math.sin(dLat / 2) ** 2
          + Math.cos(toRad(cLat)) * Math.cos(toRad(it.latitude)) * Math.sin(dLng / 2) ** 2;
        const distanceKm = Number((2 * R * Math.asin(Math.sqrt(a))).toFixed(2));
        return { ...it, distanceKm };
      })
      .filter(it => it.distanceKm <= rKm)
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }

  // 如果要排除特定关键词（定位内容但没带关键词）
  let filtered = scoped;
  if (excludeKeyword) {
    const tempScheme = { id: 0, name: '排除', subject: [excludeKeyword], groups: [], excludes: [] };
    const matcher = match.compile(tempScheme);
    filtered = scoped.filter(item => {
      const text = `${item.title || ''} ${item.content || ''}`;
      return !match.matchText(matcher, text).matched;
    });
  }

  res.json({ items: filtered.map(withSeverityLabel), total: filtered.length, radiusKm: lat && lng ? parseFloat(radiusKm) : null });
});

/** 详情 */
router.get('/:id', (req, res) => {
  const item = repo.getPlatformContent(Number(req.params.id));
  if (!item) return res.status(404).json({ error: '不存在' });
  res.json(withSeverityLabel(item));
});

/** 手动录入多平台内容（用于演示/兜底） */
router.post('/', (req, res) => {
  const body = req.body || {};
  if (!body.platform || !['weibo', 'douyin', 'xiaohongshu', 'bilibili', 'zhihu', 'toutiao', 'wechat'].includes(body.platform)) {
    return res.status(400).json({ error: 'platform 须为有效平台' });
  }
  if (!String(body.title || body.content || '').trim()) {
    return res.status(400).json({ error: '标题或内容至少填写一项' });
  }

  const text = `${body.title || ''} ${body.content || ''}`;
  const sent = sentiment.analyze(text);
  const matchers = repo.listEnabledSchemes().map(s => match.compile(s)).filter(Boolean);
  const matched = match.matchAll(matchers, text);
  const violations = [];
  if (sent.violations && sent.violations.length) violations.push(...sent.violations.map(v => `${v.type}:${v.word}`));
  if (sent.sensitive) violations.push('敏感词:' + (sent.sensitiveWords || []).join('/'));
  const violationText = [...new Set(violations)].join(',');
  const sev = severity.classify({
    text, sentiment: sent.sentiment, sensitive: sent.sensitive,
    violation: violationText, interaction: body.interaction, platform: body.platform,
  });

  const inserted = repo.insertPlatformContent({
    ...body,
    sentiment: sent.sentiment, score: sent.score,
    sensitive: sent.sensitive,
    violation: violationText,
    matched_schemes: matched.map(m => String(m.schemeId)),
    severity: sev.level,
    severity_score: sev.score,
    severity_reason: sev.reasons.join('、'),
  });

  res.json({
    ok: true, inserted, matched: matched.length, sentiment: sent.sentiment,
    severity: sev.level, severity_label: sev.label, severity_score: sev.score,
  });

  // 严重舆情立即触发一次通知（未配置渠道时保留待通知状态，由调度器继续重试）
  if (sev.level === 'critical') {
    severityAlert.notifySevere({ limit: 5 }).catch(() => {});
  }
});

/** 标记为已删除 */
router.post('/:id/mark-deleted', (req, res) => {
  repo.markPlatformContentDeleted(Number(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
