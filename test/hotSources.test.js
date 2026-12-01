'use strict';
/**
 * 真实平台热榜适配器单元测试。
 * 只测试解析与聚合逻辑（纯函数 + 依赖注入），不发起真实网络请求。
 */
const test = require('node:test');
const assert = require('node:assert');

const hotSources = require('../src/core/hotSources');

/* ---------------- 微博 ---------------- */

test('微博：解析 realtime，过滤广告与空标题，生成搜索链接', () => {
  const rows = hotSources.parseWeibo({
    data: {
      realtime: [
        { word: '高校AI助教进课堂', num: 1432000 },
        { word: '广告话题', num: 900000, is_ad: 1 },
        { word: '' },
        { word: '无热度字段话题' },
        { word: '高校AI助教进课堂', num: 2 },
      ],
    },
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, '高校AI助教进课堂');
  assert.equal(rows[0].heat, 1432000);
  assert.equal(rows[0].url, 'https://s.weibo.com/weibo?q=%23%E9%AB%98%E6%A0%A1AI%E5%8A%A9%E6%95%99%E8%BF%9B%E8%AF%BE%E5%A0%82%23');
  assert.equal(rows[1].title, '无热度字段话题');
  assert.ok(rows[1].heat > 0);
});

test('微博：空响应返回空数组', () => {
  assert.deepEqual(hotSources.parseWeibo({}), []);
  assert.deepEqual(hotSources.parseWeibo(null), []);
});

/* ---------------- 抖音 ---------------- */

test('抖音：兼容顶层与 data.word_list 两种结构', () => {
  const top = hotSources.parseDouyin({
    word_list: [{ word: '神舟二十四号发射圆满成功', hot_value: 12000000 }],
  });
  assert.equal(top.length, 1);
  assert.equal(top[0].heat, 12000000);
  assert.equal(top[0].url, `https://www.douyin.com/search/${encodeURIComponent('神舟二十四号发射圆满成功')}`);

  const nested = hotSources.parseDouyin({
    data: { word_list: [{ word: '校园银杏大道', hot_value: 768000 }, { word: '' }] },
  });
  assert.equal(nested.length, 1);
  assert.equal(nested[0].title, '校园银杏大道');
});

/* ---------------- B站 ---------------- */

test('B站：解析 trending.list 并生成搜索链接', () => {
  const rows = hotSources.parseBilibili({
    data: { trending: { list: [{ show_name: '国产大模型实测对比', heat_score: 2480000 }] } },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].heat, 2480000);
  assert.equal(rows[0].url, `https://search.bilibili.com/all?keyword=${encodeURIComponent('国产大模型实测对比')}`);
});

/* ---------------- 知乎 ---------------- */

test('知乎：解析热度文案（万/亿/裸数字）', () => {
  assert.equal(hotSources.parseZhihuHeat('1479 万热度'), 14790000);
  assert.equal(hotSources.parseZhihuHeat('1.2 亿热度'), 120000000);
  assert.equal(hotSources.parseZhihuHeat('368 热度'), 368);
  assert.equal(hotSources.parseZhihuHeat(''), 0);
  assert.equal(hotSources.parseZhihuHeat(null), 0);
});

test('知乎：api 链接转为网页链接，缺少链接时为空', () => {
  const rows = hotSources.parseZhihu({
    data: [
      {
        target: { title: '神舟二十四号载人飞船发射取得圆满成功', url: 'https://api.zhihu.com/questions/2108654680351797564' },
        detail_text: '1479 万热度',
      },
      { target: { title: '无链接问题' }, detail_text: '1.2 亿热度' },
      { target: { title: '' }, detail_text: '10 万热度' },
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].url, 'https://www.zhihu.com/question/2108654680351797564');
  assert.equal(rows[0].heat, 14790000);
  assert.equal(rows[1].url, '');
  assert.equal(rows[1].heat, 120000000);
});

/* ---------------- 今日头条 ---------------- */

test('今日头条：解析 data[] 的 Title/Url/HotValue', () => {
  const rows = hotSources.parseToutiao({
    data: [{ Title: '职业教育产教融合新政发布', Url: 'https://www.toutiao.com/trending/1', HotValue: 1386000 }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, '职业教育产教融合新政发布');
  assert.equal(rows[0].url, 'https://www.toutiao.com/trending/1');
  assert.equal(rows[0].heat, 1386000);
});

/* ---------------- 百度 ---------------- */

test('百度：解析嵌套卡片并按名次折算热度，空分组不报错', () => {
  const rows = hotSources.parseBaidu({
    data: {
      cards: [{
        content: [
          { content: [{ word: '培养更多高技能人才', url: 'https://m.baidu.com/s?word=a', isTop: true }, { word: '第二条热搜' }] },
          {},
        ],
      }],
    },
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, '培养更多高技能人才');
  assert.equal(rows[0].heat, 1100000);
  assert.ok(rows[1].heat < rows[0].heat);
  assert.ok(rows[1].heat >= 10000);
});

/* ---------------- 通用清洗 ---------------- */

test('标题清洗：去 HTML 标签、还原实体、压缩空白', () => {
  assert.equal(hotSources.cleanTitle('  <em>热点</em>  A &amp; B  '), '热点 A & B');
  assert.equal(hotSources.cleanTitle('\n\t多行   空白\n'), '多行 空白');
  assert.equal(hotSources.cleanTitle(null), '');
});

test('归一化：平台内去重并最多保留 50 条', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ title: `话题${i}`, heat: i + 1, url: '' }));
  many.push({ title: '话题0', heat: 999, url: 'dup' });
  const rows = hotSources.normalize(many);
  assert.equal(rows.length, 50);
  assert.equal(rows[0].heat, 1);
});

/* ---------------- 聚合 ---------------- */

test('refreshAll：汇总成功/空/异常源，并拍平 items', async () => {
  const result = await hotSources.refreshAll([
    {
      platform: 'ok',
      name: '正常源',
      fn: async () => [
        { title: '条目一', url: 'https://a/1', heat: 100 },
        { title: '条目二', url: '', heat: 200 },
      ],
    },
    { platform: 'empty', name: '空源', fn: async () => [] },
    { platform: 'fail', name: '失败源', fn: async () => { throw new Error('HTTP 500'); } },
  ]);

  assert.equal(result.sources.length, 3);
  const ok = result.sources.find(s => s.platform === 'ok');
  const empty = result.sources.find(s => s.platform === 'empty');
  const fail = result.sources.find(s => s.platform === 'fail');

  assert.deepEqual(
    { ok: ok.ok, count: ok.count, error: ok.error },
    { ok: true, count: 2, error: '' }
  );
  assert.equal(empty.ok, false);
  assert.equal(empty.error, '接口返回空列表');
  assert.equal(fail.ok, false);
  assert.equal(fail.error, 'HTTP 500');

  // sources 不应携带 items 明细
  assert.equal(ok.items, undefined);

  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items.map(x => `${x.platform}|${x.title}`), ['ok|条目一', 'ok|条目二']);
});

test('refreshAll：默认适配器覆盖 6 个平台且结构完整', () => {
  const keys = hotSources.ADAPTERS.map(a => a.platform);
  assert.deepEqual(keys, ['weibo', 'douyin', 'bilibili', 'zhihu', 'toutiao', 'baidu']);
  for (const a of hotSources.ADAPTERS) {
    assert.equal(typeof a.fn, 'function');
    assert.ok(a.name);
  }
});
