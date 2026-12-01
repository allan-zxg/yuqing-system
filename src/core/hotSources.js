'use strict';
/**
 * 真实平台热榜适配器。
 * 抓取与解析分离：parse* 为纯函数，便于单元测试；fetch* 负责网络请求。
 * 每个适配器返回 [{ title, url, heat }]，失败抛出异常，由 refreshAll 汇总为源状态；
 * 上层 hot.js 对失败平台回退演示数据，避免静默假数据。
 */
const TIMEOUT_MS = 10000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', ...headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  try { return JSON.parse(text); } catch (_) { throw new Error('返回内容不是 JSON'); }
}

/** 清理标题：去标签、还原常见实体、压缩空白、截断 */
function cleanTitle(v) {
  return String(v || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

function toHeat(v) {
  const n = Math.round(Number(v) || 0);
  return n > 0 ? n : 0;
}

/** 统一清洗、去重（平台内）并限制最多 50 条 */
function normalize(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const title = cleanTitle(r.title);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    out.push({ title, url: String(r.url || ''), heat: toHeat(r.heat) });
    if (out.length >= 50) break;
  }
  return out;
}

/* ---------------- 各平台解析（纯函数，供测试） ---------------- */

/** 微博热搜：data.realtime[] */
function parseWeibo(j) {
  const list = (j && j.data && j.data.realtime) || [];
  return normalize(list.filter(x => x && x.word && !x.is_ad).map((x, i) => ({
    title: x.word,
    heat: x.num || (1000000 - i * 20000),
    url: `https://s.weibo.com/weibo?q=%23${encodeURIComponent(x.word)}%23`,
  })));
}

/** 抖音热榜：word_list[] 或 data.word_list[] */
function parseDouyin(j) {
  const list = (j && (j.word_list || (j.data && j.data.word_list))) || [];
  return normalize(list.filter(x => x && x.word).map((x, i) => ({
    title: x.word,
    heat: x.hot_value || (1000000 - i * 20000),
    url: `https://www.douyin.com/search/${encodeURIComponent(x.word)}`,
  })));
}

/** B站热门搜索：data.trending.list[] */
function parseBilibili(j) {
  const list = (j && j.data && j.data.trending && j.data.trending.list) || [];
  return normalize(list.filter(x => x && x.show_name).map((x, i) => ({
    title: x.show_name,
    heat: x.heat_score || (900000 - i * 20000),
    url: `https://search.bilibili.com/all?keyword=${encodeURIComponent(x.show_name)}`,
  })));
}

/** 解析知乎热度文案，如「1479 万热度」「1.2 亿热度」 */
function parseZhihuHeat(text) {
  const m = String(text || '').match(/([\d.]+)\s*(万|亿)?/);
  if (!m) return 0;
  const n = Number(m[1]) || 0;
  if (m[2] === '亿') return Math.round(n * 1e8);
  if (m[2] === '万') return Math.round(n * 1e4);
  return Math.round(n);
}

/** 知乎热榜：data[].target / detail_text */
function parseZhihu(j) {
  const list = (j && j.data) || [];
  return normalize(list.filter(x => x && x.target && x.target.title).map((x, i) => {
    const target = x.target || {};
    let url = String(target.url || '')
      .replace('api.zhihu.com', 'www.zhihu.com')
      .replace('/questions/', '/question/');
    if (!url && target.id) url = `https://www.zhihu.com/question/${target.id}`;
    return {
      title: target.title,
      heat: parseZhihuHeat(x.detail_text) || (800000 - i * 20000),
      url,
    };
  }));
}

/** 今日头条热榜：data[] */
function parseToutiao(j) {
  const list = (j && j.data) || [];
  return normalize((Array.isArray(list) ? list : []).filter(x => x && x.Title).map((x, i) => ({
    title: x.Title,
    heat: x.HotValue || (950000 - i * 20000),
    url: x.Url || '',
  })));
}

/** 百度热搜：data.cards[].content[].content[]，无热度字段，按名次折算 */
function parseBaidu(j) {
  const cards = (j && j.data && j.data.cards) || [];
  const rows = [];
  for (const card of cards) {
    const groups = Array.isArray(card && card.content) ? card.content : [];
    for (const group of groups) {
      const list = Array.isArray(group && group.content)
        ? group.content
        : (group && group.word ? [group] : []);
      for (const it of list) {
        if (it && it.word) rows.push({ word: it.word, url: it.url || '' });
      }
    }
  }
  return normalize(rows.map((x, i) => ({
    title: x.word,
    heat: Math.max(10000, 1100000 - i * 25000),
    url: x.url,
  })));
}

/* ---------------- 网络抓取 ---------------- */

async function fetchWeibo() {
  const j = await fetchJson('https://weibo.com/ajax/side/hotSearch', { Referer: 'https://weibo.com/' });
  return parseWeibo(j);
}

async function fetchDouyin() {
  const j = await fetchJson('https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/', { Referer: 'https://www.douyin.com/' });
  return parseDouyin(j);
}

async function fetchBilibili() {
  const j = await fetchJson('https://api.bilibili.com/x/web-interface/search/square?limit=30', { Referer: 'https://www.bilibili.com/' });
  return parseBilibili(j);
}

async function fetchZhihu() {
  const j = await fetchJson('https://api.zhihu.com/topstory/hot-lists/total?limit=30');
  return parseZhihu(j);
}

async function fetchToutiao() {
  const j = await fetchJson('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc', { Referer: 'https://www.toutiao.com/' });
  return parseToutiao(j);
}

async function fetchBaidu() {
  const j = await fetchJson('https://top.baidu.com/api/board?platform=wise&tab=realtime', { Referer: 'https://top.baidu.com/' });
  return parseBaidu(j);
}

const ADAPTERS = [
  { platform: 'weibo', name: '微博', fn: fetchWeibo },
  { platform: 'douyin', name: '抖音', fn: fetchDouyin },
  { platform: 'bilibili', name: 'B站', fn: fetchBilibili },
  { platform: 'zhihu', name: '知乎', fn: fetchZhihu },
  { platform: 'toutiao', name: '今日头条', fn: fetchToutiao },
  { platform: 'baidu', name: '百度', fn: fetchBaidu },
];

/**
 * 并行抓取全部真实榜单。
 * @param {Array} adapters 适配器列表，默认使用内置 6 个平台（便于测试注入）
 * @returns {Promise<{items:Array, sources:Array}>}
 */
async function refreshAll(adapters = ADAPTERS) {
  const results = await Promise.all(adapters.map(async a => {
    const t0 = Date.now();
    try {
      const items = await a.fn();
      if (!items.length) throw new Error('接口返回空列表');
      return { platform: a.platform, name: a.name, ok: true, count: items.length, items, error: '', ms: Date.now() - t0 };
    } catch (e) {
      return { platform: a.platform, name: a.name, ok: false, count: 0, items: [], error: e.message || '抓取失败', ms: Date.now() - t0 };
    }
  }));

  const items = [];
  for (const r of results) {
    for (const it of r.items) items.push({ platform: r.platform, ...it });
  }
  return {
    items,
    sources: results.map(({ items: _items, ...rest }) => rest),
  };
}

module.exports = {
  refreshAll,
  ADAPTERS,
  parseWeibo,
  parseDouyin,
  parseBilibili,
  parseZhihu,
  parseZhihuHeat,
  parseToutiao,
  parseBaidu,
  normalize,
  cleanTitle,
};
