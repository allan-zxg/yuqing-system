'use strict';
/**
 * 热榜单元测试 Mock 数据生成脚本。
 * 产物按真实平台接口结构构造，可直接喂给 hotSources 的 parse* 纯函数；
 * 生成过程无随机数，重复执行结果一致，便于测试与人工排查。
 *
 * 用法：
 *   node scripts/gen-hot-mock.js            # 输出到 test/fixtures/hot
 *   node scripts/gen-hot-mock.js --out DIR  # 输出到指定目录
 */
const fs = require('fs');
const path = require('path');

/* ---------------- 微博 ---------------- */

function buildWeibo() {
  return {
    ok: 1,
    data: {
      realtime: [
        { word: '高校AI助教走进课堂引热议', num: 1432000, realpos: 1 },
        { word: '神舟二十四号载人飞船发射圆满成功', num: 1820000, realpos: 2 },
        { word: '多地高校调整寒假放假时间', num: 1204000, realpos: 3 },
        { word: '大学生就业见习补贴政策更新', num: 815000, realpos: 4 },
        { word: '校园食堂推出深夜自习套餐', num: 391000, realpos: 5 },
        { word: '推广·某品牌开学季活动', num: 900000, realpos: 6, is_ad: 1 },
        { word: '无热度字段话题', realpos: 7 },
        { word: '高校AI助教走进课堂引热议', num: 999, realpos: 8 },
        { word: '大学生体测标准调整', num: 934000, realpos: 9 },
        { word: '南昌湾里高校通勤专线开通', num: 672000, realpos: 10 },
      ],
    },
  };
}

/* ---------------- 抖音 ---------------- */

function buildDouyin() {
  return {
    word_list: [
      { word: '神舟二十四号发射圆满成功', hot_value: 12000000 },
      { word: '大学生用AI复原老照片走红', hot_value: 2103000 },
      { word: '00后大学生返乡直播助农', hot_value: 1567000 },
      { word: '高校图书馆通宵自习室开放', hot_value: 642000 },
      { word: '大学生体测标准调整', hot_value: 934000 },
      { word: '校园银杏大道进入最佳观赏期', hot_value: 768000 },
      { word: '', hot_value: 500000 },
      { word: '宿舍收纳改造挑战赛', hot_value: 412000 },
      { word: '数字人主播进入高校实训课程', hot_value: 455000 },
      { word: '南昌湾里骑行路线火了', hot_value: 588000 },
    ],
  };
}

/* ---------------- B站 ---------------- */

function buildBilibili() {
  return {
    code: 0,
    data: {
      trending: {
        list: [
          { show_name: '国产大模型实测对比', heat_score: 2480000 },
          { show_name: '期末复习效率提升方法', heat_score: 1330000 },
          { show_name: '00后如何看待就业压力', heat_score: 897000 },
          { show_name: '高校实验室开放日vlog', heat_score: 745000 },
          { show_name: '大学生自制校园导航小程序', heat_score: 528000 },
          { show_name: '大学生宿舍健身挑战', heat_score: 611000 },
          { show_name: '校园乐队原创歌曲MV', heat_score: 342000 },
          { show_name: '江西软件职业技术大学宣传片上线', heat_score: 386000 },
          { show_name: '数字人技术科普', heat_score: 520000 },
          { show_name: '大学生就业选择观察', heat_score: 480000 },
        ],
      },
    },
  };
}

/* ---------------- 知乎 ---------------- */

function buildZhihu() {
  return {
    data: [
      {
        target: { title: '神舟二十四号载人飞船发射取得圆满成功', url: 'https://api.zhihu.com/questions/2108654680351797564', id: 2108654680351797564 },
        detail_text: '1479 万热度',
      },
      {
        target: { title: '2026届毕业生就业形势分析', url: 'https://api.zhihu.com/questions/2001', id: 2001 },
        detail_text: '1.2 亿热度',
      },
      {
        target: { title: '江西软件职业技术大学怎么样', id: 2002 },
        detail_text: '368 热度',
      },
      {
        target: { title: '如何评价高校开设人工智能通识课', url: 'https://api.zhihu.com/questions/2003', id: 2003 },
        detail_text: '96.4 万热度',
      },
      { target: { title: '大学生该不该提前实习', id: 2004 }, detail_text: '152 万热度' },
      { target: { title: '为什么越来越多学生选择职业教育', id: 2005 }, detail_text: '73.6 万热度' },
      { target: { title: '校园舆情应该如何应对', id: 2006 }, detail_text: '28.5 万热度' },
      { target: { title: '大学生每月生活费多少合适', id: 2007 }, detail_text: '124 万热度' },
    ],
  };
}

/* ---------------- 今日头条 ---------------- */

