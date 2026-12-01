'use strict';
/** MediaCrawler 适配器：平台归一化、字段归一化、限速器单元测试（不触网） */
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `yq-mediacrawler-test-${process.pid}-${Date.now()}.db`);
process.env.YQ_DB = TMP_DB;

const mc = require('../src/fetch/mediacrawler');

test.after(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(TMP_DB + suffix, { force: true }); } catch (_) { /* 忽略 */ }
  }
});

test('normalizePlatforms：中文/别名映射、去重与默认值', () => {
  assert.deepStrictEqual(mc.normalizePlatforms('小红书,xhs, DOUYIN,unknown'), ['xhs', 'douyin']);
  assert.deepStrictEqual(mc.normalizePlatforms('抖音，微博'), ['douyin', 'weibo']);
  assert.deepStrictEqual(mc.normalizePlatforms(''), mc.DEFAULT_PLATFORMS);
});

test('splitKeywords：按换行/逗号/分号切分', () => {
  assert.deepStrictEqual(mc.splitKeywords('江西软件职业技术大学\n江软，食堂;招生'), ['江西软件职业技术大学', '江软', '食堂', '招生']);
  assert.deepStrictEqual(mc.splitKeywords(['  a ', '', 'b']), ['a', 'b']);
});

test('parseTime：秒/毫秒时间戳与 ISO 字符串', () => {
  const sec = 1700000000;
  assert.strictEqual(mc.parseTime(sec), new Date(sec * 1000).toISOString());
  assert.strictEqual(mc.parseTime(sec * 1000), new Date(sec * 1000).toISOString());
  assert.strictEqual(mc.parseTime('2024-05-01T08:00:00Z'), '2024-05-01T08:00:00.000Z');
  assert.strictEqual(mc.parseTime(''), null);
  assert.strictEqual(mc.parseTime('not-a-date'), null);
});

test('normalizeItem：小红书字段映射与链接兜底', () => {
  const it = mc.normalizeItem({
    note_id: 'abc123', title: ' 江西软件职业技术大学 食堂 ', desc: '正文摘要',
    publish_time: 1700000000, author: '某同学', liked_count: 12,
  }, 'xhs');
  assert.strictEqual(it.id, 'abc123');
  assert.strictEqual(it.title, '江西软件职业技术大学 食堂');
  assert.strictEqual(it.summary, '正文摘要');
  assert.strictEqual(it.url, 'https://www.xiaohongshu.com/explore/abc123');
  assert.strictEqual(it.author, '某同学');
  assert.strictEqual(it.likeCount, 12);
  assert.strictEqual(it.publishedAt, new Date(1700000000000).toISOString());
});

test('normalizeItem：抖音字段与显式链接优先', () => {
  const it = mc.normalizeItem({
    aweme_id: '7300000000000000000', desc: '抖音视频描述', share_url: 'https://www.douyin.com/video/custom',
  }, 'douyin');
  assert.strictEqual(it.url, 'https://www.douyin.com/video/custom');
  assert.strictEqual(it.title, '抖音视频描述');
  const fallback = mc.normalizeItem({ aweme_id: '123' }, 'douyin');
  assert.strictEqual(fallback.url, 'https://www.douyin.com/video/123');
});

test('extractItems：兼容数组与多种包裹结构', () => {
  assert.strictEqual(mc.extractItems([{ id: 1 }]).length, 1);
  assert.strictEqual(mc.extractItems({ items: [{ id: 1 }] }).length, 1);
  assert.strictEqual(mc.extractItems({ data: { items: [{ id: 1 }] } }).length, 1);
  assert.strictEqual(mc.extractItems({ results: [{ id: 1 }] }).length, 1);
  assert.deepStrictEqual(mc.extractItems(null), []);
});

test('RateLimiter：每日配额用尽后拒绝', async () => {
  const rl = new mc.RateLimiter({ minIntervalMs: 0, jitterMs: 0, dailyLimit: 1, breakerThreshold: 5, cooldownMs: 1000 });
  await rl.acquire('xhs');
  await assert.rejects(() => rl.acquire('xhs'), /今日配额/);
});

test('RateLimiter：最小间隔生效', async () => {
  const rl = new mc.RateLimiter({ minIntervalMs: 60, jitterMs: 0, dailyLimit: 10, breakerThreshold: 5, cooldownMs: 1000 });
  const t0 = Date.now();
  await rl.acquire('douyin');
  await rl.acquire('douyin');
  assert.ok(Date.now() - t0 >= 50, '第二次请求应等待最小间隔');
});

test('RateLimiter：连续失败触发熔断', async () => {
  const rl = new mc.RateLimiter({ minIntervalMs: 0, jitterMs: 0, dailyLimit: 10, breakerThreshold: 2, cooldownMs: 1000 });
  assert.strictEqual(rl.failure('xhs'), false);
  assert.strictEqual(rl.failure('xhs'), true, '达到阈值应触发熔断');
  await assert.rejects(() => rl.acquire('xhs'), /熔断/);
});

test('RateLimiter：成功请求重置失败计数', async () => {
  const rl = new mc.RateLimiter({ minIntervalMs: 0, jitterMs: 0, dailyLimit: 10, breakerThreshold: 2, cooldownMs: 1000 });
  rl.failure('xhs');
  rl.success('xhs');
  assert.strictEqual(rl.failure('xhs'), false, '成功一次后失败计数应清零');
});
