'use strict';
/** 数据访问层：schemes / articles / alerts / sources / users / sessions / pushes */
const crypto = require('crypto');
const { all, get, run, tx, getSetting, setSetting } = require('./db');

const now = () => new Date().toISOString();
const J = (v, d) => { try { return JSON.parse(v); } catch (_) { return d; } };

/* ---------------- 用户与会话 ---------------- */

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function createUser(username, password, displayName = '', role = 'user', createdBy = '') {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(password, salt);
  run(`INSERT INTO users(username, salt, hash, display_name, role, enabled, created_by, created_at)
       VALUES(?,?,?,?,?,1,?,?)`,
    username, salt, hash, displayName || username, role, createdBy, now());
  return get('SELECT id, username, display_name, role, enabled, created_by, created_at FROM users WHERE username = ?', username);
}

function verifyUser(username, password) {
  const u = get('SELECT * FROM users WHERE username = ?', username);
  if (!u) return null;
  if (u.enabled === 0) return { disabled: true };
  const calc = Buffer.from(hashPassword(password, u.salt), 'hex');
  const stored = Buffer.from(u.hash, 'hex');
  if (calc.length !== stored.length) return null;
  if (!crypto.timingSafeEqual(calc, stored)) return null;
  run('UPDATE users SET last_login_at = ? WHERE id = ?', now(), u.id);
  return { id: u.id, username: u.username, displayName: u.display_name, role: u.role || 'user' };
}

function updatePassword(userId, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  run('UPDATE users SET salt = ?, hash = ? WHERE id = ?', salt, hashPassword(password, salt), userId);
}

function countUsers() {
  return get('SELECT COUNT(*) AS c FROM users').c;
}

function createSession(userId, ttlMs = 7 * 24 * 3600 * 1000) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + ttlMs).toISOString();
  run('INSERT INTO sessions(token, user_id, created_at, expires_at) VALUES(?,?,?,?)', token, userId, now(), expires);
  return { token, expiresAt: expires };
}

