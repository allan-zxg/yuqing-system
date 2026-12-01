'use strict';
/**
 * B站搜索适配器（HTML + cheerio 方案）。
 *
 * 关键经验：
 * - 当前网络下，运营商（江西电信）对 api.bilibili.com 做了 HTTPS 劫持，返回腾讯 video.qq.com
 *   的证书并对非劫持 IP 返回 404 空页，Node.js fetch/https 都会报 TLS_CERT_ALTNAME_INVALID。
 * - 但 search.bilibili.com 的 HTML 页面**完全正常**（274KB SSR 渲染），可用 cheerio 解析。
 * - 搜索结果卡片的 DOM 结构稳定：.bili-video-card 里含标题/作者/播放量/时长。
 * - 必须过滤广告卡片（含 creative_id / 带 bili-video-card__info--ad-creative 图标）。
 */
const repo = require('../store/repo');
const match = require('../core/match');
const sentiment = require('../core/sentiment');
const cheerio = require('cheerio');
const https = require('https');

const CATEGORY_LABEL = { video: 'B站视频', article: 'B站专栏' };
const CATEGORY_MEDIA = { video: '视频', article: '图文' };

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** 关键词列表：从 scheme 提取主体 + 核心负面词组合 + 短简称 */
function buildKeywordGroups(schemes) {
  const { collectSubjects } = require('./searxng');
  const subjects = collectSubjects(schemes);
  // 分两组负面词：基础高频词 + 长尾负面词
  const NEGATIVE_CORE = ['投诉', '退学', '退费', '学费', '宿舍', '食堂', '差评', '避雷', '劝退', '吐槽'];
  const NEGATIVE_LONG = ['强制实习', '野鸡大学', '骗局', '乱收费', '停水停电', '挂科', '军训'];
  const groups = [];

  for (const s of subjects) {
    const term = s.term;
    // 短主体词（<=6字：江软/江西软件/江软院）——优先级最高，配最多负面词
    if (term.length <= 6) {
      groups.push({ q: term, subject: term, schemeIds: s.schemeIds });
      for (const neg of NEGATIVE_CORE) {
        groups.push({ q: `${term} ${neg}`, subject: term, schemeIds: s.schemeIds, negative: neg });
      }
    }
    // 中等主体词（7-15字：江西软件学院/先锋软件学院）——配基础负面词
    else if (term.length <= 15) {
      groups.push({ q: term, subject: term, schemeIds: s.schemeIds });
      for (const neg of NEGATIVE_CORE.slice(0, 6)) {
        groups.push({ q: `${term} ${neg}`, subject: term, schemeIds: s.schemeIds, negative: neg });
      }
    }
    // 长全称（>15字）——只做独立检索（B站长全称搜出来的多是招生宣传片/官方内容）
    else {
      groups.push({ q: term, subject: term, schemeIds: s.schemeIds });
    }
  }

  // 额外：直接用长全称 + 长尾负面词组合（捞新闻报道/教育站爆料）
  for (const s of subjects) {
    if (s.term.length > 12) {
      for (const neg of NEGATIVE_LONG.slice(0, 4)) {
        groups.push({ q: `${s.term} ${neg}`, subject: s.term, schemeIds: s.schemeIds, negative: neg });
      }
    }
  }

  // 去重
  const seen = new Set();
  return groups.filter(g => {
    const k = g.q.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 从 B站搜索结果卡片 DOM 解析单条内容 */
function parseCard($, el) {
  const $card = $(el);
  const $tit = $card.find('.bili-video-card__info--tit');
  const title = ($tit.attr('title') || $tit.text() || '').trim();
  if (!title) return null;

  // 取链接（优先不含广告追踪参数的主链接）
  let href = ($card.find('a[href*="/video/"]').first().attr('href') || '');
  href = href.replace(/^\/\//, 'https://');
  // 广告链接会带 creative_id / source_id / trackid 等参数，清洗掉
  if (href.includes('creative_id') || href.includes('source_id') || href.includes('trackid=')) {
    // 尝试从 href 中提取干净的 video 路径
    const m = href.match(/\/video\/([A-Za-z0-9]+)/);
    if (m) href = `https://www.bilibili.com/video/${m[1]}`;
    else return null; // 广告且无法清洗则跳过
  }

  // 提取 BV 号
  const bvMatch = href.match(/\/video\/([A-Za-z0-9]+)/);
  const bvid = bvMatch ? bvMatch[1] : '';

  // 作者
  const author = ($card.find('.bili-video-card__info--author').first().text() || '').trim();

  // 日期（"· 7月15日" 格式，当前年份或空）
  const dateText = ($card.find('.bili-video-card__info--date').first().text() || '').trim();

  // 播放量 & 弹幕/评论（两个 .bili-video-card__stats--item span）
  const statSpans = $card.find('.bili-video-card__stats--item span');
  const playText = statSpans.eq(0).text().trim();
  const danmakuText = statSpans.eq(1).text().trim();
  const playCount = parseCount(playText);
  const danmaku = parseCount(danmakuText);

  // 时长
  const duration = ($card.find('.bili-video-card__stats__duration').first().text() || '').trim();

  // 是否广告卡片（含 ad-creative SVG class）
  const isAd = $card.find('.bili-video-card__info--ad-creative').length > 0
            || $card.find('a[href*="creative_id"]').length > 0;

  return {
    id: bvid,
    bvid,
    title,
    url: href,
    author,
    duration,
    playCount,
    danmaku,
    dateText,
    isAd,
    category: 'video',
    categoryLabel: 'B站视频',
    mediaType: '视频',
  };
}

/** 解析 B站的简写数字："1.2万" → 12000, "452" → 452 */
function parseCount(s) {
  if (!s) return 0;
  const m = String(s).trim();
  const num = parseFloat(m);
  if (!Number.isFinite(num)) return 0;
  if (m.includes('万')) return Math.round(num * 10000);
  if (m.includes('亿')) return Math.round(num * 1e8);
  return Math.round(num);
}

/** 数字格式化：12000 → 1.2万, 452 → 452 */
function formatCount(n) {
  if (!n) return '';
  if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  return String(n);
}

/** HTTPS GET（绕过 Node fetch 的运营商劫持问题） */
function getHttps(urlStr, { headers = {}, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const opts = {
      hostname: u.hostname, path: u.pathname + u.search,
      headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml', ...headers },
      timeout: timeoutMs,
    };
    const req = https.get(opts, res => {
      // 跟随 302 重定向（最多 5 层）
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if ((opts._redirects || 0) > 5) { reject(new Error('redirect loop')); return; }
        const next = new URL(res.headers.location, urlStr).href;
        opts._redirects = (opts._redirects || 0) + 1;
        // 重新发起（opts 不支持 path，只能递归构造）
        getHttps(next, { headers, timeoutMs }).then(resolve).catch(reject);
        return;
      }
      const c = [];
      res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, html: Buffer.concat(c).toString('utf8') }));
    });
    req.on('error', reject);
    req.on('timeout', function() { this.destroy(); reject(new Error('timeout')); });
  });
}

