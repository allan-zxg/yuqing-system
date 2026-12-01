'use strict';
/** 初始化演示数据：默认监测方案与预警规则（幂等） */
const repo = require('../src/store/repo');

function main() {
  repo.seedSources();

  const existing = repo.listSchemes();
  if (!existing.length) {
    const s1 = repo.createScheme({
      name: '本校招生舆情监测',
      subject: ['江西软件职业技术大学', '江软', '江西软件'],
      industry: '',
      groups: [
        ['招生'], ['学费'], ['录取'], ['报到'], ['就业'],
        ['职业本科'], ['退档', '补录'], ['学历'], ['考公'],
      ],
      excludes: ['招聘信息', '招聘会'],
      ambiguous: [],
      enabled: true,
    });
    const s2 = repo.createScheme({
      name: '教育行业热点监测',
      subject: [],
      industry: '高校',
      groups: [['高校'], ['大学'], ['招生'], ['高考'], ['就业'], ['学费'], ['学历'], ['教育']],
      excludes: [],
      ambiguous: [],
      enabled: true,
    });
    console.log(`[seed] 已创建监测方案：#${s1.id} 本校招生舆情监测、#${s2.id} 教育行业热点监测`);

    repo.createRule({
      scheme_id: s1.id, level: '高', sentiments: ['negative'],
      media_types: [], frequency: 'realtime', threshold: 1,
      recipients: [], enabled: true,
    });
    repo.createRule({
      scheme_id: s2.id, level: '中', sentiments: ['negative'],
      media_types: [], frequency: 'hourly', threshold: 3,
      recipients: [], enabled: true,
    });
    console.log('[seed] 已创建 2 条预警规则（本校负面·实时、行业负面·每小时≥3条）');
  } else {
    console.log(`[seed] 已存在 ${existing.length} 个监测方案，跳过创建`);
  }

  console.log(`[seed] 数据源共 ${repo.listSources().length} 个，启用 ${repo.listSources().filter(s => s.enabled).length} 个`);
}

main();
