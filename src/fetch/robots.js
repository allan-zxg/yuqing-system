'use strict';
/**
 * 抓取基础层：统一 UA、带重试与超时的取文、编码识别、域名级串行限速队列、robots.txt 合规检查。
 */
const iconv = require('iconv-lite');

const UA = 'Mozilla/5.0 (compatible; YQMonitor/1.0; +local-demo)';
const DEFAULT_HEADERS = {
  'User-Agent': UA,
  Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

const queues = new Map();
const robotsCache = new Map();

const sleep = ms => new Promise(r => setTimeout(r, ms));
function domainOf(url) { try { return new URL(url).host; } catch (_) { return ''; } }
function originOf(url) { try { return new URL(url).origin; } catch (_) { return ''; } }

/** 域名级串行队列：同域请求按最小间隔排队，避免触发限速 */
function enqueue(domain, task, minIntervalMs = 1000) {
  if (!queues.has(domain)) queues.set(domain, { chain: Promise.resolve(), last: 0 });
  const q = queues.get(domain);
  const run = q.chain.then(async () => {
    const wait = Math.max(0, q.last + minIntervalMs - Date.now());
    if (wait > 0) await sleep(wait);
    q.last = Date.now();
    return task();
  });
  q.chain = run.catch(() => { });
  return run;
}

/** 取文本：自动识别 UTF-8 / GBK，带超时与退避重试 */
async function fetchText(url, { timeout = 12000, retries = 2, headers = {} } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { ...DEFAULT_HEADERS, ...headers },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const ctype = res.headers.get('content-type') || '';
      const m = /charset=([\w-]+)/i.exec(ctype);
      let encoding = m ? m[1].toLowerCase() : '';
      if (!encoding) {
        const head = buf.slice(0, 400).toString('latin1');
        const xm = /encoding=["']([\w-]+)["']/i.exec(head);
        encoding = xm ? xm[1].toLowerCase() : 'utf-8';
      }
      if (encoding === 'gb2312' || encoding === 'gbk' || encoding === 'gb18030') {
        return iconv.decode(buf, 'gbk');
      }
      return buf.toString('utf8');
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(800 * (attempt + 1));
    }
  }
  throw lastErr;
}

/** 读取并解析 robots.txt 的 Crawl-delay 与 Disallow 规则 */
async function getRobots(origin) {
  if (!origin) return { crawlDelay: 0, disallow: [] };
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  const p = (async () => {
    try {
      const res = await fetch(`${origin}/robots.txt`, { headers: DEFAULT_HEADERS, signal: AbortSignal.timeout(8000) });
      if (!res.ok) return { crawlDelay: 0, disallow: [] };
      const txt = await res.text();
      const cd = /crawl-delay:\s*(\d+)/i.exec(txt);
      const disallow = txt.split(/\r?\n/).filter(l => /^disallow:/i.test(l.trim()))
        .map(l => l.trim().replace(/^disallow:\s*/i, '').trim()).filter(Boolean);
      return { crawlDelay: cd ? parseInt(cd[1], 10) : 0, disallow };
    } catch (_) {
      return { crawlDelay: 0, disallow: [] };
    }
  })();
  robotsCache.set(origin, p);
  return p;
}

/** 合规检查：路径是否被 robots 禁止 */
async function isAllowed(url) {
  const origin = originOf(url);
  if (!origin) return true;
  const r = await getRobots(origin);
  let path = '/';
  try { path = new URL(url).pathname; } catch (_) { path = '/'; }
  return !r.disallow.some(d => d !== '' && path.startsWith(d));
}

/** 该域名应使用的最小请求间隔（毫秒） */
async function minIntervalFor(url, fallbackMs = 60000) {
  const r = await getRobots(originOf(url));
  return Math.max(fallbackMs, (r.crawlDelay || 0) * 1000);
}

module.exports = { UA, DEFAULT_HEADERS, fetchText, enqueue, domainOf, originOf, getRobots, isAllowed, minIntervalFor, sleep };
