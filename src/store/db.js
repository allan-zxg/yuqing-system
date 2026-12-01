'use strict';
/**
 * 持久化层：使用 Node 24 内置 node:sqlite，零原生依赖。
 * 启用 WAL，提供 all/get/run/tx 轻量封装。
 */
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = process.env.YQ_DB || path.join(DATA_DIR, 'monitor.db');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  username     TEXT UNIQUE NOT NULL,
  salt         TEXT NOT NULL,
  hash         TEXT NOT NULL,
  display_name TEXT,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sources (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  url         TEXT UNIQUE NOT NULL,
  type        TEXT DEFAULT 'rss',
  category    TEXT DEFAULT '综合',
  enabled     INTEGER DEFAULT 1,
  crawl_delay INTEGER DEFAULT 60,
  last_pub_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  last_count  INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS articles (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  hash           TEXT UNIQUE NOT NULL,
  title          TEXT NOT NULL,
  url            TEXT,
  source_id      INTEGER,
  source_name    TEXT,
  media_type     TEXT,
  author         TEXT,
  summary        TEXT,
  content        TEXT,
  published_at   TEXT,
  fetched_at     TEXT NOT NULL,
  matched_schemes TEXT DEFAULT '[]',
  sentiment      TEXT DEFAULT 'neutral',
  score          REAL DEFAULT 0,
  hits           TEXT DEFAULT '[]',
  sensitive      INTEGER DEFAULT 0,
  match_level    TEXT DEFAULT 'strict',
  collector      TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_articles_pub ON articles(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_articles_sentiment ON articles(sentiment);

/* 历史舆情全网检索任务（SearXNG 检索词 + 站点） */
CREATE TABLE IF NOT EXISTS search_queries (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword        TEXT NOT NULL,
  site           TEXT DEFAULT '',
  platform       TEXT DEFAULT '',
  enabled        INTEGER DEFAULT 1,
  last_run_at    TEXT,
  last_status    TEXT,
  last_count     INTEGER DEFAULT 0,
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schemes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  subject         TEXT DEFAULT '[]',
  keywords        TEXT DEFAULT '[]',
  industry        TEXT DEFAULT '',
  groups          TEXT DEFAULT '[]',
  excludes        TEXT DEFAULT '[]',
  ambiguous       TEXT DEFAULT '[]',
  enabled         INTEGER DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_rules (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  scheme_id   INTEGER,
  enabled     INTEGER DEFAULT 1,
  level       TEXT DEFAULT '中',
  sentiments  TEXT DEFAULT '["negative"]',
  media_types TEXT DEFAULT '[]',
  frequency   TEXT DEFAULT 'realtime',
  threshold   INTEGER DEFAULT 1,
  recipients  TEXT DEFAULT '[]',
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id  INTEGER,
  scheme_id   INTEGER,
  rule_id     INTEGER,
  level       TEXT DEFAULT '中',
  title       TEXT,
  url         TEXT,
  sentiment   TEXT,
  score       REAL,
  reason      TEXT,
  manual      INTEGER DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at DESC);

CREATE TABLE IF NOT EXISTS pushes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_id   INTEGER,
  channel    TEXT,
  target     TEXT,
  status     TEXT,
  error      TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS favorites (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER UNIQUE NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS custom_lexicon (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  term     TEXT NOT NULL,
  polarity REAL DEFAULT 0,
  kind     TEXT DEFAULT 'sentiment',
  UNIQUE(term, kind)
);

-- 多平台采集的原始内容（微博/抖音/小红书/B站/知乎等）
CREATE TABLE IF NOT EXISTS platform_contents (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT NOT NULL,           -- weibo / douyin / xiaohongshu / bilibili / zhihu / toutiao
  post_id       TEXT,                    -- 平台内的帖子ID
  post_url      TEXT,
  author_name   TEXT,
  author_id     TEXT,
  title         TEXT,
  content       TEXT,
  media_type    TEXT DEFAULT '图文',     -- 图文 / 视频
  interaction   TEXT DEFAULT '{}',       -- { like, comment, share, view } JSON
  location_name TEXT,                    -- 定位名称（如"江西软件职业技术大学"）
  latitude      REAL,
  longitude     REAL,
  published_at  TEXT,
  fetched_at    TEXT NOT NULL,
  sentiment     TEXT DEFAULT 'neutral',
  score         REAL DEFAULT 0,
  sensitive     INTEGER DEFAULT 0,
  violation     TEXT DEFAULT '',          -- 违规词/敏感词/落马官员命中
  matched_schemes TEXT DEFAULT '[]',
  severity      TEXT DEFAULT 'normal',    -- critical 严重 / high 一般严重 / normal 一般舆情
  severity_score INTEGER DEFAULT 0,
  severity_reason TEXT DEFAULT '',
  severity_notified INTEGER DEFAULT 0,   -- 严重舆情是否已通知管理员
  hash          TEXT UNIQUE,
  deleted       INTEGER DEFAULT 0         -- 是否已被删除（平台侧）
);
CREATE INDEX IF NOT EXISTS idx_platform_pub ON platform_contents(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_platform_sent ON platform_contents(sentiment);
CREATE INDEX IF NOT EXISTS idx_platform_hash ON platform_contents(hash);

-- 评论区内容
CREATE TABLE IF NOT EXISTS comments (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT NOT NULL,
  parent_type   TEXT NOT NULL,            -- article / platform_content
  parent_id     INTEGER NOT NULL,
  parent_platform TEXT,                   -- 平台内容的平台来源
  comment_id    TEXT,
  author_name   TEXT,
  author_id     TEXT,
  content       TEXT,
  published_at  TEXT,
  sentiment     TEXT DEFAULT 'neutral',
  score         REAL DEFAULT 0,
  sensitive     INTEGER DEFAULT 0,
  violation     TEXT DEFAULT '',          -- 违规词/敏感词命中
  like_count    INTEGER DEFAULT 0,
  fetched_at    TEXT NOT NULL,
  hash          TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_type, parent_id);
CREATE INDEX IF NOT EXISTS idx_comments_sent ON comments(sentiment);

-- 舆情举报
CREATE TABLE IF NOT EXISTS reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type   TEXT NOT NULL,            -- article / platform_content / comment
  target_id     INTEGER NOT NULL,
  target_platform TEXT,
  target_url    TEXT,
  target_content TEXT,
  keyword       TEXT,                     -- 举报关联的关键词
  reason        TEXT,                     -- 举报原因：违规词/负面内容/敏感词等
  reporter      TEXT,                     -- 举报人标识
  contact       TEXT,                     -- 联系方式
  status        TEXT DEFAULT 'pending',   -- pending / processing / resolved / rejected
  priority      TEXT DEFAULT '中',        -- 高/中/低
  handle_note   TEXT,                     -- 处理备注
  created_at    TEXT NOT NULL,
  handled_at    TEXT,
  handled_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status);
CREATE INDEX IF NOT EXISTS idx_reports_created ON reports(created_at DESC);

-- 定位筛选配置
CREATE TABLE IF NOT EXISTS location_filters (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,            -- 定位名称：如"江西软件职业技术大学"
  latitude      REAL,
  longitude     REAL,
  radius_m      INTEGER DEFAULT 5000,     -- 半径（米）
  enabled       INTEGER DEFAULT 1,
  remark        TEXT,
  created_at    TEXT NOT NULL
);

-- 自动报告
CREATE TABLE IF NOT EXISTS auto_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_type   TEXT NOT NULL,            -- daily / weekly / monthly / yearly
  period_start  TEXT NOT NULL,
  period_end    TEXT NOT NULL,
  total_count   INTEGER DEFAULT 0,
  positive_count INTEGER DEFAULT 0,
  neutral_count  INTEGER DEFAULT 0,
  negative_count INTEGER DEFAULT 0,
  deleted_count  INTEGER DEFAULT 0,
  sensitive_count INTEGER DEFAULT 0,
  top_keywords  TEXT DEFAULT '[]',        -- JSON
  impact_level  TEXT DEFAULT '低',        -- 影响评估：低/中/高
  impact_desc   TEXT DEFAULT '',          -- 影响描述
  report_data   TEXT DEFAULT '{}',        -- 完整报告数据 JSON
  generated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_type ON auto_reports(report_type, period_start DESC);

-- 多平台热榜快照（热点雷达）
CREATE TABLE IF NOT EXISTS hot_topics (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT NOT NULL,
  rank          INTEGER DEFAULT 0,
  title         TEXT NOT NULL,
  url           TEXT DEFAULT '',
  heat          INTEGER DEFAULT 0,
  trend         TEXT DEFAULT 'flat',      -- new / up / down / flat
  rank_delta    INTEGER DEFAULT 0,
  keyword_hits  TEXT DEFAULT '[]',        -- 命中的方案/关键词
  matched_schemes TEXT DEFAULT '[]',
  snapshot_at   TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  UNIQUE(platform, title, snapshot_at)
);
CREATE INDEX IF NOT EXISTS idx_hot_snapshot ON hot_topics(snapshot_at DESC);
CREATE INDEX IF NOT EXISTS idx_hot_platform ON hot_topics(platform, snapshot_at DESC);
`;

db.exec(SCHEMA);

/* 兼容升级：users 增加角色/启用状态等字段（旧库平滑迁移） */
(function migrateUsers() {
  const cols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  const want = {
    role: "TEXT DEFAULT 'user'",
    enabled: 'INTEGER DEFAULT 1',
    created_by: "TEXT DEFAULT ''",
    last_login_at: 'TEXT',
  };
  for (const [col, def] of Object.entries(want)) {
    if (!cols.includes(col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
  }
  // 旧库中最早创建的账号视为主管理员
  db.exec("UPDATE users SET role = 'admin' WHERE role = 'user' AND id = (SELECT MIN(id) FROM users)");
})();

/* 兼容升级：hot_topics 增加数据来源标记（live 实时 / demo 演示 / local 本地内容） */
(function migrateHotTopics() {
  const cols = db.prepare('PRAGMA table_info(hot_topics)').all().map(c => c.name);
  if (!cols.includes('source')) db.exec("ALTER TABLE hot_topics ADD COLUMN source TEXT DEFAULT 'demo'");
})();

/* 兼容升级：schemes 增加监测关键词字段（与主体词为「与」关系，词间为「或」） */
(function migrateSchemes() {
  const cols = db.prepare('PRAGMA table_info(schemes)').all().map(c => c.name);
  if (!cols.includes('keywords')) db.exec("ALTER TABLE schemes ADD COLUMN keywords TEXT DEFAULT '[]'");
})();

/* 兼容升级：platform_contents 增加严重程度分级与通知标记 */
(function migratePlatformSeverity() {
  const cols = db.prepare('PRAGMA table_info(platform_contents)').all().map(c => c.name);
  if (!cols.includes('severity')) db.exec("ALTER TABLE platform_contents ADD COLUMN severity TEXT DEFAULT 'normal'");
  if (!cols.includes('severity_score')) db.exec("ALTER TABLE platform_contents ADD COLUMN severity_score INTEGER DEFAULT 0");
  if (!cols.includes('severity_reason')) db.exec("ALTER TABLE platform_contents ADD COLUMN severity_reason TEXT DEFAULT ''");
  if (!cols.includes('severity_notified')) db.exec("ALTER TABLE platform_contents ADD COLUMN severity_notified INTEGER DEFAULT 0");
  db.exec('CREATE INDEX IF NOT EXISTS idx_platform_sev ON platform_contents(severity)');
})();

/* 兼容升级：articles 增加召回级别（strict 严格命中 / loose 待研判）与采集通道 */
(function migrateArticleRecall() {
  const cols = db.prepare('PRAGMA table_info(articles)').all().map(c => c.name);
  if (!cols.includes('match_level')) db.exec("ALTER TABLE articles ADD COLUMN match_level TEXT DEFAULT 'strict'");
  if (!cols.includes('collector')) db.exec("ALTER TABLE articles ADD COLUMN collector TEXT DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_articles_level ON articles(match_level)');
  db.exec("UPDATE articles SET collector = 'rss' WHERE collector = '' AND source_id IS NOT NULL");
  db.exec("UPDATE articles SET collector = 'manual' WHERE collector = '' AND source_id IS NULL");
})();

/** 查询多行 */
function all(sql, ...params) { return db.prepare(sql).all(...params); }
/** 查询单行 */
function get(sql, ...params) { return db.prepare(sql).get(...params); }
/** 执行写入，返回 { changes, lastInsertRowid } */
function run(sql, ...params) { return db.prepare(sql).run(...params); }
/** 直接执行 SQL 脚本 */
function exec(sql) { return db.exec(sql); }
/** 事务包装 */
function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  }
}
/** 读取配置 */
function getSetting(key, fallback = '') {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : fallback;
}
/** 写入配置 */
function setSetting(key, value) {
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, String(value));
  return true;
}

module.exports = { db, DB_PATH, DATA_DIR, ROOT, all, get, run, exec, tx, getSetting, setSetting };
