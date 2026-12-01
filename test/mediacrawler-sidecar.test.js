'use strict';
/** 验证 MediaCrawler 旁路的纯函数：平台映射 + 从输出目录解析 JSON/JSONL 条目。不启动浏览器。 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const sidecar = require('../scripts/mediacrawler-sidecar');

test('平台映射：主进程标识 → MediaCrawler 标识', () => {
  assert.equal(sidecar.mapPlatform('xhs'), 'xhs');
  assert.equal(sidecar.mapPlatform('xiaohongshu'), 'xhs');
  assert.equal(sidecar.mapPlatform('douyin'), 'dy');
  assert.equal(sidecar.mapPlatform('dy'), 'dy');
  assert.equal(sidecar.mapPlatform('bilibili'), 'bili');
  assert.equal(sidecar.mapPlatform('weibo'), 'wb');
});

test('loadItemsFromDir：合并 json 数组 + jsonl 行，忽略坏文件', () => {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-sidecar-'));
  const jsonDir = path.join(runDir, 'xhs', 'json');
  const jsonlDir = path.join(runDir, 'xhs', 'jsonl');
  fs.mkdirSync(jsonDir, { recursive: true });
  fs.mkdirSync(jsonlDir, { recursive: true });

  // MediaCrawler 的 json 文件是数组
  fs.writeFileSync(path.join(jsonDir, 'search_note_2026-01-01.json'), JSON.stringify([
    { note_id: 'n1', title: '江软退费避雷', desc: '亲身经历', liked_count: 12 },
    { note_id: 'n2', title: '另一条' },
  ]));
  // jsonl 文件每行一条（评论）
  fs.writeFileSync(path.join(jsonlDir, 'search_comment_2026-01-01.jsonl'),
    JSON.stringify({ comment_id: 'c1', note_id: 'n1', content: '太坑了' }) + '\n' +
    '{malformed json\n' +
    JSON.stringify({ comment_id: 'c2', note_id: 'n1', content: '我也被骗了' }) + '\n');
  // 一个解析失败的 json 不应抛错
  fs.writeFileSync(path.join(jsonDir, 'bad.json'), 'not json');

  const items = sidecar.loadItemsFromDir(runDir, 'xhs');
  const ids = items.map(i => i.comment_id || i.note_id).sort();
  assert.deepEqual(ids, ['c1', 'c2', 'n1', 'n2']);
  assert.equal(items.length, 4);
});

test('loadItemsFromDir：目录不存在返回空数组，不抛错', () => {
  assert.deepEqual(sidecar.loadItemsFromDir(path.join(os.tmpdir(), 'no-such-mc-dir'), 'xhs'), []);
});
