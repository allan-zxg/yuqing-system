'use strict';
/** 服务入口：静态资源、页面路由、API 挂载、调度启动 */
const path = require('path');
const fs = require('fs');
const express = require('express');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const ASSETS = path.join(PUBLIC, 'assets');

const auth = require('./src/auth/session');
const repo = require('./src/store/repo');
const scheduler = require('./src/jobs/scheduler');
const buildApiRouter = require('./src/api');
const wechatgroup = require('./src/fetch/wechatgroup');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

/* CORS：允许微信小程序跨域访问（开发阶段） */
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

/* 首次运行准备：前端 vendor、默认数据源 */
function bootstrap() {
  if (!fs.existsSync(ASSETS)) fs.mkdirSync(ASSETS, { recursive: true });
  const echartsSrc = path.join(ROOT, 'node_modules', 'echarts', 'dist', 'echarts.min.js');
  const echartsDst = path.join(ASSETS, 'echarts.min.js');
  if (fs.existsSync(echartsSrc) && !fs.existsSync(echartsDst)) {
    fs.copyFileSync(echartsSrc, echartsDst);
    console.log('[初始化] 已本地化 ECharts，断网亦可演示');
  }
  repo.seedSources();
  auth.ensureAdmin();
  auth.ensureDeveloper();
  repo.purgeExpiredSessions();
}

bootstrap();

/* 静态资源（仅 assets，HTML 页面走鉴权） */
app.use('/assets', express.static(ASSETS, { maxAge: '1h' }));

/* 页面路由 */
const PAGES = ['dashboard', 'monitor', 'radar', 'insight', 'schemes', 'alerts', 'analysis', 'reports', 'settings', 'accounts'];
app.get('/login.html', (req, res) => res.sendFile(path.join(PUBLIC, 'login.html')));
app.get('/', auth.requireAuth, (req, res) => res.sendFile(path.join(PUBLIC, 'dashboard.html')));
for (const p of PAGES) {
  app.get(`/${p}.html`, auth.requireAuth, (req, res) => res.sendFile(path.join(PUBLIC, `${p}.html`)));
}

/* 群聊监控 webhook（公开，供 QQ/微信群转发器与企业微信回调调用，必须在鉴权之前） */
app.use('/api/groupchat', express.text({ type: ['text/xml', 'application/xml', 'text/plain'], limit: '1mb' }));
wechatgroup.mountWebhook(app);

/* API */
app.use('/api', buildApiRouter());

/* 兜底 */
app.use((req, res) => res.status(404).sendFile(path.join(PUBLIC, '404.html'), err => {
  if (err) res.status(404).type('text').send('404 Not Found');
}));
app.use((err, req, res, next) => {
  console.error('[error]', err.message);
  res.status(500).json({ error: err.message });
});

const PORT = parseInt(process.env.PORT || '3000', 10);
const server = app.listen(PORT, () => {
  console.log('─'.repeat(58));
  console.log('  舆情监控系统已启动');
  console.log(`  访问地址：http://localhost:${PORT}`);
  console.log('─'.repeat(58));
  scheduler.start();

  // 数据库为空时，启动后自动抓取一次，便于首次即可看到数据
  const { get } = require('./src/store/db');
  const count = get('SELECT COUNT(*) AS c FROM articles').c;
  if (count === 0) {
    console.log('[初始化] 数据库为空，20 秒后自动执行首次抓取…');
    setTimeout(async () => {
      try {
        const { crawlAll } = require('./src/fetch/feeds');
        const r = await crawlAll({ fetchDetail: true });
        console.log(`[初始化] 首次抓取完成，新增 ${r.inserted || 0} 条舆情信息`);
      } catch (e) {
        console.error('[初始化] 首次抓取失败：', e.message);
      }
    }, 20000);
  }
});

function shutdown() {
  console.log('\n[系统] 正在关闭…');
  scheduler.stop();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
