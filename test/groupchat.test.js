'use strict';
/**
 * 群聊监控管线测试：QQ/微信群消息 → 匹配 → 入库(articles + platform_contents) → 严重度分级。
 * 使用独立临时数据库，不污染生产库。覆盖匹配语义、去重、专属群模式、严重度与企业微信加解密。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

// 必须在 require repo 之前指定临时库
const TMP_DB = path.join(os.tmpdir(), `groupchat-test-${process.pid}.db`);
process.env.YQ_DB = TMP_DB;

const repo = require('../src/store/repo');
const groupIngest = require('../src/core/groupIngest');
const wechatgroup = require('../src/fetch/wechatgroup');

// 种一个最小方案，测试确定性不依赖完整关键词库
let SCHEME_ID;
function seedScheme() {
  const created = repo.createScheme({
    name: '群聊测试方案',
    subject: ['江西软件职业技术大学', '江软'],
    keywords: ['退费', '避雷', '坠楼', '报警', '拉横幅', '投诉'],
    industry: '', groups: [], excludes: [], ambiguous: [], enabled: true,
  });
  SCHEME_ID = String(created.id);
}

test.before(() => {
  seedScheme();
  groupIngest.resetMatchers();
});

test.after(() => {
  try { fs.unlinkSync(TMP_DB); } catch (_) { /* noop */ }
  try { fs.unlinkSync(TMP_DB + '-wal'); } catch (_) { /* noop */ }
  try { fs.unlinkSync(TMP_DB + '-shm'); } catch (_) { /* noop */ }
});

test('群聊：主体+监测词严格命中 → 同时写入 articles 与 platform_contents', () => {
  const r = groupIngest.ingestGroupMessage({
    platform: 'qqgroup', groupId: '1001', groupName: '江软新生群',
    senderName: '同学A', messageId: 'm-strict-1', text: '江软退费一直拖着不给，大家避雷',
  });
  assert.equal(r.inserted, true, '应插入成功');
  assert.equal(r.matched, true);
  assert.equal(r.match_level, 'strict');
  assert.ok(r.schemes.includes(SCHEME_ID), `应命中方案 ${SCHEME_ID}`);
  assert.ok(r.articleId, '应返回 articleId');
  assert.ok(r.hits.includes('退费') && r.hits.includes('避雷'));

  // articles 表落库
  const art = repo.getArticle(r.articleId);
  assert.ok(art, 'articles 应有记录');
  assert.equal(art.collector, 'qqgroup');
  assert.equal(art.source_name, 'QQ群·江软新生群');

  // platform_contents 表落库（供 severityAlert 立即预警）
  const pc = repo.listPlatformContents({ platform: 'qqgroup', limit: 50 });
  assert.ok(pc.some(p => p.post_id === 'm-strict-1'), 'platform_contents 应有对应记录');
});

test('群聊：无关消息不命中、不入库', () => {
  const r = groupIngest.ingestGroupMessage({
    platform: 'qqgroup', groupId: '1001', messageId: 'm-noise-1',
    text: '今天中午吃什么？黄焖鸡还是沙县',
  });
  assert.equal(r.matched, false);
  assert.equal(r.inserted, false);
  assert.equal(r.reason, 'no_match');
});

test('群聊：仅命中主体（无监测词）→ loose 待研判入库', () => {
  const r = groupIngest.ingestGroupMessage({
    platform: 'qqgroup', groupId: '1001', messageId: 'm-loose-1',
    text: '江软今天天气真好',
  });
  assert.equal(r.matched, true);
  assert.equal(r.match_level, 'loose');
  assert.equal(r.inserted, true);
});

