'use strict';
/** 热点雷达 API：多平台热榜快照、关键词命中、24h 热度趋势 */
const express = require('express');
const repo = require('../store/repo');
const hot = require('../core/hot');

const router = express.Router();

async function ensureSnapshot() {
  if (!repo.latestHotSnapshot()) await hot.refreshHotTopics();
}

/** 最新热榜：支持平台、关键词筛选 */
router.get('/', async (req, res) => {
  try {
    await ensureSnapshot();
  } catch (err) {
    return res.status(500).json({ error: `热榜快照生成失败: ${err.message}` });
  }
  const { platform, keyword } = req.query || {};
  const snapshotAt = repo.latestHotSnapshot();
  const items = repo.listHotTopics({ snapshotAt, platform, keyword, limit: 300 })
    .map(it => ({ ...it, platformName: hot.PLATFORM_NAMES[it.platform] || it.platform }));
  const stats = repo.hotPlatformStats(snapshotAt);
  const all = repo.listHotTopics({ snapshotAt, limit: 1000 });

  const schemeHits = {};
  const keywordHits = {};
  for (const it of all) {
    for (const s of it.matched_schemes) schemeHits[s] = (schemeHits[s] || 0) + 1;
    for (const k of it.keyword_hits) keywordHits[k] = (keywordHits[k] || 0) + 1;
  }

  const nameMap = hot.PLATFORM_NAMES;
  const status = hot.sourceStatus();
  const liveCount = all.filter(x => x.source === 'live').length;
  const demoCount = all.filter(x => x.source === 'demo').length;
  const localCount = all.filter(x => x.source === 'local').length;

  res.json({
    snapshotAt,
    total: all.length,
    filtered: items.length,
    items,
    source: liveCount > 0 ? (demoCount > 0 ? 'mixed' : 'live') : (demoCount > 0 ? 'demo' : 'local'),
    liveCount,
    demoCount,
    localCount,
    sources: (status && status.sources) || [],
    platforms: hot.platformMeta().map(p => {
      const s = stats.find(x => x.platform === p.key) || {};
      const live = s.live || 0;
      const demo = s.demo || 0;
      return {
        ...p, name: nameMap[p.key] || p.name,
        count: s.count || 0, heat: s.heat || 0, fresh: s.fresh || 0,
        live, demo, local: s.local || 0,
        source: s.count ? (live > 0 ? (demo > 0 ? 'mixed' : 'live') : demo > 0 ? 'demo' : 'local') : 'off',
      };
    }),
    schemeHits: Object.entries(schemeHits).sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([name, count]) => ({ name, count })),
    keywordHits: Object.entries(keywordHits).sort((a, b) => b[1] - a[1]).slice(0, 16)
      .map(([name, count]) => ({ name, count })),
    trend: repo.hotTrend({ hours: 24, platform: platform || undefined }),
  });
});

/** 24h 热度趋势（可按平台） */
router.get('/trend', async (req, res) => {
  try {
    await ensureSnapshot();
  } catch (err) {
    return res.status(500).json({ error: `热榜快照生成失败: ${err.message}` });
  }
  const hours = Math.min(168, parseInt((req.query || {}).hours || '24', 10) || 24);
  res.json({ trend: repo.hotTrend({ hours, platform: req.query.platform || undefined }) });
});

/** 手动刷新快照 */
router.post('/refresh', async (req, res) => {
  try {
    const result = await hot.refreshHotTopics();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: `刷新失败: ${err.message}` });
  }
});

/** 平台元数据 */
router.get('/platforms', (req, res) => res.json({ platforms: hot.platformMeta() }));

module.exports = router;
