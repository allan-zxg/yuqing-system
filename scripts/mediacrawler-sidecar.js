'use strict';
/**
 * MediaCrawler Node 旁路服务。
 *
 * 职责：
 *   1. 周期性调用 MediaCrawler CLI（Python）采集小红书/抖音等平台搜索结果；
 *   2. 读取其输出的 JSON/JSONL 文件，按 platform|keyword 缓存到内存；
 *   3. 对外暴露与 src/fetch/mediacrawler.js 约定一致的三个接口：
 *        POST /api/search   {platform, keyword, limit, page}
 *        GET  /api/detail   ?platform=&item_id=
 *        GET  /api/comments ?platform=&item_id=&level=&limit=
 *      主进程的 mediacrawler.js 直接命中缓存（毫秒级），真正的浏览器采集在本旁路异步完成。
 *
 * 采集计划与主进程共用同一套 DB 设置（mediacrawler_platforms / mediacrawler_keywords /
 * mediacrawler_interval_min / mediacrawler_max_notes），避免配置漂移。
 *
 * 登录：小红书/抖音需先扫码登录（cookies 持久化到 data/<platform>/）。首次请运行
 *   powershell -File scripts/start-mediacrawler.ps1
 * 完成扫码后，本旁路即可 headless 自动采集。
 */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const express = require('express');

const ROOT = path.resolve(__dirname, '..');
const repo = require(path.join(ROOT, 'src', 'store', 'repo'));

const PYTHON = process.env.MC_PYTHON || 'C:\\Users\\17588\\py312\\python.exe';
const MC_HOME = process.env.MC_HOME || 'C:\\Users\\17588\\mediacrawler\\MediaCrawler-main';
const PORT = parseInt(process.env.MC_PORT || '8100', 10);
const SAVE_BASE = process.env.MC_SAVE_BASE || path.join(MC_HOME, 'data', 'sidecar');
const HEADLESS = process.env.MC_HEADLESS || 'true';
// 是否在采集时抓取评论。默认 false：评论接口反爬严格，失败会让 main.py 在保存前崩溃（丢失整组笔记）。
// 主进程 src/fetch/mediacrawler.js 通过 /api/comments 单独取评论并带熔断，不依赖采集时评论。
// 如需采集时抓评论，设 MC_GET_COMMENT=true。
const GET_COMMENT = process.env.MC_GET_COMMENT || 'false';
// 相邻关键词采集之间的间隔（毫秒）。抖音等平台对连续快速搜索会限流（直接返回空结果而非报错），
// 适当拉开间隔可降低触发概率；设 0 关闭。默认 10s。
const CRAWL_INTERVAL_MS = Math.max(0, parseInt(process.env.MC_CRAWL_INTERVAL_MS || '10000', 10) || 0);
// 空结果/失败退避重试：平台限流时表现为「返回空」(抖音, exit 0) 或「抛异常」(小红书, exit 1)，
// 两者在旁路都体现为 0 条。退避一段时间后重试通常可恢复。设 MC_EMPTY_RETRY=0 关闭重试。
const EMPTY_RETRY = Math.max(0, parseInt(process.env.MC_EMPTY_RETRY || '2', 10) || 0);
const EMPTY_BACKOFF_MS = Math.max(5000, parseInt(process.env.MC_EMPTY_BACKOFF_MS || '120000', 10) || 120000);
// 连续 N 个关键词（含重试）仍为 0 条，判定为会话失效/持续限流，熔断当前平台本轮剩余关键词，避免空耗。
const EMPTY_BREAKER = Math.max(2, parseInt(process.env.MC_EMPTY_BREAKER || '2', 10) || 2);

// 主进程平台标识 → MediaCrawler 平台标识
const PLATFORM_MAP = {
  xhs: 'xhs', xiaohongshu: 'xhs', red: 'xhs',
  douyin: 'dy', dy: 'dy', tiktok: 'dy',
  bili: 'bili', bilibili: 'bili',
  wb: 'wb', weibo: 'wb',
  zhihu: 'zhihu',
  ks: 'ks', kuaishou: 'ks',
  tieba: 'tieba',
};

/** 内存缓存：key = "platform|keyword" → { items, crawledAt, runId, count } */
const cache = new Map();
let lastRunAt = '';
let lastError = '';

function mapPlatform(p) { return PLATFORM_MAP[String(p || '').toLowerCase()] || String(p || '').toLowerCase(); }

