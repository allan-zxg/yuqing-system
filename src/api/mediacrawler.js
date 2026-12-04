'use strict';
/** MediaCrawler 旁路检索 API：状态查询与手动触发（框架已就绪，扫码登录后即可使用） */
const express = require('express');
const repo = require('../store/repo');
const mc = require('../fetch/mediacrawler');

const router = express.Router();
let running = false;

function parseJson(text, def) {
  try { return text ? JSON.parse(text) : def; } catch (_) { return def; }
}

function statusView() {
  return {
    configured: !!repo.getSetting('mediacrawler_url', ''),
    enabled: mc.isEnabled(),
    platforms: mc.normalizePlatforms(repo.getSetting('mediacrawler_platforms', mc.DEFAULT_PLATFORMS.join(','))),
    keywords: mc.splitKeywords(repo.getSetting('mediacrawler_keywords', '')),
    limit: Number(repo.getSetting('mediacrawler_limit', '10')) || 10,
    max_items: Number(repo.getSetting('mediacrawler_max_items', '60')) || 60,
    interval_ms: Number(repo.getSetting('mediacrawler_interval_ms', '6000')) || 6000,
    daily_limit: Number(repo.getSetting('mediacrawler_daily_limit', '200')) || 200,
    with_detail: repo.getSetting('mediacrawler_with_detail', 'true') === 'true',
    with_comments: repo.getSetting('mediacrawler_with_comments', 'true') === 'true',
    last_run: repo.getSetting('mediacrawler_last_run', ''),
    last_result: parseJson(repo.getSetting('mediacrawler_last_result', ''), null),
    limiter: mc.limiterSnapshot(),
    running,
    note: '需先启动 MediaCrawler 旁路服务并完成扫码登录；采集严格限速，仅公开内容。',
  };
}

/** 拉取旁路实时状态（覆盖率 / 缓存 / 最近一次运行），旁路离线时降级返回 */
async function fetchSidecarStatus(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return { online: false, reason: '未配置旁路地址' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(base + '/status', { signal: ctrl.signal });
    if (!res.ok) return { online: false, reason: `HTTP ${res.status}` };
    const data = await res.json();
    return {
      online: true,
      lastRunAt: data.lastRunAt || null,
      lastError: data.lastError || null,
      coverage: data.coverage || {},
      lastCoverage: data.lastCoverage || {},
      cache: Array.isArray(data.cache) ? data.cache : [],
      plans: data.plans || null,
    };
  } catch (e) {
    return { online: false, reason: e.name === 'AbortError' ? '请求超时' : e.message };
  } finally {
    clearTimeout(timer);
  }
}

router.get('/status', async (_req, res) => {
  const baseUrl = repo.getSetting('mediacrawler_url', '');
  const sidecar = await fetchSidecarStatus(baseUrl);
  res.json({ ...statusView(), sidecar });
});

router.post('/run', async (req, res) => {
  if (running) return res.status(409).json({ error: '已有检索任务在运行，请稍候' });
  const baseUrl = String((req.body && req.body.baseUrl) || repo.getSetting('mediacrawler_url', '')).trim();
  if (!baseUrl) return res.status(400).json({ error: '未配置 MediaCrawler 旁路地址' });
  running = true;
  try {
    const r = await mc.runMediaCrawler(req.body || {});
    if (!r.ok) return res.status(400).json(r);
    res.json(r);
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    running = false;
  }
});

module.exports = router;
