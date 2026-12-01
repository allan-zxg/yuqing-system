'use strict';
/** 舆情严重程度分级测试 */
const test = require('node:test');
const assert = require('node:assert');
const severity = require('../src/core/severity');

test('严重：涉及人身安全、食物中毒、报警与媒体曝光', () => {
  const r = severity.classify({
    text: '江西软件职业技术大学食堂吃出异物，多名学生食物中毒，已报警，媒体曝光',
    sentiment: 'negative',
    platform: 'douyin',
    interaction: { like: 2000, comment: 300, share: 800 },
  });
  assert.equal(r.level, 'critical');
  assert.equal(r.label, '严重');
  assert.ok(r.score >= 75);
  assert.ok(r.reasons.includes('食物中毒'));
});

test('严重：坠楼身亡等重大事件即使情感为中性也需升级', () => {
  const r = severity.classify({ text: '网传江西软件职业技术大学学生坠楼身亡，警方介入', sentiment: 'neutral' });
  assert.equal(r.level, 'critical');
  assert.ok(r.reasons.includes('坠楼'));
});

test('一般严重：集中吐槽、避雷、乱收费、停水停电', () => {
  const r = severity.classify({
    text: '避雷江西软件职业技术大学，最垃圾的学校，千万别报，学费一年3万，宿舍停水停电',
    sentiment: 'negative',
    platform: 'xiaohongshu',
    interaction: { like: 300, comment: 60 },
  });
  assert.equal(r.level, 'high');
  assert.equal(r.label, '一般严重');
  assert.ok(r.score >= 40 && r.score < 75);
});

test('一般舆情：普通负面但无集中投诉或重大风险', () => {
  const r = severity.classify({ text: '江西软件职业技术大学今天下雨，出门不太方便', sentiment: 'negative' });
  assert.equal(r.level, 'normal');
  assert.equal(r.label, '一般舆情');
});

test('一般舆情：正面内容不因热词误判', () => {
  const r = severity.classify({
    text: '江西软件职业技术大学学生获技能大赛一等奖，媒体曝光报道',
    sentiment: 'positive',
    interaction: { like: 5000, share: 900 },
  });
  assert.equal(r.level, 'normal');
  assert.equal(r.label, '一般舆情');
});

test('敏感/违规标记会提升评分', () => {
  const plain = severity.classify({ text: '江软食堂饭菜难吃', sentiment: 'negative', platform: 'xiaohongshu' });
  const flagged = severity.classify({
    text: '江软食堂饭菜难吃', sentiment: 'negative', platform: 'xiaohongshu',
    sensitive: true, violation: '敏感词:维权',
  });
  assert.ok(flagged.score > plain.score);
});

test('label 映射与未知等级兜底', () => {
  assert.equal(severity.label('critical'), '严重');
  assert.equal(severity.label('high'), '一般严重');
  assert.equal(severity.label('normal'), '一般舆情');
  assert.equal(severity.label('unknown'), '一般舆情');
});

test('严重：单个硬性重大词在低热度下也直接升级', () => {
  const r = severity.classify({ text: '网传江西软件职业技术大学学生坠楼', sentiment: 'neutral' });
  assert.equal(r.level, 'critical');
  assert.equal(r.label, '严重');
  assert.ok(r.score < 75, '该样例本身热度不高，应由硬性规则升级');
  assert.ok(r.reasons.includes('坠楼'));
});

test('一般严重：单个非硬性重大词且无其他风险信号时不误判严重', () => {
  const r = severity.classify({
    text: '江西软件职业技术大学保安报警处理宿舍纠纷',
    sentiment: 'negative',
    platform: 'xiaohongshu',
  });
  assert.equal(r.level, 'high');
  assert.equal(r.label, '一般严重');
  assert.ok(r.reasons.includes('报警'));
});

test('严重：同时命中两个重大词即升级，无需达到分值阈值', () => {
  const r = severity.classify({ text: '江西软件职业技术大学报警并立案调查', sentiment: 'neutral' });
  assert.equal(r.level, 'critical');
  assert.ok(r.score < 75, '分值未达 75 时应由多词规则升级');
  assert.ok(r.reasons.includes('报警'));
  assert.ok(r.reasons.includes('立案'));
});

