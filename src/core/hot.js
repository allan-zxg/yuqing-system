'use strict';
/**
 * 热点雷达：聚合真实平台热榜快照，命中监测方案关键词。
 * 数据来源见 hotSources（微博/抖音/B站/知乎/头条/百度公开榜单）。
 * 单个平台抓取失败时回退该平台演示数据，并以 source 字段标记 live/demo，避免静默假数据。
 */
const repo = require('../store/repo');
const match = require('./match');
const hotSources = require('./hotSources');

const PLATFORMS = [
  { key: 'weibo', name: '微博', ico: '微' },
  { key: 'douyin', name: '抖音', ico: '抖' },
  { key: 'bilibili', name: 'B站', ico: 'B' },
  { key: 'zhihu', name: '知乎', ico: '知' },
  { key: 'toutiao', name: '今日头条', ico: '头' },
  { key: 'baidu', name: '百度', ico: '百' },
];

/* 保留本地采集内容涉及但无公开热榜的平台名称，用于展示兜底 */
const PLATFORM_NAMES = {
  weibo: '微博', douyin: '抖音', bilibili: 'B站', zhihu: '知乎',
  toutiao: '今日头条', baidu: '百度', xiaohongshu: '小红书', wechat: '微信',
};
const HOT_PLATFORM_KEYS = new Set(PLATFORMS.map(p => p.key));

/* 演示兜底：真实接口不可用时按平台回退，前端会标注「演示」 */
const SEED = {
  weibo: [
    ['高校AI助教进课堂引热议', 1432000],
    ['多地高校调整寒假放假时间', 1204000],
    ['大学生就业见习补贴政策更新', 815000],
    ['江西软件职业技术大学2026年招生简章发布', 986000],
    ['校园食堂推出深夜自习套餐', 391000],
  ],
  douyin: [
    ['大学生用AI复原老照片走红', 2103000],
    ['00后大学生返乡直播助农', 1567000],
    ['大学生体测标准调整', 934000],
    ['高校图书馆通宵自习室开放', 642000],
    ['江西软件职业技术大学罗亭校区宿舍改造完成', 1280000],
  ],
  bilibili: [
    ['国产大模型实测对比', 2480000],
    ['期末复习效率提升方法', 1330000],
    ['00后如何看待就业压力', 897000],
    ['高校实验室开放日vlog', 745000],
    ['大学生宿舍健身挑战', 611000],
  ],
  zhihu: [
    ['2026届毕业生就业形势分析', 1880000],
    ['大学生该不该提前实习', 1520000],
    ['大学生每月生活费多少合适', 1240000],
    ['如何评价高校开设人工智能通识课', 964000],
    ['江西软件职业技术大学怎么样', 418000],
  ],
  toutiao: [
    ['职业教育产教融合新政发布', 1386000],
    ['高校毕业生就业服务月启动', 1045000],
    ['数字技能人才需求持续增长', 925000],
    ['大学生心理健康服务升级', 812000],
    ['职业教育数字化转型提速', 733000],
  ],
  baidu: [
    ['高校开设人工智能通识课', 1050000],
    ['大学生就业见习补贴政策', 925000],
    ['校园周边交通秩序整治', 805000],
    ['高校食堂价格专项检查', 685000],
    ['职业教育产教融合新政', 565000],
  ],
};

function minuteIso() {
  const d = new Date();
  d.setSeconds(0, 0);
  return d.toISOString();
}

function buildMatchers() {
  return repo.listEnabledSchemes().map(s => ({ scheme: s, matcher: match.compile(s) }));
}

function detectHits(title, content, matchers) {
  const text = `${title || ''} ${content || ''}`;
  const hits = [];
  const schemes = [];
  for (const { scheme, matcher } of matchers) {
    if (match.matchText(matcher, text).matched) {
      schemes.push(scheme.name);
      if (scheme.name && !hits.includes(scheme.name)) hits.push(scheme.name);
      for (const w of (scheme.subject || [])) {
        if (w && text.includes(w) && !hits.includes(w)) hits.push(w);
      }
      for (const w of (scheme.keywords || [])) {
        if (w && text.includes(w) && !hits.includes(w)) hits.push(w);
      }
    }
  }
  return { hits, schemes };
}

function heatFromInteraction(it) {
  const like = Number(it.like || it.likes || 0);
  const comment = Number(it.comment || it.comments || 0);
  const share = Number(it.share || it.shares || 0);
  const view = Number(it.view || it.views || 0);
  return Math.round(like * 3 + comment * 12 + share * 18 + view * 0.05) || 12000;
}