function slug(s) {
  return String(s || '').replace(/[^\w\u4e00-\u9fa5]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'kw';
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function readJsonFile(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}
function readJsonlFile(p) {
  const out = [];
  try {
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      try { out.push(JSON.parse(t)); } catch { /* skip malformed */ }
    }
  } catch { /* ignore */ }
  return out;
}

/** 从某次采集的输出目录中读取所有笔记/评论条目（纯函数，便于测试） */
function loadItemsFromDir(runDir, mcPlatform) {
  const items = [];
  if (!runDir || !fs.existsSync(runDir)) return items;
  // 候选子目录：优先 MC CLI 名（xhs/dy/...），同时扫描 runDir 下所有子目录。
  // MediaCrawler 实际写入的目录名是平台全名（如 CLI 传 dy → 落盘目录为 douyin），
  // 仅按 mcPlatform 查找会漏读，因此扫描全部含 json/jsonl 的子目录以兼容所有平台。
  const candidateBases = new Set();
  if (mcPlatform) candidateBases.add(path.join(runDir, mcPlatform));
  let topDirs = [];
  try { topDirs = fs.readdirSync(runDir, { withFileTypes: true }); } catch { /* ignore */ }
  for (const d of topDirs) {
    if (d.isDirectory()) candidateBases.add(path.join(runDir, d.name));
  }
  for (const base of candidateBases) {
    for (const sub of ['json', 'jsonl']) {
      const full = path.join(base, sub);
      if (!fs.existsSync(full)) continue;
      let files = [];
      try { files = fs.readdirSync(full); } catch { continue; }
      for (const f of files) {
        const fp = path.join(full, f);
        if (f.endsWith('.json')) {
          const data = readJsonFile(fp);
          if (Array.isArray(data)) items.push(...data);
          else if (data && typeof data === 'object') items.push(data);
        } else if (f.endsWith('.jsonl')) {
          items.push(...readJsonlFile(fp));
        }
      }
    }
  }
  return items;
}

function getPlans() {
  const platforms = String(repo.getSetting('mediacrawler_platforms', '')).split(/[,，\s]+/).filter(Boolean);
  const keywords = String(repo.getSetting('mediacrawler_keywords', '')).split(/[,，]+/).map(s => s.trim()).filter(Boolean);
  const interval = Math.max(10, parseInt(repo.getSetting('mediacrawler_interval_min', '60'), 10) || 60);
  const maxNotes = Math.max(1, parseInt(repo.getSetting('mediacrawler_max_notes', '20'), 10) || 20);
  return { platforms, keywords, interval, maxNotes };
}

function spawnAsync(cmd, args, opts) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d.toString(); });
    child.stderr.on('data', d => { out += d.toString(); });
    child.on('error', (e) => { resolve({ code: -1, error: e.message, output: out }); });
    child.on('close', (code) => resolve({ code, output: out }));
  });
}

async function crawlOne(platform, keyword, maxNotes) {
  const mcPlatform = mapPlatform(platform);
  if (!mcPlatform) return [];
  const runId = `${mcPlatform}_${slug(keyword)}_${Date.now()}`;
  const savePath = path.join(SAVE_BASE, runId);
  const args = [
    'main.py',
    '--platform', mcPlatform,
    '--type', 'search',
    '--keywords', keyword,
    '--save_data_option', 'json',
    '--get_comment', GET_COMMENT,
    '--get_sub_comment', 'false',
    '--get_media', 'false',
    '--headless', HEADLESS,
    '--crawler_max_notes_count', String(maxNotes),
    '--save_data_path', savePath,
  ];
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  const res = await spawnAsync(PYTHON, args, { cwd: MC_HOME, env });
  if (res.code !== 0) {
    lastError = `${platform}/${keyword} 退出码 ${res.code}: ${(res.output || '').slice(-300)}`;
    console.error(`[MC旁路] ${platform}/${keyword} 失败：${lastError}`);
  }
  const items = loadItemsFromDir(savePath, mcPlatform);
  cache.set(`${platform}|${keyword}`, { items, crawledAt: new Date().toISOString(), runId, count: items.length });
  console.log(`[MC旁路] ${platform}/${keyword} 采集 ${items.length} 条 (run=${runId})`);
  return items;
}

let lastCoverage = {};
function computeCoverage() {
  const { platforms, keywords } = getPlans();
  const out = {};
  for (const p of platforms) {
    let hit = 0;
    for (const kw of keywords) {
      const e = cache.get(`${p}|${kw}`);
      if (e && e.count > 0) hit++;
    }
    out[p] = { total: keywords.length, hit, miss: keywords.length - hit, rate: keywords.length ? +(hit / keywords.length).toFixed(2) : 0 };
  }
  return out;
}

/** 单个关键词采集，0 条时退避重试（覆盖限流空结果与崩溃退出两种情况） */
async function crawlWithRetry(platform, keyword, maxNotes) {
  let items = [];
  for (let attempt = 0; attempt <= EMPTY_RETRY; attempt++) {
    items = await crawlOne(platform, keyword, maxNotes);
    if (items.length > 0) break;
    if (attempt < EMPTY_RETRY) {
      const backoff = EMPTY_BACKOFF_MS * (attempt + 1);
      console.log(`[MC旁路] ${platform}/${keyword} 第${attempt + 1}次返回 0 条（疑似限流/会话异常），${(backoff / 1000).toFixed(0)}s 后退避重试`);
      await sleep(backoff);
    } else {
      console.log(`[MC旁路] ${platform}/${keyword} 经 ${EMPTY_RETRY + 1} 次仍为 0 条，记入本轮缺失`);
    }
  }
  return items;
}

