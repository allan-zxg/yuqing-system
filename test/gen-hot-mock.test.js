'use strict';
/**
 * Mock 数据生成脚本单元测试。
 * 覆盖：平台元数据、确定性、原始结构、与解析器的契约、落盘与清单、幂等、CLI。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const hotSources = require('../src/core/hotSources');
const mock = require('../scripts/gen-hot-mock');

const PLATFORM_ORDER = ['weibo', 'douyin', 'bilibili', 'zhihu', 'toutiao', 'baidu'];
const SCRIPT = path.join(__dirname, '..', 'scripts', 'gen-hot-mock.js');

const PARSERS = {
  weibo: hotSources.parseWeibo,
  douyin: hotSources.parseDouyin,
  bilibili: hotSources.parseBilibili,
  zhihu: hotSources.parseZhihu,
  toutiao: hotSources.parseToutiao,
  baidu: hotSources.parseBaidu,
};

/** 统计各平台原始条目数（含无效条目） */
function rawCount(platform, payload) {
  switch (platform) {
    case 'weibo': return payload.data.realtime.length;
    case 'douyin': return payload.word_list.length;
    case 'bilibili': return payload.data.trending.list.length;
    case 'zhihu': return payload.data.length;
    case 'toutiao': return payload.data.length;
    case 'baidu':
      return payload.data.cards.reduce((n, card) => n + (card.content || []).reduce((m, g) => {
        if (Array.isArray(g.content)) return m + g.content.length;
        return m + (g.word ? 1 : 0);
      }, 0), 0);
    default: return 0;
  }
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yq-hot-mock-'));
}

/* ---------------- 数据结构 ---------------- */

test('buildMocks：返回 6 个平台且元数据完整', () => {
  const mocks = mock.buildMocks();
  assert.deepEqual(Object.keys(mocks), PLATFORM_ORDER);

  for (const [platform, m] of Object.entries(mocks)) {
    assert.equal(m.file, `${platform}.json`);
    assert.ok(Number.isInteger(m.count) && m.count > 0, `${platform} count 应为正整数`);
    assert.equal(typeof m.note, 'string');
    assert.ok(m.note.length > 0, `${platform} note 不应为空`);
    assert.equal(typeof m.payload, 'object');
    assert.ok(m.payload !== null);
  }
});

test('buildMocks：多次生成结果一致（确定性）', () => {
  assert.deepEqual(mock.buildMocks(), mock.buildMocks());
  assert.equal(JSON.stringify(mock.buildMocks()), JSON.stringify(mock.buildMocks()));
});

test('buildMocks：元数据 count 与原始条目数一致', () => {
  const mocks = mock.buildMocks();
  for (const [platform, m] of Object.entries(mocks)) {
    assert.equal(m.count, rawCount(platform, m.payload), `${platform} count 与原始条数不一致`);
  }
});

test('buildMocks：原始结构贴合真实接口字段', () => {
  const mocks = mock.buildMocks();

  // 微博：data.realtime，含广告、缺失 num、重复标题
  const weibo = mocks.weibo.payload.data.realtime;
  assert.ok(Array.isArray(weibo));
  assert.ok(weibo.every(x => typeof x.word === 'string'));
  assert.ok(weibo.some(x => x.is_ad === 1));
  assert.ok(weibo.some(x => x.word && x.num === undefined));
  const weiboWords = weibo.map(x => x.word);
  assert.ok(weiboWords.length > new Set(weiboWords).size, '应包含重复标题用于测试去重');

  // 抖音：word_list，含空 word
  assert.ok(Array.isArray(mocks.douyin.payload.word_list));
  assert.ok(mocks.douyin.payload.word_list.some(x => x.word === ''));

  // B站：data.trending.list，字段 show_name/heat_score
  const bili = mocks.bilibili.payload.data.trending.list;
  assert.ok(Array.isArray(bili));
  for (const x of bili) {
    assert.equal(typeof x.show_name, 'string');
    assert.equal(typeof x.heat_score, 'number');
  }

  // 知乎：data[].target，含万/亿/裸数字热度
  const zhihu = mocks.zhihu.payload.data;
  assert.ok(Array.isArray(zhihu));
  for (const x of zhihu) {
    assert.equal(typeof x.target.title, 'string');
    assert.equal(typeof x.detail_text, 'string');
  }
  assert.ok(zhihu.some(x => x.detail_text.includes('万')));
  assert.ok(zhihu.some(x => x.detail_text.includes('亿')));
  assert.ok(zhihu.some(x => /^\d+\s*热度$/.test(x.detail_text)));

  // 头条：data[]，字段 Title/Url/HotValue
  const toutiao = mocks.toutiao.payload.data;
  assert.ok(Array.isArray(toutiao));
  for (const x of toutiao) {
    assert.equal(typeof x.Title, 'string');
    assert.equal(typeof x.Url, 'string');
    assert.equal(typeof x.HotValue, 'number');
  }

  // 百度：嵌套卡片，含空分组与单条直挂
  const cards = mocks.baidu.payload.data.cards;
  assert.ok(Array.isArray(cards) && cards.length >= 2);
  const groups = cards.flatMap(c => c.content || []);
  assert.ok(groups.some(g => !g.word && !Array.isArray(g.content)), '应包含空分组');
  assert.ok(groups.some(g => g.word && !g.content), '应包含单条直挂条目');
  const baiduItems = groups.flatMap(g => (Array.isArray(g.content) ? g.content : [g])).filter(g => g.word);
  assert.ok(baiduItems.some(x => x.isTop === true));
});

