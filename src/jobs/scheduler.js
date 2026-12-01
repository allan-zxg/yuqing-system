'use strict';
/** 调度器：定时抓取、预警评估、日/周/月/年报告推送，带任务锁与重启幂等 */
const repo = require('../store/repo');
const { crawlAll } = require('../fetch/feeds');
const { evaluate } = require('./evaluate');
const { buildReport, renderHtml, generateReport } = require('./reports');
const mail = require('../push/mail');
const hot = require('../core/hot');
const severityAlert = require('./severityAlert');
const searxng = require('../fetch/searxng');
const mediacrawler = require('../fetch/mediacrawler');
const bilibili = require('../fetch/bilibili');
const qqgroup = require('../fetch/qqgroup');

const LOCKS = new Set();
const timers = [];

async function guard(name, fn) {
  if (LOCKS.has(name)) { console.log(`[调度] ${name} 上一轮未结束，跳过本次`); return; }
  LOCKS.add(name);
  const t0 = Date.now();
  try {
    const r = await fn();
    console.log(`[调度] ${name} 完成，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return r;
  } catch (err) {
    console.error(`[调度] ${name} 失败: ${err.message}`);
  } finally {
    LOCKS.delete(name);
  }
}

const todayStr = () => new Date().toISOString().slice(0, 10);

async function maybePeriodicReport(type, checkFn) {
  const now = new Date();
  if (!checkFn(now)) return;
  const key = `last_${type}_report`;
  const lastKey = `${type}_report_enabled`;
  if (repo.getSetting(lastKey, 'true') !== 'true') return;
  if (repo.getSetting(key, '') === typeKey(type, now)) return;

  try {
    const r = generateReport(type, now);
    // 自动推送邮件
    const report = buildReport({ type, date: now });
    const recipients = repo.listEnabledRules().flatMap(r => r.recipients || []);
    const html = renderHtml(report, report.periodLabel);
    const to = recipients.filter(r => r.channel === 'email' && r.target).map(r => r.target);
    if (to.length) await mail.sendMail({ subject: `【舆情${typeLabel(type)}】${report.periodLabel}`, html, to });
    repo.setSetting(key, typeKey(type, now));
    console.log(`[调度] ${type} 报告已生成并推送`);
    return r;
  } catch (e) {
    console.error(`[调度] ${type} 报告失败: ${e.message}`);
  }
}

function typeLabel(type) {
  return { daily: '日报', weekly: '周报', monthly: '月报', yearly: '年报' }[type] || type;
}
function typeKey(type, d) {
  if (type === 'weekly') {
    const weekNum = Math.ceil((d.getDate() + new Date(d.getFullYear(), d.getMonth(), 1).getDay()) / 7);
    return `${d.getFullYear()}-W${d.getMonth() + 1}-${weekNum}`;
  }
  if (type === 'monthly') return `${d.getFullYear()}-${d.getMonth() + 1}`;
  if (type === 'yearly') return `${d.getFullYear()}`;
  return todayStr();
}

function start() {
  const crawlMin = Math.max(1, parseInt(repo.getSetting('crawl_interval_min', '15'), 10) || 15);
  const evalMin = Math.max(1, parseInt(repo.getSetting('eval_interval_min', '5'), 10) || 5);
  const hotMin = Math.max(5, parseInt(repo.getSetting('hot_interval_min', '30'), 10) || 30);
  const severeMin = Math.max(1, parseInt(repo.getSetting('severity_interval_min', '2'), 10) || 2);

  timers.push(setInterval(() => guard('crawl', () => crawlAll()), crawlMin * 60e3));
  timers.push(setInterval(() => guard('evaluate', () => evaluate()), evalMin * 60e3));
  // 热点雷达快照
  guard('hot', () => hot.refreshHotTopics());
  timers.push(setInterval(() => guard('hot', () => hot.refreshHotTopics()), hotMin * 60e3));

  // 严重舆情提醒：默认每 2 分钟扫描一次
  guard('severityAlert', () => severityAlert.notifySevere());
  timers.push(setInterval(() => guard('severityAlert', () => severityAlert.notifySevere()), severeMin * 60e3));

  // 历史舆情全网检索：开启且已配置 SearXNG 时定时回溯
  const webMin = Math.max(10, parseInt(repo.getSetting('web_search_interval_min', '60'), 10) || 60);
  if (searxng.isEnabled() && repo.getSetting('searxng_url', '')) {
    guard('websearch', () => searxng.runWebSearch());
    timers.push(setInterval(() => guard('websearch', () => searxng.runWebSearch()), webMin * 60e3));
  }

  // 站内检索旁路（MediaCrawler）：需人工扫码登录并启动旁路服务后才可开启
  const mcMin = Math.max(30, parseInt(repo.getSetting('mediacrawler_interval_min', '120'), 10) || 120);
  const mcReady = mediacrawler.isEnabled() && !!repo.getSetting('mediacrawler_url', '');
  if (mcReady) {
    timers.push(setInterval(() => guard('mediacrawler', () => mediacrawler.runMediaCrawler()), mcMin * 60e3));
  }

  // B站开放搜索 API：无需登录 cookies，当前网络下唯一能真正命中社媒内容的渠道
  const biliMin = Math.max(10, parseInt(repo.getSetting('bilibili_interval_min', '30'), 10) || 30);
  if (bilibili.isEnabled()) {
    guard('bilibili', () => bilibili.runBilibiliSearch());
    timers.push(setInterval(() => guard('bilibili', () => bilibili.runBilibiliSearch()), biliMin * 60e3));
  }

  // QQ 群聊实时监控：长连接监听，命中学校主体+监测词即入库并触发预警
  if (qqgroup.isEnabled()) {
    const r = qqgroup.startQQMonitor();
    if (!r.ok) console.log(`[调度] QQ群监控未启动：${r.error}`);
  } else if (repo.getSetting('qq_enabled', 'false') === 'true') {
    console.log('[调度] QQ群监控已开启但依赖/账号未就绪（需 icqq + qq_uin）');
  }

  // 每 10 分钟检查一次是否到了报告时间
  timers.push(setInterval(() => {
    const now = new Date();
    const hour = now.getHours(), min = now.getMinutes();
    // 日报：每日 08:00
    if (hour === 8 && min < 15) guard('dailyReport', () => maybePeriodicReport('daily', () => true));
    // 周报：周一 08:00
    if (now.getDay() === 1 && hour === 8 && min < 15) guard('weeklyReport', () => maybePeriodicReport('weekly', () => true));
    // 月报：每月1日 09:00
    if (now.getDate() === 1 && hour === 9 && min < 15) guard('monthlyReport', () => maybePeriodicReport('monthly', () => true));
    // 年报：1月1日 10:00
    if (now.getMonth() === 0 && now.getDate() === 1 && hour === 10 && min < 15) guard('yearlyReport', () => maybePeriodicReport('yearly', () => true));
  }, 10 * 60e3));

  console.log(`[调度] 已启动：抓取每 ${crawlMin} 分钟，预警评估每 ${evalMin} 分钟，热榜快照每 ${hotMin} 分钟，严重舆情提醒每 ${severeMin} 分钟，全网历史检索${searxng.isEnabled() ? `每 ${webMin} 分钟` : '未开启'}，站内检索${mcReady ? `每 ${mcMin} 分钟` : '未开启'}，日/周/月/年报告自动生成`);
}

function stop() {
  timers.forEach(t => clearInterval(t));
  timers.length = 0;
  try { qqgroup.stopQQMonitor(); } catch (_) { /* noop */ }
}

module.exports = { start, stop, guard };