function buildToutiao() {
  const rows = [
    ['职业教育产教融合新政发布', 1386000, '7711902226125622835'],
    ['高校毕业生就业服务月启动', 1045000, '7711902226125622836'],
    ['数字技能人才需求持续增长', 925000, '7711902226125622837'],
    ['大学生心理健康服务升级', 812000, '7711902226125622838'],
    ['职业教育数字化转型提速', 733000, '7711902226125622839'],
    ['南昌湾里打造高校集聚区', 692000, '7711902226125622840'],
    ['高校食堂价格专项检查开展', 576000, '7711902226125622841'],
    ['校园周边交通秩序整治', 448000, '7711902226125622842'],
    ['寒假返乡出行提醒', 374000, '7711902226125622843'],
    ['校园招聘会企业名单公布', 431000, '7711902226125622844'],
  ];
  return {
    data: rows.map(([Title, HotValue, id], i) => ({
      Title,
      HotValue,
      Url: `https://www.toutiao.com/trending/${id}/?origin=toutiao_pc`,
      Label: i < 3 ? '热' : '',
    })),
  };
}

/* ---------------- 百度 ---------------- */

function buildBaidu() {
  return {
    data: {
      cards: [
        {
          content: [
            {
              content: [
                { word: '培养更多高技能人才和大国工匠', url: 'https://m.baidu.com/s?word=a', isTop: true },
                { word: '高校开设人工智能通识课', url: 'https://m.baidu.com/s?word=b' },
                { word: '毕业生就业帮扶政策加码', url: 'https://m.baidu.com/s?word=c' },
                { word: '职业教育法修订引关注', url: 'https://m.baidu.com/s?word=d' },
                { word: '校园安全专项整治启动', url: 'https://m.baidu.com/s?word=e' },
              ],
            },
          ],
        },
        {
          content: [
            {
              content: [
                { word: '数字技能人才培养提速', url: 'https://m.baidu.com/s?word=f' },
                { word: '大学生创新创业大赛启动', url: 'https://m.baidu.com/s?word=g' },
                { word: '高校食堂食品安全检查', url: 'https://m.baidu.com/s?word=h' },
              ],
            },
            {},
            { word: '单条直挂热搜', url: 'https://m.baidu.com/s?word=i' },
          ],
        },
      ],
    },
  };
}

/**
 * 构建全部平台的 Mock 数据（内存对象，不落盘）。
 * @returns {Object<string, {file:string,count:number,note:string,payload:Object}>}
 */
function buildMocks() {
  return {
    weibo: {
      file: 'weibo.json',
      count: 10,
      note: '含广告、重复标题与缺失热度字段，用于验证过滤与兜底',
      payload: buildWeibo(),
    },
    douyin: {
      file: 'douyin.json',
      count: 10,
      note: '含空 word 条目',
      payload: buildDouyin(),
    },
    bilibili: {
      file: 'bilibili.json',
      count: 10,
      note: 'trending.list 标准结构',
      payload: buildBilibili(),
    },
    zhihu: {
      file: 'zhihu.json',
      count: 8,
      note: '含万/亿/裸数字热度，缺失链接时用 id 兜底',
      payload: buildZhihu(),
    },
    toutiao: {
      file: 'toutiao.json',
      count: 10,
      note: 'data[] 的 Title/Url/HotValue',
      payload: buildToutiao(),
    },
    baidu: {
      file: 'baidu.json',
      count: 9,
      note: '嵌套卡片、空分组与单条直挂结构',
      payload: buildBaidu(),
    },
  };
}

/**
 * 将 Mock 数据写入目录，并生成 index.json 清单。
 * @param {string} [outDir] 输出目录，默认 test/fixtures/hot
 */
function generate(outDir) {
  const dir = outDir || path.join(__dirname, '..', 'test', 'fixtures', 'hot');
  fs.mkdirSync(dir, { recursive: true });

  const mocks = buildMocks();
  const files = [];
  const platforms = [];
  for (const [platform, m] of Object.entries(mocks)) {
    const file = path.join(dir, m.file);
    fs.writeFileSync(file, JSON.stringify(m.payload, null, 2) + '\n', 'utf8');
    files.push(file);
    platforms.push({ platform, file: m.file, count: m.count, note: m.note });
  }

  const indexPath = path.join(dir, 'index.json');
  const manifest = { generator: 'scripts/gen-hot-mock.js', platforms };
  fs.writeFileSync(indexPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  files.push(indexPath);

  return { dir, files, platforms };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : undefined;
  const result = generate(outDir);
  console.log(`热榜 Mock 数据已生成：${result.dir}`);
  for (const p of result.platforms) {
    console.log(`  - ${p.file.padEnd(15)} ${String(p.count).padStart(2)} 条  ${p.note}`);
  }
  console.log(`  - index.json     清单文件`);
}

module.exports = { buildMocks, generate };