function getSession(token) {
  if (!token) return null;
  const s = get('SELECT * FROM sessions WHERE token = ?', token);
  if (!s) return null;
  if (new Date(s.expires_at).getTime() < Date.now()) {
    run('DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  const u = get('SELECT id, username, display_name, role, enabled FROM users WHERE id = ?', s.user_id);
  if (!u) return null;
  if (u.enabled === 0) { run('DELETE FROM sessions WHERE user_id = ?', u.id); return null; }
  return {
    token: s.token, userId: u.id, username: u.username,
    displayName: u.display_name, role: u.role || 'user',
  };
}

/* ---------------- 账号分配（角色管理） ---------------- */

function listUsers() {
  return all(`SELECT id, username, display_name, role, enabled, created_by, created_at, last_login_at
              FROM users ORDER BY CASE role WHEN 'developer' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, id`);
}

function getUserById(id) {
  return get('SELECT id, username, display_name, role, enabled, created_by, created_at, last_login_at FROM users WHERE id = ?', id);
}

function getUserByName(username) {
  return get('SELECT id, username, display_name, role, enabled FROM users WHERE username = ?', username);
}

function setUserEnabled(id, enabled) {
  run('UPDATE users SET enabled = ? WHERE id = ?', enabled ? 1 : 0, id);
  if (!enabled) run('DELETE FROM sessions WHERE user_id = ?', id);
}

function setUserDisplayName(id, name) {
  run('UPDATE users SET display_name = ? WHERE id = ?', name, id);
}

function setUserRole(id, role) {
  run('UPDATE users SET role = ? WHERE id = ?', role, id);
}

function deleteUser(id) {
  run('DELETE FROM sessions WHERE user_id = ?', id);
  run('DELETE FROM users WHERE id = ?', id);
}

function countUsersByRole(role) {
  return get('SELECT COUNT(*) AS c FROM users WHERE role = ?', role).c;
}

function deleteSession(token) { run('DELETE FROM sessions WHERE token = ?', token); }
function purgeExpiredSessions() { run('DELETE FROM sessions WHERE expires_at < ?', now()); }

/* ---------------- 数据源 ---------------- */

const DEFAULT_SOURCES = [
  { name: '中新网·教育', url: 'https://www.chinanews.com.cn/rss/edu.xml', category: '教育', crawl_delay: 60 },
  { name: '中新网·滚动', url: 'https://www.chinanews.com.cn/rss/scroll-news.xml', category: '综合', crawl_delay: 60 },
  { name: '人民网·教育', url: 'http://edu.people.com.cn/rss/edu.xml', category: '教育', crawl_delay: 120 },
  { name: '人民网·社会', url: 'http://society.people.com.cn/rss/society.xml', category: '社会', crawl_delay: 120 },
  { name: '人民网·政治', url: 'http://politics.people.com.cn/rss/politics.xml', category: '时政', crawl_delay: 120 },
  { name: '人民网·财经', url: 'http://finance.people.com.cn/rss/finance.xml', category: '财经', crawl_delay: 120 },
  { name: '少数派', url: 'https://sspai.com/feed', category: '科技', crawl_delay: 90 },
];

function seedSources() {
  tx(() => {
    for (const s of DEFAULT_SOURCES) {
      run(`INSERT INTO sources(name, url, type, category, crawl_delay) VALUES(?,?, 'rss', ?, ?)
           ON CONFLICT(url) DO NOTHING`, s.name, s.url, s.category, s.crawl_delay);
    }
  });
}

function listSources() { return all('SELECT * FROM sources ORDER BY id'); }

function addSource({ name, url, category = '综合', crawl_delay = 60 }) {
  run("INSERT INTO sources(name, url, type, category, crawl_delay) VALUES(?,?, 'rss', ?, ?)",
    name, url, category, crawl_delay);
  return get('SELECT * FROM sources WHERE url = ?', url);
}
function toggleSource(id, enabled) { run('UPDATE sources SET enabled = ? WHERE id = ?', enabled ? 1 : 0, id); }
function deleteSource(id) { run('DELETE FROM sources WHERE id = ?', id); }
function markSourceRun(id, status, count, pubAt) {
  run('UPDATE sources SET last_run_at = ?, last_status = ?, last_count = ?, last_pub_at = COALESCE(?, last_pub_at) WHERE id = ?',
    now(), status, count, pubAt, id);
}

/* ---------------- 监测方案 ---------------- */

function parseScheme(row) {
  if (!row) return null;
  return {
    ...row,
    subject: J(row.subject, []),
    keywords: J(row.keywords, []),
    groups: J(row.groups, []),
    excludes: J(row.excludes, []),
    ambiguous: J(row.ambiguous, []),
    enabled: !!row.enabled,
  };
}

function listSchemes() { return all('SELECT * FROM schemes ORDER BY id').map(parseScheme); }
function getScheme(id) { return parseScheme(get('SELECT * FROM schemes WHERE id = ?', id)); }
function listEnabledSchemes() { return all('SELECT * FROM schemes WHERE enabled = 1 ORDER BY id').map(parseScheme); }

function createScheme(s) {
  run(`INSERT INTO schemes(name, subject, keywords, industry, groups, excludes, ambiguous, enabled, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    s.name, JSON.stringify(s.subject || []), JSON.stringify(s.keywords || []), s.industry || '', JSON.stringify(s.groups || []),
    JSON.stringify(s.excludes || []), JSON.stringify(s.ambiguous || []), s.enabled === false ? 0 : 1, now(), now());
  return get('SELECT * FROM schemes ORDER BY id DESC LIMIT 1');
}

function updateScheme(id, s) {
  run(`UPDATE schemes SET name = ?, subject = ?, keywords = ?, industry = ?, groups = ?, excludes = ?, ambiguous = ?, enabled = ?, updated_at = ? WHERE id = ?`,
    s.name, JSON.stringify(s.subject || []), JSON.stringify(s.keywords || []), s.industry || '', JSON.stringify(s.groups || []),
    JSON.stringify(s.excludes || []), JSON.stringify(s.ambiguous || []), s.enabled === false ? 0 : 1, now(), id);
}
function deleteScheme(id) { run('DELETE FROM schemes WHERE id = ?', id); }
function toggleScheme(id, enabled) { run('UPDATE schemes SET enabled = ?, updated_at = ? WHERE id = ?', enabled ? 1 : 0, now(), id); }

/* ---------------- 文章 ---------------- */

function articleHash(url, title) {
  return crypto.createHash('sha1').update(String(url || '') + '|' + String(title || '')).digest('hex');
}

function insertArticle(a) {
  const hash = a.hash || articleHash(a.url, a.title);
  const r = run(`INSERT OR IGNORE INTO articles
    (hash, title, url, source_id, source_name, media_type, author, summary, content,
     published_at, fetched_at, matched_schemes, sentiment, score, hits, sensitive, match_level, collector)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    hash, a.title, a.url || '', a.source_id || null, a.source_name || '', a.media_type || '新闻',
    a.author || '', a.summary || '', a.content || '', a.published_at || now(), now(),
    JSON.stringify(a.matched_schemes || []), a.sentiment || 'neutral', a.score || 0,
    JSON.stringify(a.hits || []), a.sensitive ? 1 : 0,
    a.match_level === 'loose' ? 'loose' : 'strict', a.collector || '');
  return r.changes > 0;
}

function parseArticle(row) {
  if (!row) return null;
  return {
    ...row,
    matched_schemes: J(row.matched_schemes, []),
    hits: J(row.hits, []),
    sensitive: !!row.sensitive,
    favorite: !!row.favorite,
  };
}

function listArticles({ scheme, sentiment, mediaType, keyword, since, favorite, matchLevel, sensitive, limit = 50, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (scheme) { where.push(`matched_schemes LIKE ?`); params.push(`%"${scheme}"%`); }
  if (sentiment) { where.push('sentiment = ?'); params.push(sentiment); }
  if (mediaType) { where.push('media_type = ?'); params.push(mediaType); }
  if (keyword) { where.push('(title LIKE ? OR summary LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
  if (since) { where.push('published_at >= ?'); params.push(since); }
  if (favorite) { where.push('id IN (SELECT article_id FROM favorites)'); }
  if (matchLevel) { where.push('match_level = ?'); params.push(matchLevel); }
  if (sensitive) { where.push('sensitive = 1'); }
  const sql = `SELECT a.*, (SELECT 1 FROM favorites f WHERE f.article_id = a.id) AS favorite
               FROM articles a ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY published_at DESC LIMIT ? OFFSET ?`;
  params.push(limit, offset);
  return all(sql, ...params).map(parseArticle);
}

function countArticles(opts = {}) {
  const where = [];
  const params = [];
  if (opts.scheme) { where.push('matched_schemes LIKE ?'); params.push(`%"${opts.scheme}"%`); }
  if (opts.sentiment) { where.push('sentiment = ?'); params.push(opts.sentiment); }
  if (opts.mediaType) { where.push('media_type = ?'); params.push(opts.mediaType); }
  if (opts.keyword) { where.push('(title LIKE ? OR summary LIKE ?)'); params.push(`%${opts.keyword}%`, `%${opts.keyword}%`); }
  if (opts.since) { where.push('published_at >= ?'); params.push(opts.since); }
  if (opts.favorite) { where.push('id IN (SELECT article_id FROM favorites)'); }
  if (opts.matchLevel) { where.push('match_level = ?'); params.push(opts.matchLevel); }
  if (opts.sensitive) { where.push('sensitive = 1'); }
  const sql = `SELECT COUNT(*) AS c FROM articles ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  return get(sql, ...params).c;
}

function getArticle(id) { return parseArticle(get('SELECT * FROM articles WHERE id = ?', id)); }
function updateArticleSentiment(id, sentiment, score) {
  run('UPDATE articles SET sentiment = ?, score = ? WHERE id = ?', sentiment, score, id);
}
function articleExists(hash) { return !!get('SELECT 1 AS x FROM articles WHERE hash = ?', hash); }
function getArticleIdByHash(hash) {
  const r = get('SELECT id FROM articles WHERE hash = ?', hash);
  return r ? r.id : null;
}

function overview(sinceIso) {
  const base = sinceIso ? 'WHERE published_at >= ?' : '';
  const p = sinceIso ? [sinceIso] : [];
  const total = get(`SELECT COUNT(*) AS c FROM articles ${base}`, ...p).c;
  const bySentiment = { positive: 0, neutral: 0, negative: 0 };
  for (const r of all(`SELECT sentiment, COUNT(*) AS c FROM articles ${base} GROUP BY sentiment`, ...p)) {
    bySentiment[r.sentiment] = r.c;
  }
  const sensitiveCount = get(`SELECT COUNT(*) AS c FROM articles ${base ? base + ' AND' : 'WHERE'} sensitive = 1`, ...p).c;
  const alertCount = get('SELECT COUNT(*) AS c FROM alerts').c;
  const schemeCount = get('SELECT COUNT(*) AS c FROM schemes WHERE enabled = 1').c;
  const sourceCount = get('SELECT COUNT(*) AS c FROM sources WHERE enabled = 1').c;
  return { total, bySentiment, sensitiveCount, alertCount, schemeCount, sourceCount };
}

/** 近 N 小时情感趋势；超过 72 小时按天聚合，最长支持 180 天 */
function trend(hours = 24) {
  const capped = Math.min(4320, Math.max(1, hours));
  const since = new Date(Date.now() - capped * 3600 * 1000).toISOString();
  const byDay = capped > 72;
  const bucketLen = byDay ? 10 : 13;
  const rows = all(`SELECT substr(published_at, 1, ${bucketLen}) AS bucket, sentiment, COUNT(*) AS c
                    FROM articles WHERE published_at >= ? GROUP BY bucket, sentiment`, since);
  const map = new Map();
  if (byDay) {
    const days = Math.min(180, Math.ceil(capped / 24));
    for (let i = days - 1; i >= 0; i--) {
      const key = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
      map.set(key, { bucket: key, positive: 0, neutral: 0, negative: 0 });
    }
  } else {
    for (let i = capped - 1; i >= 0; i--) {
      const key = new Date(Date.now() - i * 3600e3).toISOString().slice(0, 13);
      map.set(key, { bucket: key, positive: 0, neutral: 0, negative: 0 });
    }
  }
  for (const r of rows) {
    if (!map.has(r.bucket)) map.set(r.bucket, { bucket: r.bucket, positive: 0, neutral: 0, negative: 0 });
    map.get(r.bucket)[r.sentiment] = r.c;
  }
  return [...map.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
}

function sourceDistribution(limit = 8, sinceIso) {
  const where = sinceIso ? 'WHERE published_at >= ?' : '';
  const p = sinceIso ? [sinceIso] : [];
  return all(`SELECT source_name AS name, media_type, COUNT(*) AS value FROM articles
              ${where} GROUP BY source_name ORDER BY value DESC LIMIT ?`, ...p, limit);
}

function mediaDistribution(sinceIso) {
  const where = sinceIso ? 'WHERE published_at >= ?' : '';
  const p = sinceIso ? [sinceIso] : [];
  return all(`SELECT media_type AS name, COUNT(*) AS value FROM articles ${where}
              GROUP BY media_type ORDER BY value DESC`, ...p);
}

function topNegative(limit = 10, sinceIso) {
  const where = ["sentiment = 'negative'"];
  const p = [];
  if (sinceIso) { where.push('published_at >= ?'); p.push(sinceIso); }
  return all(`SELECT id, title, url, source_name, published_at, score FROM articles
              WHERE ${where.join(' AND ')} ORDER BY published_at DESC LIMIT ?`, ...p, limit);
}

/** 命中关键词 TOP（从 hits JSON 统计） */
function topKeywords(limit = 12, sinceIso) {
  const where = sinceIso ? 'WHERE published_at >= ?' : '';
  const p = sinceIso ? [sinceIso] : [];
  const rows = all(`SELECT hits FROM articles ${where}`, ...p);
  const counter = new Map();
  for (const r of rows) {
    for (const h of J(r.hits, [])) {
      const term = typeof h === 'string' ? h : h.term;
      if (term) counter.set(term, (counter.get(term) || 0) + 1);
    }
  }
  return [...counter.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
    .map(([name, value]) => ({ name, value }));
}

/** 观点聚合：按分析词分组命中计数（近似聚类） */
function opinionClusters(limit = 10, sinceIso) {
  return topKeywords(limit, sinceIso).map(k => ({ topic: k.name, count: k.value }));
}

/* ---------------- 收藏 ---------------- */

function toggleFavorite(articleId) {
  const existed = get('SELECT 1 AS x FROM favorites WHERE article_id = ?', articleId);
  if (existed) { run('DELETE FROM favorites WHERE article_id = ?', articleId); return false; }
  run('INSERT INTO favorites(article_id, created_at) VALUES(?,?)', articleId, now());
  return true;
}
function listFavorites() {
  return all(`SELECT a.*, 1 AS favorite FROM articles a
              JOIN favorites f ON f.article_id = a.id ORDER BY f.created_at DESC`).map(parseArticle);
}

/* ---------------- 预警规则与记录 ---------------- */

function parseRule(row) {
  if (!row) return null;
  return { ...row, sentiments: J(row.sentiments, ['negative']), media_types: J(row.media_types, []), recipients: J(row.recipients, []), enabled: !!row.enabled };
}

function listRules() { return all('SELECT * FROM alert_rules ORDER BY id').map(parseRule); }
function getRule(id) { return parseRule(get('SELECT * FROM alert_rules WHERE id = ?', id)); }
function listEnabledRules() { return all('SELECT * FROM alert_rules WHERE enabled = 1 ORDER BY id').map(parseRule); }

function createRule(r) {
  run(`INSERT INTO alert_rules(scheme_id, enabled, level, sentiments, media_types, frequency, threshold, recipients, created_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    r.scheme_id || null, r.enabled === false ? 0 : 1, r.level || '中', JSON.stringify(r.sentiments || ['negative']),
    JSON.stringify(r.media_types || []), r.frequency || 'realtime', r.threshold || 1,
    JSON.stringify(r.recipients || []), now());
  return get('SELECT * FROM alert_rules ORDER BY id DESC LIMIT 1');
}
function updateRule(id, r) {
  run(`UPDATE alert_rules SET scheme_id = ?, enabled = ?, level = ?, sentiments = ?, media_types = ?, frequency = ?, threshold = ?, recipients = ? WHERE id = ?`,
    r.scheme_id || null, r.enabled === false ? 0 : 1, r.level || '中', JSON.stringify(r.sentiments || ['negative']),
    JSON.stringify(r.media_types || []), r.frequency || 'realtime', r.threshold || 1,
    JSON.stringify(r.recipients || []), id);
}
function deleteRule(id) { run('DELETE FROM alert_rules WHERE id = ?', id); }

function createAlert(a) {
  run(`INSERT INTO alerts(article_id, scheme_id, rule_id, level, title, url, sentiment, score, reason, manual, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    a.article_id || null, a.scheme_id || null, a.rule_id || null, a.level || '中', a.title || '', a.url || '',
    a.sentiment || 'neutral', a.score || 0, a.reason || '', a.manual ? 1 : 0, now());
  return get('SELECT * FROM alerts ORDER BY id DESC LIMIT 1');
}

function listAlerts({ manual, limit = 100 } = {}) {
  const where = [];
  const params = [];
  if (manual !== undefined) { where.push('manual = ?'); params.push(manual ? 1 : 0); }
  params.push(limit);
  return all(`SELECT * FROM alerts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`, ...params);
}
function countAlertsSince(iso) { return get('SELECT COUNT(*) AS c FROM alerts WHERE created_at >= ?', iso).c; }
function alertExistsForArticle(articleId, ruleId) {
  return !!get('SELECT 1 AS x FROM alerts WHERE article_id = ? AND rule_id = ? AND created_at >= ?',
    articleId, ruleId, new Date(Date.now() - 24 * 3600 * 1000).toISOString());
}

/* ---------------- 推送记录 ---------------- */

function insertPush(p) {
  run('INSERT INTO pushes(alert_id, channel, target, status, error, created_at) VALUES(?,?,?,?,?,?)',
    p.alert_id || null, p.channel, p.target || '', p.status, p.error || '', now());
}
function listPushes(limit = 50) { return all('SELECT * FROM pushes ORDER BY id DESC LIMIT ?', limit); }

/* ---------------- 自定义词典 ---------------- */

function addCustomTerm(term, polarity, kind = 'sentiment') {
  run(`INSERT INTO custom_lexicon(term, polarity, kind) VALUES(?,?,?)
       ON CONFLICT(term, kind) DO UPDATE SET polarity = excluded.polarity`, term, polarity, kind);
}
function listCustomTerms() { return all('SELECT * FROM custom_lexicon ORDER BY id DESC'); }

/* ---------------- 多平台内容 ---------------- */

function platformHash(platform, postId, content) {
  return crypto.createHash('sha1')
    .update(`${platform}|${postId || ''}|${content || ''}`).digest('hex');
}

function insertPlatformContent(p) {
  const hash = p.hash || platformHash(p.platform, p.post_id, `${p.title || ''}${p.content || ''}`);
  const r = run(`INSERT OR IGNORE INTO platform_contents
    (platform, post_id, post_url, author_name, author_id, title, content, media_type,
     interaction, location_name, latitude, longitude, published_at, fetched_at,
     sentiment, score, sensitive, violation, matched_schemes, severity, severity_score,
     severity_reason, severity_notified, hash, deleted)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    p.platform, p.post_id || '', p.post_url || '', p.author_name || '', p.author_id || '',
    p.title || '', p.content || '', p.media_type || '图文',
    JSON.stringify(p.interaction || {}),
    p.location_name || '', p.latitude || null, p.longitude || null,
    p.published_at || now(), now(),
    p.sentiment || 'neutral', p.score || 0,
    p.sensitive ? 1 : 0, p.violation || '',
    JSON.stringify(p.matched_schemes || []),
    p.severity || 'normal', p.severity_score || 0,
    p.severity_reason || '', p.severity_notified ? 1 : 0,
    hash, p.deleted ? 1 : 0);
  return r.changes > 0;
}

function listPlatformContents({ platform, platforms, sentiment, severity, keyword, location, lat, lng, radiusKm, since, until, sort = 'priority', limit = 50, offset = 0 } = {}) {
  const where = ['deleted = 0'];
  const params = [];
  if (platform) { where.push('platform = ?'); params.push(platform); }
  if (Array.isArray(platforms) && platforms.length) {
    where.push(`platform IN (${platforms.map(() => '?').join(',')})`);
    params.push(...platforms);
  }
  if (sentiment) { where.push('sentiment = ?'); params.push(sentiment); }
  if (severity) { where.push('severity = ?'); params.push(severity); }
  if (keyword) { where.push('(title LIKE ? OR content LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
  if (location) { where.push('location_name LIKE ?'); params.push(`%${location}%`); }
  if (since) { where.push('published_at >= ?'); params.push(since); }
  if (until) { where.push('published_at <= ?'); params.push(until); }
  if (lat && lng && radiusKm) {
    // 简化的距离筛选：先用 bounding box 粗筛，再计算精确距离
    const latDelta = radiusKm / 111;
    const lngDelta = radiusKm / (111 * Math.cos(lat * Math.PI / 180));
    where.push('latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?');
    params.push(lat - latDelta, lat + latDelta, lng - lngDelta, lng + lngDelta);
  }
  params.push(limit, offset);
  // 默认按“本校关键词命中优先 → 严重等级优先 → 抖音/小红书优先 → 最新发布”排序
  const order = sort === 'time'
    ? 'published_at DESC'
    : `CASE WHEN COALESCE(matched_schemes, '') NOT IN ('', '[]') THEN 0 ELSE 1 END,
       CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,
       CASE platform WHEN 'douyin' THEN 0 WHEN 'xiaohongshu' THEN 1 ELSE 2 END,
       published_at DESC`;
  const sql = `SELECT * FROM platform_contents WHERE ${where.join(' AND ')}
               ORDER BY ${order} LIMIT ? OFFSET ?`;
  return all(sql, ...params).map(r => ({
    ...r, interaction: J(r.interaction, {}),
    matched_schemes: J(r.matched_schemes, []),
  }));
}

function countPlatformContents(opts = {}) {
  const where = ['deleted = 0'];
  const params = [];
  if (opts.platform) { where.push('platform = ?'); params.push(opts.platform); }
  if (Array.isArray(opts.platforms) && opts.platforms.length) {
    where.push(`platform IN (${opts.platforms.map(() => '?').join(',')})`);
    params.push(...opts.platforms);
  }
  if (opts.sentiment) { where.push('sentiment = ?'); params.push(opts.sentiment); }
  if (opts.severity) { where.push('severity = ?'); params.push(opts.severity); }
  if (opts.keyword) { where.push('(title LIKE ? OR content LIKE ?)'); params.push(`%${opts.keyword}%`, `%${opts.keyword}%`); }
  if (opts.location) { where.push('location_name LIKE ?'); params.push(`%${opts.location}%`); }
  if (opts.since) { where.push('published_at >= ?'); params.push(opts.since); }
  if (opts.until) { where.push('published_at <= ?'); params.push(opts.until); }
  const sql = `SELECT COUNT(*) AS c FROM platform_contents WHERE ${where.join(' AND ')}`;
  return get(sql, ...params).c;
}

function getPlatformContent(id) {
  const r = get('SELECT * FROM platform_contents WHERE id = ?', id);
  if (!r) return null;
  return { ...r, interaction: J(r.interaction, {}), matched_schemes: J(r.matched_schemes, []) };
}

function markPlatformContentDeleted(id) {
  run('UPDATE platform_contents SET deleted = 1 WHERE id = ?', id);
}

function platformOverview(sinceIso, platforms) {
  const where = ['deleted = 0'];
  const p = [];
  if (sinceIso) { where.push('published_at >= ?'); p.push(sinceIso); }
  if (Array.isArray(platforms) && platforms.length) {
    where.push(`platform IN (${platforms.map(() => '?').join(',')})`);
    p.push(...platforms);
  }
  const base = `WHERE ${where.join(' AND ')}`;
  const total = get(`SELECT COUNT(*) AS c FROM platform_contents ${base}`, ...p).c;
  const bySentiment = { positive: 0, neutral: 0, negative: 0 };
  for (const r of all(`SELECT sentiment, COUNT(*) AS c FROM platform_contents ${base} GROUP BY sentiment`, ...p)) {
    bySentiment[r.sentiment] = r.c;
  }
  const sensitiveCount = get(`SELECT COUNT(*) AS c FROM platform_contents ${base} AND sensitive = 1`, ...p).c;
  const violationCount = get(`SELECT COUNT(*) AS c FROM platform_contents ${base} AND violation != ''`, ...p).c;
  const byPlatform = all(`SELECT platform, COUNT(*) AS c FROM platform_contents ${base} GROUP BY platform`, ...p);
  const bySeverity = { critical: 0, high: 0, normal: 0 };
  for (const r of all(`SELECT severity, COUNT(*) AS c FROM platform_contents ${base} GROUP BY severity`, ...p)) {
    bySeverity[r.severity] = r.c;
  }
  return { total, bySentiment, sensitiveCount, violationCount, byPlatform, bySeverity };
}

/* ---------------- 严重舆情通知 ---------------- */

function listUnnotifiedSevere(limit = 20) {
  return all(`SELECT * FROM platform_contents
              WHERE deleted = 0 AND severity = 'critical' AND severity_notified = 0
              ORDER BY published_at DESC LIMIT ?`, limit)
    .map(r => ({ ...r, interaction: J(r.interaction, {}), matched_schemes: J(r.matched_schemes, []) }));
}

function markSeverityNotified(ids) {
  if (!ids || !ids.length) return 0;
  const marks = ids.map(() => '?').join(',');
  return run(`UPDATE platform_contents SET severity_notified = 1 WHERE id IN (${marks})`, ...ids).changes;
}

function updatePlatformSeverity(id, s) {
  return run(`UPDATE platform_contents SET severity = ?, severity_score = ?, severity_reason = ? WHERE id = ?`,
    s.level || 'normal', s.score || 0, (s.reasons || []).join('、'), id).changes;
}

/* ---------------- 热点雷达 ---------------- */

function insertHotTopic(t) {
  run(`INSERT OR IGNORE INTO hot_topics
    (platform, rank, title, url, heat, trend, rank_delta, keyword_hits, matched_schemes, source, snapshot_at, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    t.platform, t.rank || 0, t.title, t.url || '', t.heat || 0, t.trend || 'flat', t.rank_delta || 0,
    JSON.stringify(t.keyword_hits || []), JSON.stringify(t.matched_schemes || []), t.source || 'demo', t.snapshot_at, now());
}

function latestHotSnapshot() {
  const r = get('SELECT MAX(snapshot_at) AS s FROM hot_topics');
  return r && r.s ? r.s : null;
}

function listHotTopics({ snapshotAt, platform, keyword, limit = 300 } = {}) {
  const snap = snapshotAt || latestHotSnapshot();
  if (!snap) return [];
  const where = ['snapshot_at = ?'];
  const params = [snap];
  if (platform) { where.push('platform = ?'); params.push(platform); }
  if (keyword) { where.push('(title LIKE ? OR keyword_hits LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
  params.push(limit);
  return all(`SELECT * FROM hot_topics WHERE ${where.join(' AND ')} ORDER BY platform, rank LIMIT ?`, ...params)
    .map(r => ({ ...r, keyword_hits: J(r.keyword_hits, []), matched_schemes: J(r.matched_schemes, []) }));
}

function hotPlatformStats(snapshotAt) {
  const snap = snapshotAt || latestHotSnapshot();
  if (!snap) return [];
  return all(`SELECT platform, COUNT(*) AS count, SUM(heat) AS heat,
                     SUM(CASE WHEN trend = 'new' THEN 1 ELSE 0 END) AS fresh,
                     SUM(CASE WHEN source = 'live' THEN 1 ELSE 0 END) AS live,
                     SUM(CASE WHEN source = 'demo' THEN 1 ELSE 0 END) AS demo,
                     SUM(CASE WHEN source = 'local' THEN 1 ELSE 0 END) AS local
              FROM hot_topics WHERE snapshot_at = ? GROUP BY platform ORDER BY heat DESC`, snap);
}

function hotTrend({ hours = 24, platform } = {}) {
  const since = new Date(Date.now() - hours * 3600e3).toISOString();
  const where = ['snapshot_at >= ?'];
  const params = [since];
  if (platform) { where.push('platform = ?'); params.push(platform); }
  return all(`SELECT snapshot_at, COUNT(*) AS count, SUM(heat) AS heat
              FROM hot_topics WHERE ${where.join(' AND ')}
              GROUP BY snapshot_at ORDER BY snapshot_at`, ...params);
}

function pruneHotTopics(days = 30) {
  const before = new Date(Date.now() - days * 86400e3).toISOString();
  return run('DELETE FROM hot_topics WHERE snapshot_at < ?', before).changes;
}

function platformDeletedCount(sinceIso) {
  const r = sinceIso
    ? get('SELECT COUNT(*) AS c FROM platform_contents WHERE deleted = 1 AND published_at >= ?', sinceIso)
    : get('SELECT COUNT(*) AS c FROM platform_contents WHERE deleted = 1');
  return r.c;
}

/* ---------------- 评论 ---------------- */

function commentHash(platform, parentType, parentId, content) {
  return crypto.createHash('sha1')
    .update(`${platform}|${parentType}|${parentId}|${content || ''}`).digest('hex');
}

function insertComment(c) {
  const hash = c.hash || commentHash(c.platform, c.parent_type, c.parent_id, c.content);
  const r = run(`INSERT OR IGNORE INTO comments
    (platform, parent_type, parent_id, parent_platform, comment_id, author_name, author_id,
     content, published_at, sentiment, score, sensitive, violation, like_count, fetched_at, hash)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    c.platform, c.parent_type, c.parent_id, c.parent_platform || '',
    c.comment_id || '', c.author_name || '', c.author_id || '',
    c.content || '', c.published_at || now(),
    c.sentiment || 'neutral', c.score || 0,
    c.sensitive ? 1 : 0, c.violation || '', c.like_count || 0, now(), hash);
  return r.changes > 0;
}

function listComments({ parentType, parentId, platform, sentiment, keyword, violation, negativeOnly, since, limit = 100, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (parentType) { where.push('parent_type = ?'); params.push(parentType); }
  if (parentId) { where.push('parent_id = ?'); params.push(parentId); }
  if (platform) { where.push('platform = ?'); params.push(platform); }
  if (sentiment) { where.push('sentiment = ?'); params.push(sentiment); }
  if (negativeOnly) { where.push('sentiment = ?'); params.push('negative'); }
  if (violation) { where.push('violation != ?'); params.push(''); }
  if (keyword) { where.push('content LIKE ?'); params.push(`%${keyword}%`); }
  if (since) { where.push('published_at >= ?'); params.push(since); }
  params.push(limit, offset);
  const sql = `SELECT * FROM comments ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY published_at DESC LIMIT ? OFFSET ?`;
  return all(sql, ...params);
}

function getComment(id) { return get('SELECT * FROM comments WHERE id = ?', id); }

function countComments(opts = {}) {
  const where = [];
  const params = [];
  if (opts.parentType) { where.push('parent_type = ?'); params.push(opts.parentType); }
  if (opts.parentId) { where.push('parent_id = ?'); params.push(opts.parentId); }
  if (opts.negativeOnly) { where.push('sentiment = ?'); params.push('negative'); }
  if (opts.violation) { where.push('violation != ?'); params.push(''); }
  const sql = `SELECT COUNT(*) AS c FROM comments ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  return get(sql, ...params).c;
}

/* ---------------- 舆情举报 ---------------- */

function createReport(r) {
  run(`INSERT INTO reports
    (target_type, target_id, target_platform, target_url, target_content, keyword, reason,
     reporter, contact, status, priority, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    r.target_type, r.target_id || null, r.target_platform || '', r.target_url || '',
    r.target_content || '', r.keyword || '', r.reason || '',
    r.reporter || '', r.contact || '', r.status || 'pending', r.priority || '中', now());
  return get('SELECT * FROM reports ORDER BY id DESC LIMIT 1');
}

function listReports({ status, targetType, limit = 100, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (status) { where.push('status = ?'); params.push(status); }
  if (targetType) { where.push('target_type = ?'); params.push(targetType); }
  params.push(limit, offset);
  const sql = `SELECT * FROM reports ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  return all(sql, ...params);
}

function getReport(id) { return get('SELECT * FROM reports WHERE id = ?', id); }

function handleReport(id, { status, handle_note, handled_by }) {
  run('UPDATE reports SET status = ?, handle_note = ?, handled_at = ?, handled_by = ? WHERE id = ?',
    status || 'processing', handle_note || '', now(), handled_by || '', id);
}

/* ---------------- 定位筛选配置 ---------------- */

function createLocationFilter({ name, latitude, longitude, radius_m = 5000, remark = '' }) {
  run('INSERT INTO location_filters(name, latitude, longitude, radius_m, remark, created_at) VALUES(?,?,?,?,?,?)',
    name, latitude, longitude, radius_m, remark, now());
  return get('SELECT * FROM location_filters ORDER BY id DESC LIMIT 1');
}

function listLocationFilters() { return all('SELECT * FROM location_filters WHERE enabled = 1 ORDER BY id'); }
function toggleLocationFilter(id, enabled) { run('UPDATE location_filters SET enabled = ? WHERE id = ?', enabled ? 1 : 0, id); }
function deleteLocationFilter(id) { run('DELETE FROM location_filters WHERE id = ?', id); }

/* ---------------- 自动报告 ---------------- */

function createAutoReport(r) {
  run(`INSERT INTO auto_reports
    (report_type, period_start, period_end, total_count, positive_count, neutral_count, negative_count,
     deleted_count, sensitive_count, top_keywords, impact_level, impact_desc, report_data, generated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    r.report_type, r.period_start, r.period_end,
    r.total_count || 0, r.positive_count || 0, r.neutral_count || 0, r.negative_count || 0,
    r.deleted_count || 0, r.sensitive_count || 0,
    JSON.stringify(r.top_keywords || []),
    r.impact_level || '低', r.impact_desc || '',
    JSON.stringify(r.report_data || {}), now());
  return get('SELECT * FROM auto_reports ORDER BY id DESC LIMIT 1');
}

function listAutoReports({ reportType, limit = 50 } = {}) {
  const where = [];
  const params = [];
  if (reportType) { where.push('report_type = ?'); params.push(reportType); }
  params.push(limit);
  const sql = `SELECT * FROM auto_reports ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY period_start DESC LIMIT ?`;
  return all(sql, ...params).map(r => ({
    ...r, top_keywords: J(r.top_keywords, []), report_data: J(r.report_data, {}),
  }));
}

function getAutoReport(id) {
  const r = get('SELECT * FROM auto_reports WHERE id = ?', id);
  if (!r) return null;
  return { ...r, top_keywords: J(r.top_keywords, []), report_data: J(r.report_data, {}) };
}

/* ---------------- 汇总统计：二年以上历史 ---------------- */

/** 跨 article + platform_contents 表的统一舆情数量统计 */
function unifiedCount(opts = {}) {
  const since = opts.since || '';
  const sentiment = opts.sentiment || '';
  let articleWhere = ['1=1'], platformWhere = ['deleted = 0'];
  const articleParams = [], platformParams = [];
  if (sentiment) { articleWhere.push('sentiment = ?'); articleParams.push(sentiment); platformWhere.push('sentiment = ?'); platformParams.push(sentiment); }
  if (since) { articleWhere.push('published_at >= ?'); articleParams.push(since); platformWhere.push('published_at >= ?'); platformParams.push(since); }
  const ac = get(`SELECT COUNT(*) AS c FROM articles WHERE ${articleWhere.join(' AND ')}`, ...articleParams).c;
  const pc = get(`SELECT COUNT(*) AS c FROM platform_contents WHERE ${platformWhere.join(' AND ')}`, ...platformParams).c;
  return ac + pc;
}

/** 统一总览（含二年以上数据） */
function unifiedOverview(sinceIso) {
  const art = overview(sinceIso);
  const plat = platformOverview(sinceIso);
  return {
    total: art.total + plat.total,
    bySentiment: {
      positive: art.bySentiment.positive + plat.bySentiment.positive,
      neutral: art.bySentiment.neutral + plat.bySentiment.neutral,
      negative: art.bySentiment.negative + plat.bySentiment.negative,
    },
    sensitiveCount: art.sensitiveCount + plat.sensitiveCount,
    alertCount: art.alertCount,
    violationCount: plat.violationCount,
    platformBreakdown: plat.byPlatform,
  };
}

/* ---------------- 历史舆情检索任务 ---------------- */

function listSearchQueries() { return all('SELECT * FROM search_queries ORDER BY id'); }
function listEnabledSearchQueries() { return all('SELECT * FROM search_queries WHERE enabled = 1 ORDER BY id'); }

function createSearchQuery({ keyword, site = '', platform = '' }) {
  run(`INSERT INTO search_queries(keyword, site, platform, enabled, created_at) VALUES(?,?,?,1,?)`,
    String(keyword || '').trim(), String(site || '').trim(), String(platform || '').trim(), now());
  return get('SELECT * FROM search_queries ORDER BY id DESC LIMIT 1');
}

function deleteSearchQuery(id) { run('DELETE FROM search_queries WHERE id = ?', id); }

function markSearchQueryRun(id, status, count) {
  run('UPDATE search_queries SET last_run_at = ?, last_status = ?, last_count = ? WHERE id = ?',
    now(), String(status || ''), Number(count) || 0, id);
}

module.exports = {
  now, hashPassword, createUser, verifyUser, updatePassword, countUsers,
  createSession, getSession, deleteSession, purgeExpiredSessions,
  // 账号分配（角色管理）
  listUsers, getUserById, getUserByName, setUserEnabled, setUserDisplayName, setUserRole, deleteUser, countUsersByRole,
  seedSources, listSources, addSource, toggleSource, deleteSource, markSourceRun, DEFAULT_SOURCES,
  parseScheme, listSchemes, getScheme, listEnabledSchemes, createScheme, updateScheme, deleteScheme, toggleScheme,
  articleHash, insertArticle, listArticles, countArticles, getArticle, updateArticleSentiment, articleExists, getArticleIdByHash,
  overview, trend, sourceDistribution, mediaDistribution, topNegative, topKeywords, opinionClusters,
  toggleFavorite, listFavorites,
  parseRule, listRules, getRule, listEnabledRules, createRule, updateRule, deleteRule,
  createAlert, listAlerts, countAlertsSince, alertExistsForArticle,
  insertPush, listPushes, addCustomTerm, listCustomTerms,
  getSetting, setSetting,
  // 多平台内容
  platformHash, insertPlatformContent, listPlatformContents, countPlatformContents, getPlatformContent, markPlatformContentDeleted, platformOverview,
  listUnnotifiedSevere, markSeverityNotified, updatePlatformSeverity,
  // 历史舆情检索任务
  listSearchQueries, listEnabledSearchQueries, createSearchQuery, deleteSearchQuery, markSearchQueryRun,
  // 热点雷达
  insertHotTopic, latestHotSnapshot, listHotTopics, hotPlatformStats, hotTrend, pruneHotTopics, platformDeletedCount,
  // 评论
  commentHash, insertComment, listComments, getComment, countComments,
  // 举报
  createReport, listReports, getReport, handleReport,
  // 定位筛选
  createLocationFilter, listLocationFilters, toggleLocationFilter, deleteLocationFilter,
  // 自动报告
  createAutoReport, listAutoReports, getAutoReport,
  // 统一统计
  unifiedCount, unifiedOverview,
};
