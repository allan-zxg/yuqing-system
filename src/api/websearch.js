'use strict';
/** 历史舆情全网检索（SearXNG） */
const express = require('express');
const repo = require('../store/repo');
const searxng = require('../fetch/searxng');

const router = express.Router();
let running = false;

function settingsView() {
  return {
    searxng_url: repo.getSetting('searxng_url', ''),
    web_search_enabled: repo.getSetting('web_search_enabled', 'false'),
    web_search_interval_min: repo.getSetting('web_search_interval_min', '60'),
    web_search_pages: repo.getSetting('web_search_pages', '2'),
    web_search_time_range: repo.getSetting('web_search_time_range', ''),
    web_search_sites: repo.getSetting('web_search_sites', searxng.DEFAULT_SITES.join(',')),
    web_search_max_queries: repo.getSetting('web_search_max_queries', '20'),
    last_run: repo.getSetting('web_search_last_run', ''),
    last_result: repo.getSetting('web_search_last_result', ''),
  };
}

router.get('/status', (req, res) => {
  const s = settingsView();
  let lastResult = null;
  try { lastResult = s.last_result ? JSON.parse(s.last_result) : null; } catch (_) {}
  const schemes = repo.listEnabledSchemes();
  const subjects = searxng.collectSubjects(schemes);
  const sites = searxng.parseSites(s.web_search_sites);
  res.json({
    configured: Boolean(s.searxng_url),
    enabled: s.web_search_enabled === 'true',
    settings: { ...s, last_result: undefined },
    lastResult,
    subjects: subjects.map(x => x.term),
    sites,
    planned_queries: searxng.buildQueries(subjects, sites, Number(s.web_search_max_queries) || 20, repo.listEnabledSearchQueries()).length,
    running,
  });
});

router.post('/run', async (req, res) => {
  if (running) return res.status(409).json({ error: '已有检索任务在运行，请稍后再试' });
  const body = req.body || {};
  running = true;
  try {
    const stats = await searxng.runWebSearch({
      base: body.base || undefined,
      pages: body.pages || undefined,
      timeRange: body.timeRange !== undefined ? body.timeRange : undefined,
      sites: body.sites || undefined,
      maxQueries: body.maxQueries || undefined,
      delayMs: body.delayMs !== undefined ? body.delayMs : undefined,
    });
    res.json({ ok: true, stats });
  } catch (e) {
    res.status(400).json({ error: e.message });
  } finally {
    running = false;
  }
});

router.get('/queries', (req, res) => res.json({ items: repo.listSearchQueries() }));

router.post('/queries', (req, res) => {
  const { keyword, site, platform } = req.body || {};
  if (!String(keyword || '').trim()) return res.status(400).json({ error: '请填写检索词' });
  res.json({ ok: true, item: repo.createSearchQuery({ keyword, site, platform }) });
});

router.delete('/queries/:id', (req, res) => {
  repo.deleteSearchQuery(Number(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