test('互动热度按点赞/评论分档加分', () => {
  const base = { text: '江西软件职业技术大学食堂难吃', sentiment: 'negative', platform: 'xiaohongshu' };
  const plain = severity.classify(base);
  const low = severity.classify({ ...base, interaction: { like: 300 } });
  const mid = severity.classify({ ...base, interaction: { like: 1000 } });
  const high = severity.classify({ ...base, interaction: { like: 2000 } });

  assert.equal(low.score - plain.score, 6, '点赞 300 应加 6 分');
  assert.equal(mid.score - plain.score, 12, '点赞 1000 应加 12 分');
  assert.equal(high.score - plain.score, 20, '点赞 2000 应加 20 分');

  const byComment = severity.classify({ ...base, interaction: { comment: 200 } });
  assert.equal(byComment.score - plain.score, 20, '评论 200 应加 20 分');
});

test('平台权重：小红书/抖音高于微博与其他平台', () => {
  const text = '江西软件职业技术大学食堂难吃';
  const dy = severity.classify({ text, sentiment: 'negative', platform: 'douyin' });
  const xhs = severity.classify({ text, sentiment: 'negative', platform: 'xiaohongshu' });
  const wb = severity.classify({ text, sentiment: 'negative', platform: 'weibo' });
  const other = severity.classify({ text, sentiment: 'negative', platform: 'other' });

  assert.equal(dy.score, xhs.score);
  assert.equal(dy.score - wb.score, 1);
  assert.equal(dy.score - other.score, 6);
});

test('评分封顶 100 且不越界', () => {
  const r = severity.classify({
    text: '江西软件职业技术大学食堂食物中毒，已报警，媒体曝光，学生集体维权',
    sentiment: 'negative',
    platform: 'douyin',
    interaction: { like: 9999, comment: 999, share: 999 },
  });
  assert.equal(r.score, 100);
  assert.equal(r.level, 'critical');

  const samples = [
    { text: '江软食堂难吃', sentiment: 'negative' },
    { text: '江软坠楼身亡', sentiment: 'neutral' },
    { text: '江软获奖', sentiment: 'positive' },
    { text: '', sentiment: 'neutral' },
  ];
  for (const s of samples) {
    const x = severity.classify(s);
    assert.ok(Number.isInteger(x.score), '评分应为整数');
    assert.ok(x.score >= 0 && x.score <= 100, `评分越界：${x.score}`);
  }
});

test('reasons 去重且最多返回 8 个命中词', () => {
  const r = severity.classify({
    text: '避雷江软，举报、投诉、维权、退费、乱收费、虚假宣传、坑人、骗人、后悔、食堂、宿舍、停水停电',
    sentiment: 'negative',
  });
  assert.equal(new Set(r.reasons).size, r.reasons.length, 'reasons 不应重复');
  assert.equal(r.reasons.length, 8, 'reasons 应截断为 8 个');
});

test('标题与正文合并参与判定', () => {
  const r = severity.classify({
    title: '江西软件职业技术大学',
    content: '避雷，宿舍停水停电',
    sentiment: 'negative',
  });
  assert.equal(r.level, 'high');
  for (const w of ['避雷', '停水', '停电']) {
    assert.ok(r.reasons.includes(w), `应命中：${w}`);
  }
});

test('正面内容命中硬性重大词仍需升级', () => {
  const r = severity.classify({
    text: '学校辟谣：网传江西软件职业技术大学学生坠楼身亡不实',
    sentiment: 'positive',
  });
  assert.equal(r.level, 'critical');
  assert.equal(r.label, '严重');
});

test('敏感与违规标记各加 15 分且可叠加', () => {
  const base = { text: '江软食堂饭菜难吃', sentiment: 'negative' };
  const plain = severity.classify(base);
  const sensitive = severity.classify({ ...base, sensitive: true });
  const violation = severity.classify({ ...base, violation: '敏感词:维权' });
  const both = severity.classify({ ...base, sensitive: true, violation: '敏感词:维权' });

  assert.equal(sensitive.score - plain.score, 15);
  assert.equal(violation.score - plain.score, 15);
  assert.equal(both.score - plain.score, 30);
});

test('一般舆情：普通生活吐槽不升级', () => {
  const r = severity.classify({
    text: '江西软件职业技术大学食堂难吃，宿舍没热水',
    sentiment: 'negative',
    platform: 'xiaohongshu',
  });
  assert.equal(r.level, 'normal');
  assert.equal(r.label, '一般舆情');
  assert.ok(r.score < 40, `普通吐槽评分不应达到一般严重：${r.score}`);
});
