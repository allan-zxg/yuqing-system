'use strict';
const test = require('node:test');
const assert = require('node:assert');
const sentiment = require('../src/core/sentiment');

test('正面表达判为正面', () => {
  const r = sentiment.analyze('学校招生工作获得表彰，成绩优秀');
  assert.strictEqual(r.sentiment, 'positive');
  assert.ok(r.score > 0);
});

test('负面表达判为负面', () => {
  const r = sentiment.analyze('学校出现违规乱收费问题，家长表示失望');
  assert.strictEqual(r.sentiment, 'negative');
  assert.ok(r.score < 0);
});

test('否定词翻转极性', () => {
  const ok = sentiment.analyze('这项服务很好');
  const no = sentiment.analyze('这项服务不好');
  assert.ok(ok.score > 0);
  assert.ok(no.score < 0, '否定词应使正面词转为负面');
});

test('程度副词放大强度', () => {
  const normal = sentiment.analyze('成绩提升');
  const strong = sentiment.analyze('成绩大幅提升');
  assert.ok(Math.abs(strong.score) >= Math.abs(normal.score));
});

test('敏感词命中并罚分', () => {
  const r = sentiment.analyze('学校被曝虚假宣传，引发投诉');
  assert.strictEqual(r.sensitive, true);
  assert.ok(r.sensitiveWords.length > 0);
  assert.ok(r.score < 0);
});

test('中性文本不误判', () => {
  const r = sentiment.analyze('会议于今日上午在北京召开，与会人员若干');
  assert.strictEqual(r.sentiment, 'neutral');
});

test('空文本返回中性', () => {
  const r = sentiment.analyze('');
  assert.strictEqual(r.sentiment, 'neutral');
  assert.strictEqual(r.score, 0);
});
