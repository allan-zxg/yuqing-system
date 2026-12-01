'use strict';
/**
 * MediaCrawler 旁路服务适配器。
 *
 * 设计说明：
 * - MediaCrawler 以独立进程/服务运行（需人工扫码登录、代理与平台账号），本模块只负责
 *   通过 HTTP 调用其接口，不改动 MediaCrawler 源码。
 * - 期望的旁路接口契约（可在设置中只改地址，路径固定）：
 *   POST {base}/api/search    body: { platform, keyword, limit, page } -> { items: [...] }
 *   GET  {base}/api/detail    query: { platform, item_id }            -> { item: {...} }
 *   GET  {base}/api/comments  query: { platform, item_id, level, limit } -> { items: [...] }
 *   兼容返回体包裹形式：{ data: { items } } / 纯数组。
 * - 严格限速：单平台串行、最小间隔 + 随机抖动、每日配额、连续失败熔断。
 * - 仅采集公开内容；默认关闭，需显式开启并配置旁路地址。
 */
const repo = require('../store/repo');
const match = require('../core/match');
const sentiment = require('../core/sentiment');

const PLATFORM_META = {
  xhs: { label: '小红书', url: id => `https://www.xiaohongshu.com/explore/${id}` },
  douyin: { label: '抖音', url: id => `https://www.douyin.com/video/${id}` },
  kuaishou: { label: '快手', url: id => `https://www.kuaishou.com/short-video/${id}` },
  bilibili: { label: '哔哩哔哩', url: id => `https://www.bilibili.com/video/${id}` },
  weibo: { label: '微博', url: id => `https://weibo.com/detail/${id}` },
  tieba: { label: '贴吧', url: id => `https://tieba.baidu.com/p/${id}` },
  zhihu: { label: '知乎', url: id => `https://www.zhihu.com/question/${id}` },
};
const DEFAULT_PLATFORMS = ['xhs', 'douyin'];
const PLATFORM_ALIAS = {
  xhs: 'xhs', xiaohongshu: 'xhs', redbook: 'xhs', '小红书': 'xhs',
  douyin: 'douyin', dy: 'douyin', '抖音': 'douyin',
  kuaishou: 'kuaishou', ks: 'kuaishou', '快手': 'kuaishou',
  bilibili: 'bilibili', bili: 'bilibili', '哔哩哔哩': 'bilibili',
  weibo: 'weibo', wb: 'weibo', '微博': 'weibo',
  tieba: 'tieba', '贴吧': 'tieba',
  zhihu: 'zhihu', '知乎': 'zhihu',
};

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

/** 归一化平台列表：支持数组 / 逗号分隔字符串，映射中文与别名 */
function normalizePlatforms(input) {
  const raw = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[,，\s]+/);
  const out = [];
  for (const item of raw) {
    const key = String(item).trim().toLowerCase();
    if (!key) continue;
    const p = PLATFORM_ALIAS[key];
    if (p && !out.includes(p)) out.push(p);
  }
  return out.length ? out : DEFAULT_PLATFORMS.slice();
}

/** 时间归一化：支持秒级/毫秒级时间戳、ISO 字符串；无法解析时返回 null */
function parseTime(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' || /^\d+$/.test(String(raw))) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n > 1e12 ? n : n * 1000;
    if (ms < 1e12 || ms > 4e12) return null;
    return new Date(ms).toISOString();
  }
  const t = Date.parse(String(raw));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function pick(obj, keys) {
  for (const k of keys) {
    const v = k.split('.').reduce((o, x) => (o == null ? o : o[x]), obj);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return '';
}

/** 将旁路服务返回的单条内容归一化为统一结构 */
function normalizeItem(raw, platform) {
  const meta = PLATFORM_META[platform] || { label: platform, url: () => '' };
  const id = String(pick(raw, ['id', 'item_id', 'note_id', 'aweme_id', 'bvid', 'mid', 'qid']) || '');
  const title = String(pick(raw, ['title', 'desc', 'content', 'text']) || '').replace(/\s+/g, ' ').trim();
  const summary = String(pick(raw, ['desc', 'content', 'summary', 'text', 'title']) || '').trim();
  const url = String(pick(raw, ['url', 'note_url', 'share_url', 'aweme_url', 'web_url']) || (id ? meta.url(id) : ''));
  return {
    id,
    title: title.slice(0, 200),
    url,
    summary,
    publishedAt: parseTime(pick(raw, ['publish_time', 'create_time', 'published_at', 'time', 'date'])),
    author: String(pick(raw, ['author', 'nickname', 'user.nickname', 'author_name']) || ''),
    likeCount: Number(pick(raw, ['liked_count', 'like_count', 'digg_count', 'likes']) || 0) || 0,
    raw,
  };
}

/** 兼容多种列表包裹形式，提取结果数组 */
function extractItems(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.items)) return payload.items;
  if (Array.isArray(payload.results)) return payload.results;
  if (payload.data) {
    if (Array.isArray(payload.data)) return payload.data;
    if (Array.isArray(payload.data.items)) return payload.data.items;
    if (Array.isArray(payload.data.results)) return payload.data.results;
  }
  return [];
}

