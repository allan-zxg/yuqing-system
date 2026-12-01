'use strict';
/**
 * 江西软件职业技术大学关键词库方案单元测试。
 * 覆盖：规模与配额、去重与清洗、主体词、分类覆盖、品牌组合、方案结构、匹配语义。
 */
const test = require('node:test');
const assert = require('node:assert');

const keywordSeed = require('../scripts/seed-school-keywords');
const match = require('../src/core/match');

const { ALIASES, CATEGORIES, BRANDS, COMBO_TOPICS, SCHEME_NAME } = keywordSeed;

test('关键词库：总数不低于 1000 且不超过系统配额', () => {
  const list = keywordSeed.buildKeywords();
  assert.ok(list.length >= 1000, `关键词仅 ${list.length} 个，未达到 1000`);
  assert.ok(list.length <= match.MAX_KEYWORDS, `关键词 ${list.length} 个，超过上限 ${match.MAX_KEYWORDS}`);
  assert.equal(match.MAX_KEYWORDS, 2000);
});

test('关键词库：去重且无空值、无分隔符', () => {
  const list = keywordSeed.buildKeywords();
  assert.equal(new Set(list).size, list.length, '关键词应无重复');

  for (const w of list) {
    assert.equal(typeof w, 'string');
    assert.equal(w, w.trim(), `关键词不应有首尾空格：${w}`);
    assert.ok(w.length > 0, '关键词不应为空');
    assert.ok(!/[,，;；\n\r]/.test(w), `关键词不应包含分隔符：${w}`);
  }
});

test('关键词库：构建结果确定，重复调用一致', () => {
  assert.deepEqual(keywordSeed.buildKeywords(), keywordSeed.buildKeywords());
});

test('关键词库：主体词覆盖学校全称、简称与校区', () => {
  assert.equal(ALIASES.length, 9);
  assert.equal(new Set(ALIASES).size, ALIASES.length);
  for (const required of ['江西软件职业技术大学', '江软', '江西软件学院', '先锋软件学院', '湾里校区', '罗亭校区']) {
    assert.ok(ALIASES.includes(required), `主体词缺少：${required}`);
  }
});

test('关键词库：全部分类均有内容，核心舆情场景已覆盖', () => {
  const names = Object.keys(CATEGORIES);
  assert.deepEqual(names, [
    '招生录取', '教学科研', '学生管理', '校园安全', '后勤保障', '就业实习', '声誉舆情',
    '党建思政与校园文化', '学生吐槽与避雷', '举报投诉与维权', '收费退费与贷款', '实习就业维权', '校园生活与安全',
    '社群群聊与传播', '短视频与种草平台话术',
  ]);
  assert.ok(names.length >= 15, `分类数应为 15，实际 ${names.length}`);

  for (const [name, list] of Object.entries(CATEGORIES)) {
    assert.ok(Array.isArray(list));
    assert.ok(list.length >= 40, `${name} 分类仅 ${list.length} 个词`);
    assert.ok(list.every(w => typeof w === 'string' && w.trim() === w && w.length > 0), `${name} 存在空词或首尾空格`);
  }

  const all = new Set(keywordSeed.buildKeywords());
  for (const required of [
    '招生', '录取', '学费', '宿舍', '食堂', '就业', '校园霸凌', '心理健康', '消防',
    '食品安全', '师德师风', '舆情', '投诉', '举报', '专升本', '职业本科', '校企合作', '实训',
    '避雷', '避坑', '吐槽', '劝退', '退费', '押金不退', '乱收费', '虚假宣传', '强制实习',
    '就业率造假', '吃出异物', '食物中毒', '甲醛', '停水停电', '小红书曝光', '抖音曝光',
  ]) {
    assert.ok(all.has(required), `关键词库缺少核心场景词：${required}`);
  }
});

test('关键词库：品牌组合词已生成并计入总数', () => {
  const all = new Set(keywordSeed.buildKeywords());
  for (const brand of BRANDS) {
    for (const topic of ['招生', '食堂', '就业']) {
      assert.ok(COMBO_TOPICS.includes(topic));
      assert.ok(all.has(brand + topic), `缺少组合词：${brand}${topic}`);
    }
  }
});

