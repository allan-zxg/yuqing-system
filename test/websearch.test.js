'use strict';
/**
 * SearXNG 检索计划与结果解析的单元测试。
 * 使用临时数据库，避免污染项目 data/monitor.db。
 */
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `yq-websearch-test-${process.pid}-${Date.now()}.db`);
process.env.YQ_DB = TMP_DB;

const searxng = require('../src/fetch/searxng');

test.after(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(TMP_DB + suffix, { force: true }); } catch (_) { /* 忽略清理失败 */ }
  }
});

test('parseSites：归一化协议、www、路径并去重', () => {
  const sites = searxng.parseSites('https://www.xiaohongshu.com/explore, https://douyin.com, xiaohongshu.com');
  assert.deepStrictEqual(sites, ['xiaohongshu.com', 'douyin.com']);
});

test('parseSites：空值回退默认站点', () => {
  assert.deepStrictEqual(searxng.parseSites(''), searxng.DEFAULT_SITES);
});

test('mapPlatform：站点映射到平台标识', () => {
  assert.strictEqual(searxng.mapPlatform('xiaohongshu.com'), 'xiaohongshu');
  assert.strictEqual(searxng.mapPlatform('douyin.com'), 'douyin');
  assert.strictEqual(searxng.mapPlatform('tieba.baidu.com'), 'tieba');
  assert.strictEqual(searxng.mapPlatform('unknown.example.com'), 'web');
});

test('collectSubjects：过滤弱校区并展开校名变体', () => {
  const schemes = [
    { id: 1, name: '本校', subject: ['江西软件职业技术大学', '九龙湖校区'], groups: [] },
    { id: 2, name: '同名', subject: ['江西软件职业技术大学'], groups: [] },
  ];
  const subjects = searxng.collectSubjects(schemes);
  const terms = subjects.map(s => s.term);
  assert.ok(terms.includes('江西软件职业技术大学'));
  assert.ok(terms.includes('江西软件职业大学'), '应包含去「技术」变体');
  assert.ok(!terms.includes('九龙湖校区'), '弱校区别名应被过滤');
  const full = subjects.find(s => s.term === '江西软件职业技术大学');
  assert.deepStrictEqual(full.schemeIds.sort(), ['1', '2'], '同一主体应合并方案 ID');
});

test('buildQueries：多维检索（全称/负面词/site 平台），按上限截断', () => {
  const subjects = [{ term: '江西软件职业技术大学', schemeIds: ['1'] }];
  const sites = ['xiaohongshu.com', 'douyin.com'];
  const plans = searxng.buildQueries(subjects, sites, 40);
  // 新策略：每个主体先放全称独立检索 + 若干全称+负面词 + 若干 site: 平台
  assert.ok(plans.length >= 2, '每个主体至少生成 2 条');
  // 验证确实有全称 + 负面词 组合（source 可能是 negative / negative-short / negative-mid / negative-long）
  const hasNeg = plans.some(p => (p.source || '').includes('negative') && p.negative);
  assert.ok(hasNeg, '应包含负面词组合检索');
  // site: 检索也应出现（source 可能是 site / site-short）
  const hasSite = plans.some(p => (p.source || '').includes('site'));
  assert.ok(hasSite, '应包含 site: 平台检索');
  // 全称独立检索
  const hasSubjectOnly = plans.some(p => p.source === 'subject' && !p.site && !p.negative);
  assert.ok(hasSubjectOnly, '应包含全称独立检索');
  const capped = searxng.buildQueries(subjects, sites, 1);
  assert.strictEqual(capped.length, 1, '应遵守 maxQueries 上限');
});

test('buildQueries：自定义查询自动补 site:', () => {
  const plans = searxng.buildQueries([], ['weibo.com'], 10, [
    { id: 5, keyword: '江西软件职业技术大学 食堂', site: 'weibo.com' },
    { id: 6, keyword: '江西软件职业技术大学', site: '' },
  ]);
  assert.strictEqual(plans.length, 2);
  assert.strictEqual(plans[0].q, '江西软件职业技术大学 食堂 site:weibo.com');
  assert.strictEqual(plans[0].source, 'custom');
  assert.strictEqual(plans[0].platform, 'weibo');
  assert.strictEqual(plans[1].q, '江西软件职业技术大学');
});

test('parseResults：按站点过滤并去重', () => {
  const payload = {
    results: [
      { url: 'https://www.xiaohongshu.com/explore/1', title: 'A', content: '内容A' },
      { url: 'https://xiaohongshu.com/explore/1', title: 'A2', content: '内容A2' },
      { url: 'https://www.douyin.com/video/2', title: 'B', content: '内容B' },
      { url: 'https://www.xiaohongshu.com/explore/1', title: 'A 重复', content: '' },
      { url: '', title: '无链接', content: '' },
      { url: 'https://xiaohongshu.com/no-title', title: '' },
    ],
  };
  // 新签名：parseResults(payload, { site }) — 传入对象而非字符串
  const rows = searxng.parseResults(payload, { site: 'xiaohongshu.com' });
  assert.strictEqual(rows.length, 2, '仅保留目标站点且 URL 去重');
  assert.ok(rows.every(r => r.site === 'xiaohongshu.com'));
  assert.strictEqual(rows[0].title, 'A');
  // allowOfficial 默认 true 时（不传该过滤）官方域名也能通过
  const withOfficial = searxng.parseResults({ results: [
    { url: 'https://baike.baidu.com/item/x', title: '百科', content: '' },
    { url: 'https://jxuspt.edu.cn/index', title: '官网', content: '' },
  ] }, { allowOfficial: true });
  assert.strictEqual(withOfficial.length, 2, 'allowOfficial=true 时保留域名');
});

test('parseResults：容错非数组结果', () => {
  assert.deepStrictEqual(searxng.parseResults(null), []);
  assert.deepStrictEqual(searxng.parseResults({ results: 'oops' }), []);
});