/** 平台级限速器：串行间隔、每日配额、连续失败熔断 */
class RateLimiter {
  constructor({ minIntervalMs = 6000, jitterMs = 800, dailyLimit = 200, breakerThreshold = 5, cooldownMs = 10 * 60e3 } = {}) {
    this.minIntervalMs = Math.max(0, Number(minIntervalMs) || 0);
    this.jitterMs = Math.max(0, Number(jitterMs) || 0);
    this.dailyLimit = Math.max(1, Number(dailyLimit) || 1);
    this.breakerThreshold = Math.max(1, Number(breakerThreshold) || 1);
    this.cooldownMs = Math.max(1000, Number(cooldownMs) || 1000);
    this.states = new Map();
  }

  _day() { return new Date().toISOString().slice(0, 10); }

  _state(platform) {
    let s = this.states.get(platform);
    if (!s) { s = { day: this._day(), count: 0, lastAt: 0, failures: 0, cooldownUntil: 0 }; this.states.set(platform, s); }
    if (s.day !== this._day()) { s.day = this._day(); s.count = 0; }
    return s;
  }

  /** 申请一次请求许可；配额用尽或熔断中会抛错，暂无可用时等待最小间隔 */
  async acquire(platform) {
    const s = this._state(platform);
    const now = Date.now();
    if (now < s.cooldownUntil) {
      throw new Error(`平台 ${platform} 熔断中，还需 ${Math.ceil((s.cooldownUntil - now) / 1000)} 秒`);
    }
    if (s.count >= this.dailyLimit) {
      throw new Error(`平台 ${platform} 今日配额（${this.dailyLimit}）已用尽`);
    }
    const wait = s.lastAt + this.minIntervalMs + Math.random() * this.jitterMs - now;
    if (wait > 0) await sleep(wait);
    s.lastAt = Date.now();
    s.count += 1;
  }

  success(platform) { this._state(platform).failures = 0; }

  /** 记录一次失败；达到阈值则进入冷却，返回是否触发熔断 */
  failure(platform) {
    const s = this._state(platform);
    s.failures += 1;
    if (s.failures >= this.breakerThreshold) {
      s.failures = 0;
      s.cooldownUntil = Date.now() + this.cooldownMs;
      return true;
    }
    return false;
  }

  snapshot() {
    const out = {};
    for (const [platform, s] of this.states) {
      out[platform] = {
        day: s.day, count: s.count, dailyLimit: this.dailyLimit,
        cooldown_left_s: Math.max(0, Math.ceil((s.cooldownUntil - Date.now()) / 1000)),
      };
    }
    return out;
  }
}

