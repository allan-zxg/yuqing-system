'use strict';
/**
 * P1：通过 SearXNG 元搜索回溯全网历史舆情。
 *
 * 关键经验：
 * - 通用搜索引擎（Bing/360/Sogou）的 `site:` 操作符在国内网络上经常失效，
 *   因此本模块采用「多维度检索词 + URL 域名后过滤」组合策略，不再依赖
 *   搜索引擎的 site: 过滤。
 * - 百度 JSON 接口 (tn=json) 2025 年后反爬严格，会返回验证页；360/sogou 在
 *   受限网络下常超时。推荐启用 bing / bing news / bing videos / bilibili。
 * - 负面舆情要靠「主体词 + 负面事件词」双命中才能捞到，单搜全称只会命中
 *   官网/百科。
 */
const repo = require('../store/repo');
const match = require('../core/match');
const sentiment = require('../core/sentiment');

const DEFAULT_SITES = ['xiaohongshu.com', 'douyin.com', 'weibo.com', 'tieba.baidu.com', 'zhihu.com', 'bilibili.com'];

const SITE_META = {
  'xiaohongshu.com': { platform: 'xiaohongshu', label: '小红书' },
  'douyin.com': { platform: 'douyin', label: '抖音' },
  'weibo.com': { platform: 'weibo', label: '微博' },
  'tieba.baidu.com': { platform: 'tieba', label: '百度贴吧' },
  'zhihu.com': { platform: 'zhihu', label: '知乎' },
  'bilibili.com': { platform: 'bilibili', label: 'B站' },
  'mp.weixin.qq.com': { platform: 'wechat', label: '微信公众号' },
  'toutiao.com': { platform: 'toutiao', label: '今日头条' },
};

/** 官方/白名单域名：检索时用 -site: 排除它们，避免官网/百科霸屏 */
const OFFICIAL_DOMAINS = [
  'jxuspt.com', 'jxuspt.edu.cn',  // 江西软件职业技术大学官网域名（含历年备案）
  'jxpu.edu.cn', 'jxpu.edu.cn',   // 井冈山大学官网
  'baike.baidu.com',              // 百度百科
  'baike.sogou.com',              // 搜狗百科
  'zh.wikipedia.org', 'en.wikipedia.org',
];

/** 负面事件词：与主体组合检索真正的负面舆情 */
const NEGATIVE_TERMS = [
  '投诉', '举报', '退学', '退费', '学费', '收费', '乱收费',
  '食堂', '吃', '差评', '曝光', '维权', '被骗',
  '宿舍', '查寝', '断电', '停水',
  '考试', '挂科', '作弊',
  '就业', '实习', '拖欠',
  '保安', '冲突', '打架',
  '野鸡大学', '骗局', '欺诈',
  '停课', '老师', '教学',
  '封校', '门禁', '晚归',
  '抖音', '小红书', '微博', '贴吧', '知乎', 'B站',
];

/** 每个主体只取前 N 个短负面词，避免笛卡尔积爆炸 */
const CORE_NEGATIVE = ['投诉', '退学', '学费', '宿舍', '野鸡大学', '差评', '曝光', '食堂', '抖音', '小红书', '微博', '贴吧'];

function clamp(n, min, max, fallback) {
  const x = parseInt(n, 10);
  if (!Number.isFinite(x)) return fallback;
  return Math.min(max, Math.max(min, x));
}

function parseSites(v) {
  const list = String(v || '').split(',').map(s => s.trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, ''))
    .filter(Boolean);
  return list.length ? [...new Set(list)] : DEFAULT_SITES.slice();
}

function siteMeta(host) {
  return SITE_META[host] || { platform: 'web', label: host || '网页' };
}
function mapPlatform(host) { return siteMeta(host).platform; }

/** 从启用方案中提取检索主体：全称优先，过滤纯校区弱别名 */
function collectSubjects(schemes, perScheme = 5) {
  const map = new Map();
  for (const s of schemes) {
    let matcher;
    try { matcher = match.compile(s); } catch (_) { continue; }
    const terms = [...matcher.subject]
      .filter(t => !match.isWeakSubject(t))
      .sort((a, b) => b.length - a.length)
      .slice(0, perScheme);
    for (const term of terms) {
      const key = match.normalizeText(term);
      if (!map.has(key)) map.set(key, { term, schemeIds: [String(s.id)] });
      else {
        const item = map.get(key);
        if (!item.schemeIds.includes(String(s.id))) item.schemeIds.push(String(s.id));
      }
    }
  }
  return [...map.values()];
}

function siteFilterExpr(site) {
  if (!site) return '';
  const expr = `site:${site}`;
  const exclude = OFFICIAL_DOMAINS.map(h => ` -site:${h}`).join('');
  return expr + exclude;
}