async function runAllPlans() {
  const { platforms, keywords, maxNotes } = getPlans();
  if (!platforms.length || !keywords.length) {
    console.log('[MC旁路] 未配置 mediacrawler_platforms / mediacrawler_keywords，跳过本轮');
    return;
  }
  for (const p of platforms) {
    // 每轮打乱关键词顺序，避免限流时尾部关键词恒为同一批
    const order = shuffle(keywords);
    let consecutiveFails = 0;
    let first = true;
    for (const kw of order) {
      if (!first && CRAWL_INTERVAL_MS > 0) await sleep(CRAWL_INTERVAL_MS);
      first = false;
      try {
        const items = await crawlWithRetry(p, kw, maxNotes);
        consecutiveFails = items.length > 0 ? 0 : consecutiveFails + 1;
      } catch (e) {
        lastError = e.message;
        console.error('[MC旁路]', e.message);
        consecutiveFails += 1;
      }
      if (consecutiveFails >= EMPTY_BREAKER) {
        console.log(`[MC旁路] 平台 ${p} 连续 ${consecutiveFails} 个关键词为 0，疑似会话失效或持续限流，熔断本轮剩余关键词`);
        break;
      }
    }
  }
  lastRunAt = new Date().toISOString();
  lastCoverage = computeCoverage();
  console.log(`[MC旁路] 本轮完成 ${lastRunAt}，覆盖率=${JSON.stringify(lastCoverage)}`);
}

/* ---------------- HTTP 接口（与 mediacrawler.js 契约一致） ---------------- */

function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString(), lastRunAt, lastError }));
  app.get('/status', (_req, res) => {
    const entries = [];
    for (const [k, v] of cache.entries()) entries.push({ key: k, count: v.count, crawledAt: v.crawledAt });
    res.json({ ok: true, lastRunAt, lastError, plans: getPlans(), cache: entries, coverage: computeCoverage(), lastCoverage });
  });

  app.post('/api/search', (req, res) => {
    const { platform, keyword, limit = 50, page = 1 } = req.body || {};
    const key = `${platform}|${keyword}`;
    const entry = cache.get(key);
    const items = entry ? entry.items : [];
    const start = (page - 1) * limit;
    res.json({
      platform, keyword,
      items: items.slice(start, start + limit),
      total: items.length,
      cached_at: entry ? entry.crawledAt : null,
      cached: !!entry,
    });
  });

  app.get('/api/detail', (req, res) => {
    const { platform, item_id } = req.query;
    const id = String(item_id || '');
    let found = null;
    for (const v of cache.values()) {
      found = v.items.find(it => String(it.id || it.note_id || it.aweme_id || it.item_id || it.bvid || '') === id);
      if (found) break;
    }
    res.json({ item: found || null });
  });

  app.get('/api/comments', (req, res) => {
    const { platform, item_id, level = 1, limit = 50 } = req.query;
    const id = String(item_id || '');
    const comments = [];
    for (const v of cache.values()) {
      for (const it of v.items) {
        const isComment = it.comment_id != null || it.content != null && (it.note_id || it.aweme_id || it.item_id);
        const belongs = id ? String(it.note_id || it.aweme_id || it.item_id || it.parent_id || '') === id : true;
        if (isComment && belongs) comments.push(it);
        if (comments.length >= limit * 2) break;
      }
      if (comments.length >= limit * 2) break;
    }
    res.json({ items: comments.slice(0, Number(limit)), total: comments.length, level: Number(level) });
  });

  app.listen(PORT, () => {
    console.log(`[MC旁路] 监听 http://127.0.0.1:${PORT} （MC_HOME=${MC_HOME}）`);
    const { platforms, keywords, interval } = getPlans();
    console.log(`[MC旁路] 计划：平台=[${platforms.join(',')}] 关键词=[${keywords.join(',')}] 间隔=${interval}min`);
  });
  return app;
}

let loopTimer = null;
function startLoop() {
  const { interval } = getPlans();
  runAllPlans().catch(e => console.error('[MC旁路] 首轮采集异常:', e.message));
  loopTimer = setInterval(() => runAllPlans().catch(e => console.error('[MC旁路]', e.message)), interval * 60e3);
}

module.exports = { loadItemsFromDir, mapPlatform, cache, getPlans, crawlOne, startServer, startLoop, PLATFORM_MAP };

if (require.main === module) {
  if (!fs.existsSync(MC_HOME)) console.error(`[MC旁路] MC_HOME 不存在：${MC_HOME}`);
  startServer();
  startLoop();
}
