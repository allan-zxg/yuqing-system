'use strict';
const test = require('node:test');
const assert = require('node:assert');
const match = require('../src/core/match');

const base = { id: 1, name: 't', subject: [], groups: [], excludes: [], ambiguous: [] };

test('分析词组内 AND、组间 OR', () => {
  const m = match.compile({ ...base, groups: [['招生', '学费'], ['就业']] });
  assert.strictEqual(match.matchText(m, '今年招生学费政策公布').matched, true, '组内两词都命中应匹配');
  assert.strictEqual(match.matchText(m, '只说招生不提费用').matched, false, '组内缺一词不应匹配');
  assert.strictEqual(match.matchText(m, '就业形势分析').matched, true, '另一组命中应匹配');
});

test('排除词命中即丢弃', () => {
  const m = match.compile({ ...base, subject: ['软件大学'], groups: [['招生']], excludes: ['招聘'] });
  assert.strictEqual(match.matchText(m, '软件大学招生简章发布').matched, true);
  assert.strictEqual(match.matchText(m, '软件大学招生招聘会').matched, false);
});

test('歧义词命中且未命中主体词时丢弃', () => {
  const m = match.compile({ ...base, groups: [['河北']], ambiguous: ['黄河北'] });
  assert.strictEqual(match.matchText(m, '黄河北岸风光秀丽').matched, false);
  assert.strictEqual(match.matchText(m, '河北高校招生情况').matched, true);
});

test('主体词与分析词为「与」关系', () => {
  const m = match.compile({ ...base, subject: ['软件大学'], groups: [['学费']] });
  assert.strictEqual(match.matchText(m, '软件大学学费标准公布').matched, true);
  assert.strictEqual(match.matchText(m, '其他大学学费标准公布').matched, false);
});

test('监测关键词：词间 OR，与主体词为 AND', () => {
  const m = match.compile({ ...base, subject: ['江西软件职业技术大学', '江软'], keywords: ['招生', '食堂'] });
  assert.strictEqual(match.matchText(m, '江软发布2026年招生简章').matched, true);
  assert.strictEqual(match.matchText(m, '江西软件职业技术大学食堂整改完成').matched, true);
  assert.strictEqual(match.matchText(m, '江西软件职业技术大学举行运动会').matched, false, '未命中关键词不应匹配');
  assert.strictEqual(match.matchText(m, '某高校发布招生简章').matched, false, '未命中主体词不应匹配');
  assert.deepEqual(match.matchText(m, '江软食堂推出新菜品').keywordHits, ['食堂']);
});

test('监测关键词：未设置时不参与过滤', () => {
  const m = match.compile({ ...base, subject: ['软件大学'] });
  assert.deepEqual(m.keywords, []);
  assert.strictEqual(match.matchText(m, '软件大学发布通知').matched, true);
});

test('配额校验：监测关键词不超过上限', () => {
  const keywords = Array.from({ length: match.MAX_KEYWORDS + 1 }, (_, i) => `词${i}`);
  assert.throws(() => match.compile({ ...base, keywords }), new RegExp(`超过上限 ${match.MAX_KEYWORDS} 个`));
});

test('英文不区分大小写', () => {
  const m = match.compile({ ...base, groups: [['AI']] });
  assert.strictEqual(match.matchText(m, 'ai 技术进校园').matched, true);
});

test('配额校验：分析词最多 10 组', () => {
  const groups = Array.from({ length: 11 }, (_, i) => ['词' + i]);
  assert.throws(() => match.compile({ ...base, groups }), /超过上限/);
});

test('配额校验：术语总数最多 150 个', () => {
  const groups = [Array.from({ length: 151 }, (_, i) => '词' + i)];
  assert.throws(() => match.compile({ ...base, groups }), /超过上限/);
});

test('主体词与分析词不得同时为空', () => {
  assert.throws(() => match.compile({ ...base }), /至少需设置一项/);
});

test('文本归一化：全角、空格与零宽字符不影响命中', () => {
  const m = match.compile({ ...base, subject: ['江西软件职业技术大学'] });
  assert.strictEqual(match.matchText(m, '江西 软件职业 技术大学 发布').matched, true);
  assert.strictEqual(match.matchText(m, '江西软件职业技术大学　发布').matched, true, '全角空格不应阻断');
  assert.strictEqual(match.matchText(m, '江西软件\u200b职业技术大学发布').matched, true, '零宽字符不应阻断');
  assert.strictEqual(match.normalizeText('ＡＩ 技术'), 'ai技术', '全角转半角并去空白');
});

test('校名变体：职业技术大学 兼容 职业大学 / 职业技术学院', () => {
  const variants = match.expandSubject('江西软件职业技术大学');
  assert.ok(variants.includes('江西软件职业技术大学'));
  assert.ok(variants.includes('江西软件职业大学'));
  assert.ok(variants.includes('江西软件职业技术学院'));
  const m = match.compile({ ...base, subject: ['江西软件职业技术大学'] });
  assert.strictEqual(match.matchText(m, '江西软件职业大学举行开学典礼').matched, true);
  assert.strictEqual(match.matchText(m, '江西软件职业技术学院招生简章').matched, true);
});

test('宽松召回：仅命中主体词判定为 loose（待研判）', () => {
  const m = match.compile({ ...base, subject: ['江西软件职业技术大学'], keywords: ['食堂'] });
  const r = match.matchText(m, '江西软件职业技术大学举行运动会');
  assert.strictEqual(r.matched, false, '未命中关键词不算严格命中');
  assert.strictEqual(r.looseMatched, true, '主体命中应进入待研判');
  assert.strictEqual(r.level, 'loose');
});

test('宽松召回：限定关键词时 matchAll 默认不返回 loose，开启后返回', () => {
  const m = match.compile({ ...base, id: 9, name: '江软', subject: ['江西软件职业技术大学'], keywords: ['食堂'] });
  const text = '江西软件职业技术大学举行运动会';
  assert.deepStrictEqual(match.matchAll([m], text), []);
  const loose = match.matchAll([m], text, { includeLoose: true });
  assert.strictEqual(loose.length, 1);
  assert.strictEqual(loose[0].level, 'loose');
  assert.strictEqual(loose[0].schemeId, 9);
});

test('校区弱别名：短校区名判定为弱主体', () => {
  assert.strictEqual(match.isWeakSubject('九龙湖校区'), true);
  assert.strictEqual(match.isWeakSubject('江西软件职业技术大学'), false);
  assert.strictEqual(match.isWeakSubject('江西软件职业技术大学九龙湖校区'), false, '长全称不算弱别名');
});