/**
 * 生成多维检索计划。分层策略（高→低优先级，填满 maxQueries 为止）：
 *   ① 短简称 + 核心负面词（高召回，覆盖抖音/小红书/贴吧上的真实吐槽）
 *   ② 中等简称 + 核心负面词
 *   ③ 长全称 + 核心负面词（精确但被 Bing 拆词严重，靠后）
 *   ④ 短/长简称 + site:平台（利用 Bing site: 偶尔的生效）
 *   ⑤ 自定义检索
 *
 * 关键经验：
 * - 主体词**不加引号**。Bing 对长短语加引号会做精确匹配，几乎无法命中社媒吐槽。
 * - 短简称（"江软"+"投诉"）命中率远高于长全称（"江西软件职业技术大学"+"投诉"）。
 * - site: 过滤虽不总生效，但在 bing videos / bilibili 上对平台路由有帮助。
 */
function buildQueries(subjects, sites, maxQueries = 60, custom = []) {
  const out = [];
  const seen = new Set();
  const push = (q, extra = {}) => {
    const key = q.q.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...q, ...extra });
  };

  // 按 term 长度分层：短简称 → 中等 → 长全称，短的先跑先填满
  // 同时排除校区类弱别名（太长且带罗亭/湾里，检索噪音大）
  const shortSubjects = subjects.filter(s => s.term.length <= 6).slice(0, 4);        // 江软/江西软件
  const midSubjects  = subjects.filter(s => s.term.length > 6 && s.term.length <= 12 && !s.term.includes('校区')).slice(0, 4);  // 先锋软件学院/江西软件学院
  const longSubjects  = subjects.filter(s => s.term.length > 12 && !s.term.includes('校区')).slice(0, 3);  // 江西软件职业技术大学

  // 每一组用的负面词子集（选最能捞到社媒吐槽的 8 个）
  const NEG_8 = ['投诉', '退学', '学费', '宿舍', '野鸡大学', '差评', '避雷', '退学'];
  // 去重
  const NEG_SHORT = [...new Set(NEG_8)];

  // ① 短简称 + 负面词（高优先级）
  for (const s of shortSubjects) {
    if (out.length >= maxQueries) break;
    for (const neg of NEG_SHORT) {
      if (out.length >= maxQueries) break;
      push({
        q: `${s.term} ${neg}`, subject: s.term, schemeIds: s.schemeIds, source: 'negative-short',
        negative: neg,
      });
    }
  }

  // ② 中等主体词（7-15字）：独立检索 + 基础负面词
  for (const s of midSubjects) {
    if (out.length >= maxQueries) break;
    push({ q: s.term, subject: s.term, schemeIds: s.schemeIds, source: 'subject' });
    for (const neg of NEG_SHORT.slice(0, 6)) {
      if (out.length >= maxQueries) break;
      push({
        q: `${s.term} ${neg}`, subject: s.term, schemeIds: s.schemeIds, source: 'negative-mid',
        negative: neg,
      });
    }
  }

  // ③ 长全称 + 负面词（兜底覆盖精确匹配）
  for (const s of longSubjects) {
    if (out.length >= maxQueries) break;
    for (const neg of NEG_SHORT.slice(0, 4)) {
      if (out.length >= maxQueries) break;
      push({
        q: `${s.term} ${neg}`, subject: s.term, schemeIds: s.schemeIds, source: 'negative-long',
        negative: neg,
      });
    }
  }

  // ④ 短/中等主体词 + site: 平台（覆盖抖音/小红书/微博/贴吧）
  for (const s of [...shortSubjects, ...midSubjects].slice(0, 4)) {
    if (out.length >= maxQueries) break;
    for (const host of sites) {
      if (out.length >= maxQueries) break;
      push({
        q: `${s.term} site:${host}`, subject: s.term, schemeIds: s.schemeIds, source: 'site-short',
        site: host, platform: mapPlatform(host),
      });
    }
  }

  // ⑤ 长全称 + 独立检索 + 长全称 + 少量负面词/site:（兜底覆盖精确匹配）
  for (const s of longSubjects) {
    if (out.length >= maxQueries) break;
    push({ q: s.term, subject: s.term, schemeIds: s.schemeIds, source: 'subject' });
  }
  for (const s of longSubjects) {
    if (out.length >= maxQueries) break;
    for (const neg of NEG_SHORT.slice(0, 2)) {
      if (out.length >= maxQueries) break;
      push({
        q: `${s.term} ${neg}`, subject: s.term, schemeIds: s.schemeIds, source: 'negative',
        negative: neg,
      });
    }
    // 长全称也配 2 个 site:
    for (const host of sites.slice(0, 2)) {
      if (out.length >= maxQueries) break;
      push({
        q: `${s.term} site:${host}`, subject: s.term, schemeIds: s.schemeIds, source: 'site',
        site: host, platform: mapPlatform(host),
      });
    }
  }

  // 自定义检索任务（来自 search_queries 表）
  for (const c of custom || []) {
    if (out.length >= maxQueries + 20) break;
    const host = String(c.site || '').trim();
    const q = host && !String(c.keyword).includes('site:')
      ? `${c.keyword} site:${host}`
      : String(c.keyword || '');
    if (!q) continue;
    push({
      q, subject: c.keyword, schemeIds: [], source: 'custom',
      site: host, platform: c.platform || mapPlatform(host), id: c.id,
    });
  }
  return out;
}