async function searchBilibili(keyword, page = 1) {
  const params = new URLSearchParams({ keyword, page: String(page), order: 'total' });
  const url = `https://search.bilibili.com/all?${params.toString()}`;
  const { status, html } = await getHttps(url);
  if (status !== 200) throw new Error(`B站搜索页 HTTP ${status}`);
  const $ = cheerio.load(html);
  const items = [];
  $('.bili-video-card').each((i, el) => {
    const item = parseCard($, el);
    if (item && !item.isAd) items.push(item);
  });
  return items;
}

/**
 * 跑一轮 B站采集入库。
 */
async function runBilibiliSearch(opts = {}) {
  const pages = clamp(opts.pages || repo.getSetting('bilibili_pages', '3'), 1, 10, 3);
  const delayMs = clamp(opts.delayMs === undefined ? 800 : opts.delayMs, 200, 5000, 800);
  const maxQueries = clamp(opts.maxQueries || repo.getSetting('bilibili_max_queries', '30'), 1, 80, 30);

  const schemes = repo.listEnabledSchemes();
  const matchers = schemes.map(s => { try { return match.compile(s); } catch { return null; } }).filter(Boolean);
  const keywords = buildKeywordGroups(schemes).slice(0, maxQueries);

  const stats = {
    startedAt: new Date().toISOString(), queries: keywords.length, fetched: 0,
    inserted: 0, loose: 0, skipped: 0, errors: [], byCategory: {}, byKeyword: {},
  };

  for (const plan of keywords) {
    let items;
    try {
      items = await searchBilibili(plan.q, 1);
    } catch (e) {
      stats.errors.push(`${plan.q}: ${e.message}`);
      await sleep(delayMs);
      continue;
    }

    stats.fetched += items.length;
    stats.byKeyword[plan.q] = items.length;

    for (const item of items) {
      if (!item.url) { stats.skipped++; continue; }
      const hash = repo.articleHash(item.url, item.title);
      if (repo.articleExists(hash)) { stats.skipped++; continue; }

      const text = [item.title, `作者: ${item.author}`, item.categoryLabel, item.duration ? `时长: ${item.duration}` : ''].filter(Boolean).join('\n');
      const hits = match.matchAll(matchers, text, { includeLoose: true });
      const normText = match.normalizeText(text);
      const subjectKey = match.normalizeText(plan.subject || '');
      const accepted = hits.filter(h => h.level === 'strict' || (subjectKey && normText.includes(subjectKey)));
      if (!accepted.length) { stats.skipped++; continue; }

      const sent = sentiment.analyze(text);
      const loose = !accepted.some(h => h.level === 'strict');
      const ok = repo.insertArticle({
        hash,
        title: item.title || '（无标题）',
        url: item.url,
        summary: `${item.title} · ${item.author ? 'UP主: ' + item.author : ''}${item.duration ? ' · ' + item.duration : ''}${item.playCount ? ' · 播放 ' + formatCount(item.playCount) : ''}${item.dateText ? ' · ' + item.dateText : ''}`.slice(0, 800),
        content: text.slice(0, 4000),
        source_name: `B站·${item.categoryLabel}`,
        media_type: item.mediaType,
        author: item.author,
        published_at: null,  // 搜索卡片没有完整日期，后续可按需补详情页
        matched_schemes: accepted.map(h => String(h.schemeId)),
        sentiment: sent.sentiment, score: sent.score,
        hits: [...new Set(accepted.flatMap(h => h.hits))],
        sensitive: sent.sensitive,
        match_level: loose ? 'loose' : 'strict',
        collector: 'bilibili',
        // B站特有字段
        like_count: 0, play_count: item.playCount, comment_count: item.danmaku,
      });
      if (ok) {
        stats.inserted++;
        if (loose) stats.loose++;
        stats.byCategory[item.category] = (stats.byCategory[item.category] || 0) + 1;
      } else stats.skipped++;
    }
    await sleep(delayMs);
  }

  stats.finishedAt = new Date().toISOString();
  repo.setSetting('bilibili_last_run', stats.finishedAt);
  repo.setSetting('bilibili_last_result', JSON.stringify({
    inserted: stats.inserted, loose: stats.loose, fetched: stats.fetched,
    queries: stats.queries, errors: stats.errors.slice(0, 5),
    byCategory: stats.byCategory, byKeyword: stats.byKeyword,
  }));
  return stats;
}

function clamp(n, min, max, fallback) {
  const x = parseInt(n, 10);
  if (!Number.isFinite(x)) return fallback;
  return Math.min(max, Math.max(min, x));
}

function isEnabled() { return repo.getSetting('bilibili_enabled', 'true') === 'true'; }

module.exports = { runBilibiliSearch, isEnabled, buildKeywordGroups, parseCard, searchBilibili };