/** 从本地多平台采集内容补充热榜条目（标记 local） */
function buildContentItems(matchers, prevRank) {
  const out = [];
  const list = repo.listPlatformContents({ limit: 300 });
  const seen = new Set();
  for (const c of list) {
    if (!c.platform || !HOT_PLATFORM_KEYS.has(c.platform)) continue;
    const title = String(c.title || c.content || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!title) continue;
    const key = `${c.platform}|${title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { hits, schemes } = detectHits(title, c.content, matchers);
    out.push({
      platform: c.platform,
      title,
      url: c.post_url || '',
      heat: heatFromInteraction(c.interaction || {}) + (hits.length ? 80000 : 0),
      trend: prevRank.has(key) ? 'flat' : 'new',
      rank_delta: 0,
      keyword_hits: hits,
      matched_schemes: schemes,
      source: 'local',
    });
    if (out.length >= 120) break;
  }
  return out;
}

function buildSeedItems(matchers, prevRank, platforms) {
  const out = [];
  for (const platform of platforms) {
    for (const [title, heat] of (SEED[platform] || [])) {
      const key = `${platform}|${title}`;
      const { hits, schemes } = detectHits(title, '', matchers);
      out.push({
        platform, title, url: '', heat,
        trend: prevRank.has(key) ? 'flat' : 'new',
        rank_delta: 0, keyword_hits: hits, matched_schemes: schemes,
        source: 'demo',
      });
    }
  }
  return out;
}

let inflight = null;

/**
 * 生成一轮热榜快照（真实榜单优先，失败平台回退演示数据）。
 * @returns {Promise<{snapshotAt:string,count:number,platforms:number,newCount:number,liveCount:number,demoCount:number,localCount:number,sources:Array}>}
 */
async function refreshHotTopics() {
  if (inflight) return inflight;
  inflight = doRefresh().finally(() => { inflight = null; });
  return inflight;
}

async function doRefresh() {
  const snapshotAt = minuteIso();
  const prevSnap = repo.latestHotSnapshot();
  const prevRank = new Map();
  if (prevSnap) {
    for (const it of repo.listHotTopics({ snapshotAt: prevSnap, limit: 1000 })) {
      prevRank.set(`${it.platform}|${it.title}`, it.rank);
    }
  }

  const matchers = buildMatchers();
  const merged = new Map();
  let liveCount = 0, demoCount = 0, localCount = 0;

  let remote = { items: [], sources: [] };
  try {
    remote = await hotSources.refreshAll();
  } catch (err) {
    console.error(`[热榜] 真实榜单抓取失败: ${err.message}`);
  }

  // 1) 真实榜单条目
  for (const item of remote.items) {
    if (!PLATFORM_NAMES[item.platform]) continue;
    const key = `${item.platform}|${item.title}`;
    if (merged.has(key)) continue;
    const { hits, schemes } = detectHits(item.title, '', matchers);
    merged.set(key, {
      ...item,
      trend: prevRank.has(key) ? 'flat' : 'new',
      rank_delta: 0,
      keyword_hits: hits,
      matched_schemes: schemes,
      source: 'live',
    });
    liveCount++;
  }

  // 2) 抓取失败平台回退演示数据
  const okPlatforms = remote.sources.filter(s => s.ok).map(s => s.platform);
  const failedPlatforms = PLATFORMS.map(p => p.key).filter(k => !okPlatforms.includes(k));
  if (failedPlatforms.length) {
    for (const item of buildSeedItems(matchers, prevRank, failedPlatforms)) {
      const key = `${item.platform}|${item.title}`;
      if (merged.has(key)) continue;
      merged.set(key, item);
      demoCount++;
    }
  }

  // 3) 本地采集内容补充
  for (const item of buildContentItems(matchers, prevRank)) {
    const key = `${item.platform}|${item.title}`;
    const exist = merged.get(key);
    if (exist) {
      exist.heat = Math.max(exist.heat, item.heat);
      exist.url = exist.url || item.url;
      exist.keyword_hits = Array.from(new Set([...exist.keyword_hits, ...item.keyword_hits]));
      exist.matched_schemes = Array.from(new Set([...exist.matched_schemes, ...item.matched_schemes]));
    } else {
      merged.set(key, item);
      localCount++;
    }
  }

  const byPlatform = new Map();
  for (const item of merged.values()) {
    if (!byPlatform.has(item.platform)) byPlatform.set(item.platform, []);
    byPlatform.get(item.platform).push(item);
  }

  const all = [];
  let newCount = 0;
  for (const [platform, items] of byPlatform) {
    items.sort((a, b) => b.heat - a.heat);
    items.forEach((item, i) => {
      item.rank = i + 1;
      const prev = prevRank.get(`${platform}|${item.title}`);
      if (prev && item.trend !== 'new') {
        item.rank_delta = prev - item.rank;
        item.trend = item.rank_delta > 0 ? 'up' : item.rank_delta < 0 ? 'down' : 'flat';
      }
      if (item.trend === 'new') newCount++;
      repo.insertHotTopic({ ...item, snapshot_at: snapshotAt });
      all.push(item);
    });
  }

  repo.pruneHotTopics(30);

  const status = {
    snapshotAt,
    generatedAt: new Date().toISOString(),
    liveCount,
    demoCount,
    localCount,
    sources: remote.sources.map(s => ({
      platform: s.platform,
      name: s.name,
      ok: !!s.ok,
      count: s.count || 0,
      error: s.error || '',
      ms: s.ms || 0,
    })),
  };
  repo.setSetting('hot_source_status', JSON.stringify(status));

  return {
    snapshotAt,
    count: all.length,
    platforms: byPlatform.size,
    newCount,
    liveCount,
    demoCount,
    localCount,
    sources: status.sources,
  };
}

/** 最近一次抓取的来源状态（持久化在 settings，重启后仍可展示） */
function sourceStatus() {
  const raw = repo.getSetting('hot_source_status', '');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function platformMeta() {
  return PLATFORMS;
}

module.exports = { refreshHotTopics, platformMeta, sourceStatus, PLATFORMS, PLATFORM_NAMES };