function hostOf(url) {
  try {
    const h = new URL(url).hostname.replace(/^www\./i, '');
    return h;
  } catch { return ''; }
}

/** 从 URL 提取可匹配的根域名：xiaohongshu.com / m.douyin.com / tieba.baidu.com 都归一到主域名 */
function rootHost(host) {
  if (!host) return '';
  for (const [suffix, canonical] of [
    ['xiaohongshu.com', 'xiaohongshu.com'],
    ['douyin.com', 'douyin.com'],
    ['weibo.com', 'weibo.com'],
    ['tieba.baidu.com', 'tieba.baidu.com'],
    ['baike.baidu.com', 'baike.baidu.com'],
    ['zhihu.com', 'zhihu.com'],
    ['bilibili.com', 'bilibili.com'],
    ['mp.weixin.qq.com', 'mp.weixin.qq.com'],
    ['toutiao.com', 'toutiao.com'],
  ]) {
    if (host === suffix || host.endsWith('.' + suffix)) return canonical;
  }
  return host;
}

/** 域名真正属于哪个目标平台（忽略官方/百科） */
function isPlatformHost(host, sites) {
  const canonical = rootHost(host);
  if (OFFICIAL_DOMAINS.includes(canonical)) return false;
  if (!sites || !sites.length) return true;
  return sites.some(s => canonical === s || canonical.endsWith('.' + s) || rootHost(s) === canonical);
}

/** 解析 SearXNG JSON：URL 去重 + 域名真正过滤 */
function parseResults(payload, opts = {}) {
  const rows = payload && Array.isArray(payload.results) ? payload.results : [];
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    if (!r || !r.url) continue;
    const host = hostOf(r.url);
    const canonical = rootHost(host);
    if (!opts.allowOfficial && OFFICIAL_DOMAINS.includes(canonical)) continue;
    if (opts.sites && opts.sites.length && !opts.sites.includes(canonical)) continue;
    if (opts.site && canonical !== opts.site && !canonical.endsWith('.' + opts.site)) continue;
    if (r.title === '' && (r.content || '').trim() === '') continue;
    if (seen.has(r.url)) continue;
    seen.add(r.url);
    out.push({
      url: r.url,
      title: String(r.title || '').trim(),
      content: String(r.content || '').trim(),
      publishedDate: r.publishedDate || '',
      engine: r.engine || '',
      host,
      site: canonical,
    });
  }
  return out;
}