test('关键词库：方案结构可直接编译且符合配额', () => {
  const payload = keywordSeed.buildPayload();
  assert.equal(payload.name, SCHEME_NAME);
  assert.equal(payload.enabled, true);
  assert.deepEqual(payload.groups, []);
  assert.deepEqual(payload.excludes, []);
  assert.equal(payload.subject.length, ALIASES.length);
  assert.equal(payload.keywords.length, keywordSeed.buildKeywords().length);

  const compiled = match.compile({ id: 1, ...payload });
  assert.ok(compiled.subject.length >= ALIASES.length, '编译后应保留全部原始别名并附加校名变体');
  for (const alias of ALIASES) {
    assert.ok(compiled.subject.includes(alias), `编译后缺少原始别名：${alias}`);
  }
  assert.equal(compiled.keywords.length, payload.keywords.length);
  assert.equal(compiled.groups.length, 0);
});

test('关键词库：学校主体与关键词需同时命中', () => {
  const m = match.compile({ id: 1, ...keywordSeed.buildPayload() });

  const cases = [
    ['江西软件职业技术大学食堂卫生问题引关注', true],
    ['江软2026年招生简章发布', true],
    ['江西软件学院学生反映宿舍停水', true],
    ['湾里校区开展消防演练', true],
    ['江西软件职业技术大学举行春季运动会', true],
    ['避雷江西软件职业技术大学，最垃圾的学校，千万别报', true],
    ['某高校食堂卫生问题引关注', false],
    ['江西软件职业技术大学发布通知', false],
  ];

  for (const [text, expected] of cases) {
    const r = match.matchText(m, text);
    assert.equal(r.matched, expected, `${text} 期望 ${expected}，实际 ${r.matched}`);
  }

  const hits = match.matchText(m, '江西软件职业技术大学食堂卫生问题引关注').keywordHits;
  assert.ok(hits.includes('食堂'));
  assert.ok(hits.includes('食堂卫生'));
});

test('关键词库：附件主题词（退宿、押金、助学贷款、交通、学历歧视）已覆盖', () => {
  const all = new Set(keywordSeed.buildKeywords());
  for (const required of [
    '退宿', '办理退宿', '离校', '离校手续', '宿舍押金', '押金不退', '退押金',
    '助学贷款', '生源地贷款', '学费减免', '减免5000', '困难补助', '绿色通道',
    '山里', '山路', '交通不便', '打车贵', '出门几十块', '黑车',
    '学历歧视', '第一学历', '第一学历歧视', '专升本歧视', '民办歧视',
    '删帖', '控评', '压热搜', '水军', '危机公关',
    '强制实习', '实习工资低', '拖欠工资', '就业率造假', '虚假宣传', '不退费',
  ]) {
    assert.ok(all.has(required), `缺少附件主题词：${required}`);
  }
});

test('关键词库：品牌 × 学生吐槽组合词齐全', () => {
  const all = new Set(keywordSeed.buildKeywords());
  const complaintTopics = ['避雷', '举报', '投诉', '退费', '吐槽', '坑人', '垃圾学校', '千万别来', '不退费', '停水停电'];
  for (const brand of BRANDS) {
    for (const topic of complaintTopics) {
      assert.ok(all.has(brand + topic), `缺少吐槽组合词：${brand}${topic}`);
    }
  }
});

test('关键词库：每个品牌至少生成 50 个组合词', () => {
  const list = keywordSeed.buildKeywords();
  for (const brand of BRANDS) {
    const count = list.filter(w => w.startsWith(brand)).length;
    assert.ok(count >= 50, `${brand} 组合词仅 ${count} 个，低于 50`);
  }
});

test('关键词库：所有分类词均已并入最终关键词库', () => {
  const all = new Set(keywordSeed.buildKeywords());
  for (const [name, words] of Object.entries(CATEGORIES)) {
    for (const w of words) {
      assert.ok(all.has(w), `${name} 分类词未进入关键词库：${w}`);
    }
  }
});

test('关键词库：小红书/抖音真实吐槽句式可命中', () => {
  const m = match.compile({ id: 1, ...keywordSeed.buildPayload() });
  const cases = [
    ['小红书避雷江软：宿舍停水停电，食堂难吃，学费还贵', true],
    ['抖音曝光江西软件职业技术大学强制实习，还拖欠工资', true],
    ['江西软件职业技术大学退宿不给退押金，离校手续拖了两个月', true],
    ['江西软件职业技术大学助学贷款减免5000元怎么申请', true],
    ['江西软件学院学历歧视，第一学历直接被拒', true],
    ['在江西软件职业技术大学读书，食堂吃出异物', true],
    ['江软避雷帖：新生千万别来', true],
    ['隔壁大学食堂难吃，大家避雷', false],
    ['江西软件职业技术大学发布放假通知', false],
  ];

  for (const [text, expected] of cases) {
    const r = match.matchText(m, text);
    assert.equal(r.matched, expected, `${text} 期望 ${expected}，实际 ${r.matched}`);
  }
});