/** 调用旁路服务（带超时） */
async function sidecarRequest(baseUrl, path, { method = 'GET', query, body, timeoutMs = 15000 } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const p = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(base + p);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(1000, Number(timeoutMs) || 15000));
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`旁路服务返回 HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timer);
  }
}

let limiter = null;
function getLimiter(cfg) {
  const sig = JSON.stringify(cfg);
  if (!limiter || limiter.signature !== sig) {
    limiter = new RateLimiter(cfg);
    limiter.signature = sig;
  }
  return limiter;
}

function splitKeywords(input) {
  if (Array.isArray(input)) return input.map(s => String(s).trim()).filter(Boolean);
  return String(input == null ? '' : input)
    .split(/[\n,，;；]+/).map(s => s.trim()).filter(Boolean);
}

function intSetting(key, def, min, max) {
  const n = parseInt(repo.getSetting(key, String(def)), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function nowIso() { return new Date().toISOString(); }

/**
 * 执行一轮站内检索采集。
 * opts: { platforms, keywords, limit, maxItems, pages, withDetail, withComments, commentLimit, force }
 */
async function runMediaCrawler(opts = {}) {
  const baseUrl = String(opts.baseUrl || repo.getSetting('mediacrawler_url', '')).trim();
  if (!baseUrl) return { ok: false, error: '未配置 MediaCrawler 旁路地址', stats: null };

  const platforms = normalizePlatforms(opts.platforms || repo.getSetting('mediacrawler_platforms', DEFAULT_PLATFORMS.join(',')));
  const keywords = splitKeywords(opts.keywords || repo.getSetting('mediacrawler_keywords', ''));
  if (!keywords.length) return { ok: false, error: '未配置检索关键词', stats: null };

  const limit = Math.min(50, Math.max(1, Number(opts.limit) || intSetting('mediacrawler_limit', 10, 1, 50)));
  const maxItems = Math.min(500, Math.max(1, Number(opts.maxItems) || intSetting('mediacrawler_max_items', 60, 1, 500)));
  const timeoutMs = intSetting('mediacrawler_timeout_ms', 15000, 3000, 60000);
  const withDetail = opts.withDetail === undefined
    ? repo.getSetting('mediacrawler_with_detail', 'true') === 'true'
    : !!opts.withDetail;
  const withComments = opts.withComments === undefined
    ? repo.getSetting('mediacrawler_with_comments', 'true') === 'true'
    : !!opts.withComments;
  const commentLimit = Math.min(50, Math.max(0, Number(opts.commentLimit) || 20));
  const maxDetail = Math.min(50, Math.max(0, Number(opts.maxDetail) || intSetting('mediacrawler_max_detail', 10, 0, 50)));

  const limiterCfg = {
    minIntervalMs: opts.intervalMs === undefined
      ? intSetting('mediacrawler_interval_ms', 6000, 1000, 60000)
      : Math.max(0, Number(opts.intervalMs) || 0),
    jitterMs: 800,
    dailyLimit: intSetting('mediacrawler_daily_limit', 200, 1, 5000),
    breakerThreshold: 5,
    cooldownMs: 10 * 60e3,
  };
  const rl = opts.limiter || getLimiter(limiterCfg);

  const matchers = repo.listEnabledSchemes().map(match.compile);
  const analytics = sentiment;
  const stats = {
    ok: true, platforms, keywords, queries: 0, requests: 0, fetched: 0,
    inserted: 0, loose: 0, skipped: 0, details: 0, comments: 0,
    limited: 0, errors: [],
  };

  const searchPath = `${String(opts.searchPath || '/api/search')}`;
  const detailPath = `${String(opts.detailPath || '/api/detail')}`;
  const commentsPath = `${String(opts.commentsPath || '/api/comments')}`;

  const acceptedOf = (text, keyword) => {
    if (!matchers.length) return [];
    const hits = match.matchAll(matchers, text, { includeLoose: true });
    const normText = match.normalizeText(text);
    const key = match.normalizeText(keyword);
    return hits.filter(h => h.level === 'strict' || (key && normText.includes(key)));
  };

  async function enrich(item, platform) {
    if (!item.id) return { content: '', comments: [] };
    const out = { content: '', comments: [] };
    if (withDetail && stats.details < maxDetail) {
      try {
        await rl.acquire(platform);
        const payload = await sidecarRequest(baseUrl, detailPath, { query: { platform, item_id: item.id }, timeoutMs });
        rl.success(platform);
        stats.requests += 1;
        const d = (payload && (payload.item || payload.data || payload)) || {};
        out.content = String(d.content || d.desc || d.text || '').trim();
        stats.details += 1;
      } catch (e) {
        const tripped = rl.failure(platform);
        stats.errors.push(`详情失败 ${platform}/${item.id}: ${e.message}`);
        if (tripped) stats.errors.push(`平台 ${platform} 触发熔断`);
      }
    }
    if (withComments && commentLimit > 0) {
      try {
        await rl.acquire(platform);
        const payload = await sidecarRequest(baseUrl, commentsPath, {
          query: { platform, item_id: item.id, level: 2, limit: commentLimit }, timeoutMs,
        });
        rl.success(platform);
        stats.requests += 1;
        out.comments = extractItems(payload).slice(0, commentLimit);
        stats.comments += out.comments.length;
      } catch (e) {
        const tripped = rl.failure(platform);
        stats.errors.push(`评论失败 ${platform}/${item.id}: ${e.message}`);
        if (tripped) stats.errors.push(`平台 ${platform} 触发熔断`);
      }
    }
    return out;
  }

  const keywordsIter = keywords;
  outer:
  for (const platform of platforms) {
    for (const keyword of keywordsIter) {
      if (stats.inserted >= maxItems) break outer;
      try {
        await rl.acquire(platform);
      } catch (e) {
        stats.limited += 1;
        stats.errors.push(`${platform}: ${e.message}`);
        if (/熔断/.test(e.message)) break;
        continue;
      }

      let payload;
      try {
        payload = await sidecarRequest(baseUrl, searchPath, {
          method: 'POST', body: { platform, keyword, limit, page: 1 }, timeoutMs,
        });
        rl.success(platform);
        stats.requests += 1;
      } catch (e) {
        const tripped = rl.failure(platform);
        stats.errors.push(`检索失败 ${platform}/${keyword}: ${e.message}`);
        if (tripped) stats.errors.push(`平台 ${platform} 触发熔断`);
        continue;
      }

      stats.queries += 1;
      const items = extractItems(payload).slice(0, limit);
      stats.fetched += items.length;

      for (const raw of items) {
        if (stats.inserted >= maxItems) break;
        const item = normalizeItem(raw, platform);
        if (!item.url && !item.title) { stats.skipped += 1; continue; }

        const hash = repo.articleHash(item.url, item.title);
        if (repo.articleExists(hash)) { stats.skipped += 1; continue; }

        let extra = { content: '', comments: [] };
        if ((withDetail || withComments) && item.id) extra = await enrich(item, platform);

        const commentText = extra.comments.map(c => String((c && (c.content || c.text)) || '')).filter(Boolean).slice(0, 10).join('\n');
        const text = [item.title, item.summary, extra.content, commentText].filter(Boolean).join('\n');
        const accepted = acceptedOf(text, keyword);
        if (!accepted.length) { stats.skipped += 1; continue; }

        const sent = analytics.analyze(text);
        const meta = PLATFORM_META[platform] || { label: platform };
        const loose = !accepted.some(h => h.level === 'strict');
        const ok = repo.insertArticle({
          hash,
          title: item.title || item.summary.slice(0, 60) || '（无标题）',
          url: item.url,
          source_name: `MediaCrawler·${meta.label}`,
          media_type: '社媒检索',
          author: item.author,
          summary: (extra.content || item.summary || item.title).slice(0, 800),
          content: text.slice(0, 4000),
          published_at: item.publishedAt || nowIso(),
          matched_schemes: accepted.map(h => String(h.schemeId)),
          sentiment: sent.sentiment,
          score: sent.score,
          hits: [...new Set(accepted.flatMap(h => h.hits))],
          sensitive: sent.sensitive,
          match_level: loose ? 'loose' : 'strict',
          collector: 'mediacrawler',
        });
        if (!ok) { stats.skipped += 1; continue; }
        stats.inserted += 1;
        if (loose) stats.loose += 1;

        // 二级评论落库，供评论词云与研判使用
        if (extra.comments.length) {
          const articleId = repo.getArticleIdByHash(hash);
          if (articleId) {
            for (const c of extra.comments) {
              const content = String((c && (c.content || c.text)) || '').trim();
              if (!content) continue;
              const cs = analytics.analyze(content);
              repo.insertComment({
                platform,
                parent_type: 'article',
                parent_id: articleId,
                parent_platform: platform,
                comment_id: String((c && (c.comment_id || c.id)) || ''),
                author_name: String((c && (c.author || c.nickname || c.author_name)) || ''),
                content,
                published_at: parseTime(c && (c.publish_time || c.create_time)) || nowIso(),
                sentiment: cs.sentiment,
                score: cs.score,
                sensitive: cs.sensitive,
                violation: '',
                like_count: Number((c && (c.like_count || c.liked_count)) || 0) || 0,
              });
            }
          }
        }
      }
    }
  }

  stats.ok = stats.errors.length === 0;
  const summary = { ...stats, errors: stats.errors.slice(0, 20) };
  repo.setSetting('mediacrawler_last_run', nowIso());
  repo.setSetting('mediacrawler_last_result', JSON.stringify(summary));
  return { ok: true, stats: summary, limiter: rl.snapshot() };
}

function isEnabled() {
  return repo.getSetting('mediacrawler_enabled', 'false') === 'true';
}

function limiterSnapshot() { return limiter ? limiter.snapshot() : {}; }

module.exports = {
  PLATFORM_META,
  DEFAULT_PLATFORMS,
  RateLimiter,
  normalizePlatforms,
  normalizeItem,
  parseTime,
  extractItems,
  sidecarRequest,
  runMediaCrawler,
  isEnabled,
  limiterSnapshot,
  splitKeywords,
};