test('群聊：专属群 requireSubject=false 时，监测词单独命中即纳入', () => {
  const before = repo.listPlatformContents({ platform: 'wechatgroup', limit: 50 }).length;
  const r = groupIngest.ingestGroupMessage({
    platform: 'wechatgroup', groupId: '2001', messageId: 'm-onlykw-1',
    text: '退费拖了三个月还不给，太坑了', // 不含学校主体
  }, { requireSubject: false });
  assert.equal(r.matched, true, '专属群应接受仅监测词命中');
  assert.equal(r.match_level, 'loose');
  const after = repo.listPlatformContents({ platform: 'wechatgroup', limit: 50 }).length;
  assert.equal(after, before + 1, '应新增一条 platform_contents');

  // 同一条文本在默认 requireSubject=true 下不应命中
  const r2 = groupIngest.ingestGroupMessage({
    platform: 'wechatgroup', groupId: '2001', messageId: 'm-onlykw-2',
    text: '退费拖了三个月还不给，太坑了',
  }, { requireSubject: true });
  assert.equal(r2.matched, false);
});

test('群聊：相同消息幂等去重（第二次 inserted=false）', () => {
  const msg = { platform: 'qqgroup', groupId: '1001', messageId: 'm-dedup-1', text: '江软避雷，宿舍太差' };
  const r1 = groupIngest.ingestGroupMessage(msg);
  const r2 = groupIngest.ingestGroupMessage(msg);
  assert.equal(r1.inserted, true);
  assert.equal(r2.inserted, false, '重复消息不应重复插入');
  assert.equal(r2.matched, true, '但匹配结果仍为命中');
});

test('群聊：命中硬性重大词（坠楼）→ 严重度升级为 critical', () => {
  const r = groupIngest.ingestGroupMessage({
    platform: 'qqgroup', groupId: '1001', messageId: 'm-crit-1',
    text: '江软有人坠楼了，群里都在传，报警了',
  });
  assert.equal(r.matched, true);
  assert.equal(r.level, 'critical', '坠楼+报警应判为严重');
  assert.ok(r.severityScore >= 60);
  // platform_contents 中 severity 应为 critical，可被 severityAlert 拾取
  const pc = repo.listPlatformContents({ platform: 'qqgroup', severity: 'critical', limit: 50 });
  assert.ok(pc.some(p => p.post_id === 'm-crit-1'));
});

test('企业微信：签名与 AES 加解密往返一致', () => {
  const token = 'test-token';
  const aesKey = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'; // 43 chars
  const corpId = 'wxCorpTest123';
  const plain = '<xml><Content>江软退费不给退</Content><MsgId>1</MsgId></xml>';

  // 复刻企业微信加密算法
  const key = Buffer.from(aesKey + '=', 'base64');
  const iv = key.slice(0, 16);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(Buffer.byteLength(plain), 0);
  const raw = Buffer.concat([crypto.randomBytes(16), lenBuf, Buffer.from(plain, 'utf8'), Buffer.from(corpId, 'utf8')]);
  const pad = 16 - (raw.length % 16);
  const padded = Buffer.concat([raw, Buffer.alloc(pad, pad)]);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  const encrypt = Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');

  const sign = wechatgroup.wecomSign(token, '1700000000', 'nonce123', encrypt);
  assert.equal(sign, crypto.createHash('sha1').update([token, '1700000000', 'nonce123', encrypt].sort().join('')).digest('hex'));

  const dec = wechatgroup.wecomDecrypt(aesKey, encrypt);
  assert.equal(dec.content, plain);
  assert.equal(dec.corpId, corpId);
});

test('群聊：未监控的群号被过滤（qq_groups 配置后）', () => {
  repo.setSetting('qq_groups', '9999'); // 只监控 9999 群
  groupIngest.resetMatchers();
  try {
    const r = groupIngest.ingestGroupMessage({
      platform: 'qqgroup', groupId: '1001', messageId: 'm-filter-1',
      text: '江软退费不给退',
    });
    assert.equal(r.reason, 'group_not_monitored');
    assert.equal(r.inserted, false);
  } finally {
    repo.setSetting('qq_groups', ''); // 复位，避免影响其他用例
    groupIngest.resetMatchers();
  }
});