/* ---------------- 与解析器的契约 ---------------- */

test('6 个平台的 Mock 数据均可被对应解析器消费', () => {
  const mocks = mock.buildMocks();

  for (const [platform, m] of Object.entries(mocks)) {
    const rows = PARSERS[platform](m.payload);
    assert.ok(rows.length >= 8, `${platform} 解析条目应不少于 8 条，实际 ${rows.length}`);
    assert.ok(rows.length <= m.count, `${platform} 解析条目不应超过原始条数`);
    for (const r of rows) {
      assert.ok(r.title, `${platform} 标题不能为空`);
      assert.ok(Number.isInteger(r.heat) && r.heat > 0, `${platform} 热度应为正整数`);
      assert.equal(typeof r.url, 'string');
    }
  }
});

test('微博过滤广告/重复，知乎热度与链接兜底符合预期', () => {
  const mocks = mock.buildMocks();

  const weibo = PARSERS.weibo(mocks.weibo.payload);
  assert.equal(weibo.length, 8);
  assert.ok(!weibo.some(r => r.title.includes('推广')));
  assert.equal(weibo.filter(r => r.title === '高校AI助教走进课堂引热议').length, 1);

  const zhihu = PARSERS.zhihu(mocks.zhihu.payload);
  assert.equal(zhihu.length, 8);
  assert.ok(zhihu.some(r => r.heat === 14790000));
  assert.ok(zhihu.some(r => r.heat === 120000000));
  assert.equal(zhihu[0].url, 'https://www.zhihu.com/question/2108654680351797564');
  assert.equal(zhihu[2].url, 'https://www.zhihu.com/question/2002');
});

/* ---------------- 落盘与清单 ---------------- */

test('generate：写出 6 份数据与清单，内容与 buildMocks 一致', () => {
  const dir = path.join(tmpDir(), 'nested', 'hot');
  try {
    const result = mock.generate(dir);
    assert.equal(result.dir, dir);
    assert.equal(result.files.length, 7);
    assert.equal(result.platforms.length, 6);

    const mocks = mock.buildMocks();
    for (const [platform, m] of Object.entries(mocks)) {
      const raw = fs.readFileSync(path.join(dir, m.file), 'utf8');
      assert.ok(raw.endsWith('\n'), `${m.file} 应以换行结尾`);
      assert.deepEqual(JSON.parse(raw), m.payload, `${m.file} 内容应与 buildMocks 一致`);
      assert.ok(PARSERS[platform](JSON.parse(raw)).length > 0);
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    assert.equal(manifest.generator, 'scripts/gen-hot-mock.js');
    assert.deepEqual(manifest.platforms.map(p => p.platform), PLATFORM_ORDER);
    for (const p of manifest.platforms) {
      assert.equal(p.file, mocks[p.platform].file);
      assert.equal(p.count, mocks[p.platform].count);
      assert.equal(p.note, mocks[p.platform].note);
    }
  } finally {
    fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true });
  }
});

test('generate：重复执行结果幂等（文件字节一致）', () => {
  const dir = tmpDir();
  try {
    mock.generate(dir);
    const before = new Map();
    for (const name of fs.readdirSync(dir)) {
      before.set(name, fs.readFileSync(path.join(dir, name), 'utf8'));
    }

    mock.generate(dir);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...before.keys()].sort());
    for (const [name, content] of before) {
      assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), content, `${name} 二次生成应保持一致`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI：--out 指定目录可生成夹具', () => {
  const dir = tmpDir();
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, '--out', dir], { encoding: 'utf8' });
    assert.ok(stdout.includes('热榜 Mock 数据已生成'));
    for (const name of ['weibo', 'douyin', 'bilibili', 'zhihu', 'toutiao', 'baidu', 'index']) {
      assert.ok(fs.existsSync(path.join(dir, `${name}.json`)), `${name}.json 应已生成`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
