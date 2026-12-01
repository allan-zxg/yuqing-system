'use strict';
/** 手动执行一次全量抓取，用于验证与演示 */
const { crawlAll } = require('../src/fetch/feeds');
const repo = require('../src/store/repo');

(async () => {
  const before = repo.countArticles();
  console.log(`[fetch] 抓取前库内信息：${before} 条\n`);

  const result = await crawlAll({ fetchDetail: true });

  if (result.note) {
    console.log(`[fetch] ${result.note}`);
    process.exit(0);
  }

  for (const r of result.results) {
    const flag = r.error ? `错误：${r.error}` : `解析 ${r.fetched} 条，命中 ${r.matched} 条，入库 ${r.inserted} 条`;
    console.log(`  · ${r.source.padEnd(16, '　')} ${flag}`);
  }

  const after = repo.countArticles();
  console.log(`\n[fetch] 本次新增 ${result.inserted} 条，库内合计 ${after} 条`);
  if (after === before) console.log('[fetch] 提示：库内数量未变化，说明本次抓取的信息均已存在（去重生效）');
})();