function parseDate(v) {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

async function fetchPage(base, query, page, timeRange) {
  const params = new URLSearchParams({
    q: query, format: 'json', language: 'zh-CN', safesearch: '0',
    pageno: String(page),
  });
  if (timeRange) params.set('time_range', timeRange);
  const res = await fetch(`${base}/search?${params.toString()}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'yuqing-system/1.0' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);
  return res.json();
}

async function searchAll(base, query, { pages = 2, timeRange = '', sites = null } = {}) {
  const out = [];
  for (let p = 1; p <= pages; p++) {
    const data = await fetchPage(base, query, p, timeRange);
    const rows = parseResults(data, { sites, allowOfficial: false });
    out.push(...rows);
    // 若第一页就没平台站点，看看是否全是官方页（不提前 break，多查几页也许能捞到）
    if (!rows.length && p >= pages) break;
  }
  const seen = new Set();
  return out.filter(r => (seen.has(r.url) ? false : (seen.add(r.url), true)));
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * 执行一次历史检索入库。
 * @param {{base?:string,pages?:number,timeRange?:string,sites?:string|string[],maxQueries?:number,delayMs?:number,allowOfficial?:boolean}} opts
 */
async function runWebSearch(opts = {}) {
  const base = String(opts.base || repo.getSetting('searxng_url', '')).replace(/\/+$/, '');
  if (!base) throw new Error('未配置 SearXNG 地址，请先在系统设置中填写');

  const pages = clamp(opts.pages || repo.getSetting('web_search_pages', '2'), 1, 5, 2);
  const timeRange = opts.timeRange !== undefined ? opts.timeRange : repo.getSetting('web_search_time_range', '');
  const sites = Array.isArray(opts.sites) ? opts.sites : parseSites(opts.sites || repo.getSetting('web_search_sites', DEFAULT_SITES.join(',')));
  const maxQueries = clamp(opts.maxQueries || repo.getSetting('web_search_max_queries', '40'), 1, 80, 40);
  const delayMs = clamp(opts.delayMs === undefined ? 600 : opts.delayMs, 0, 5000, 600);
  const allowOfficial = opts.allowOfficial === true;

  const schemes = repo.listEnabledSchemes();
  const matchers = [];
  for (const s of schemes) {
    try { matchers.push(match.compile(s)); } catch (_) { /* 跳过非法方案 */ }
  }
  const subjects = collectSubjects(schemes);
  const queries = buildQueries(subjects, sites, maxQueries, repo.listEnabledSearchQueries());

  const stats = {
    startedAt: new Date().toISOString(), queries: queries.length, fetched: 0, fetchedOfficial: 0,
    inserted: 0, loose: 0, skipped: 0, byPlatform: {}, errors: [],
  };

  for (const plan of queries) {
    let rows = [];
    try {
      // 负面词组合/自定义检索：允许官方域名出现（主体 + 负面词 可能命中新闻网/教育网的真实报道）
      // site: 显式指定的计划：真正按该域名过滤
      const filterSites = plan.source === 'site' && plan.site ? [plan.site] : null;
      const payload = await fetchPage(base, plan.q, 1, timeRange);
      const firstPageAll = parseResults(payload, { allowOfficial: false });
      const firstPageSiteFiltered = parseResults(payload, { sites: filterSites, allowOfficial: false });
      // 若第一页有平台站点就按平台站点过滤翻页；否则保持翻页抓取（允许部分官方）
      rows.push(...firstPageAll);
      for (let p = 2; p <= pages; p++) {
        const data = await fetchPage(base, plan.q, p, timeRange);
        rows.push(...parseResults(data, { sites: filterSites, allowOfficial: false }));
      }
      // 按 URL 最终去重
      const seen = new Set();
      rows = rows.filter(r => { if (seen.has(r.url)) return false; seen.add(r.url); return true; });

      stats.fetched += rows.length;

      for (const r of rows) {
        // 再做一轮域名拦截：排除官方域名霸屏
        if (!allowOfficial && OFFICIAL_DOMAINS.includes(r.site)) { stats.fetchedOfficial++; continue; }
        if (filterSites && !filterSites.includes(r.site)) continue;

        const hash = repo.articleHash(r.url, r.title);
        if (repo.articleExists(hash)) { stats.skipped++; continue; }
        const text = `${r.title} ${r.content}`;
        const hits = match.matchAll(matchers, text, { includeLoose: true });
        const normText = match.normalizeText(text);
        const subjectKey = match.normalizeText(plan.subject || '');
        // 严格/宽松判定：strict 需命中关键词组内至少一个；loose 需标题/摘要中真实出现主体词
        const accepted = hits.filter(h => h.level === 'strict' || (subjectKey && normText.includes(subjectKey)));
        if (!accepted.length) continue;

        const sent = sentiment.analyze(text);
        const meta = siteMeta(r.site);
        const loose = !accepted.some(h => h.level === 'strict');
        const ok = repo.insertArticle({
          hash, title: r.title || '（无标题）', url: r.url,
          summary: r.content.slice(0, 800), content: text.slice(0, 4000),
          source_name: `SearXNG·${meta.label}`, media_type: '社媒检索',
          published_at: parseDate(r.publishedDate),
          matched_schemes: accepted.map(h => String(h.schemeId)),
          sentiment: sent.sentiment, score: sent.score,
          hits: [...new Set(accepted.flatMap(h => h.hits))],
          sensitive: sent.sensitive,
          match_level: loose ? 'loose' : 'strict', collector: 'search',
        });
        if (ok) {
          stats.inserted++;
          if (loose) stats.loose++;
          stats.byPlatform[meta.platform] = (stats.byPlatform[meta.platform] || 0) + 1;
        } else stats.skipped++;
      }
    } catch (e) {
      stats.errors.push(`${plan.q}: ${e.message}`);
    }
    await sleep(delayMs);
  }

  stats.finishedAt = new Date().toISOString();
  repo.setSetting('web_search_last_run', stats.finishedAt);
  repo.setSetting('web_search_last_result', JSON.stringify({
    inserted: stats.inserted, loose: stats.loose, fetched: stats.fetched,
    queries: stats.queries, errors: stats.errors.slice(0, 5),
  }));
  return stats;
}

function isEnabled() { return String(repo.getSetting('web_search_enabled', 'false')) === 'true'; }

module.exports = {
  runWebSearch, isEnabled, parseSites, collectSubjects, buildQueries,
  parseResults, mapPlatform, siteMeta, DEFAULT_SITES, SITE_META,
  NEGATIVE_TERMS, CORE_NEGATIVE, OFFICIAL_DOMAINS, hostOf, rootHost, isPlatformHost,
};
