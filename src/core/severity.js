'use strict';
/**
 * 舆情严重程度分级：严重 / 一般严重 / 一般舆情
 * 综合负面情感、敏感/违规、投诉维权词、传播热度与平台权重打分。
 */

const LEVEL_LABEL = {
  critical: '严重',
  high: '一般严重',
  normal: '一般舆情',
};

/* 直接指向重大舆情风险的词 */
const CRITICAL_WORDS = [
  '自杀', '轻生', '跳楼', '坠楼', '跳河', '割腕', '死亡', '身亡', '猝死', '伤亡', '失联',
  '食物中毒', '集体中毒', '校园霸凌', '校园暴力', '性侵', '性骚扰', '猥亵', '强奸',
  '殴打', '持刀', '砍人', '火灾', '爆炸', '坍塌', '踩踏', '溺水', '车祸', '车祸身亡',
  '罢课', '游行', '示威', '集体维权', '拉横幅', '群体事件',
  '媒体曝光', '记者采访', '热搜', '上热搜', '律师函', '报警', '立案', '调查组',
  '教育局介入', '教育厅介入', '警方介入', '立案调查', '涉嫌违法', '涉嫌诈骗',
  '传销', '校园贷', '套路贷', '高利贷', '非法集资', '毒品',
];

/* 一般严重：集中投诉、退费、虚假宣传、校园生活硬伤 */
const HIGH_WORDS = [
  '避雷', '避坑', '劝退', '举报', '投诉', '维权', '退费', '退款', '乱收费', '违规收费',
  '虚假宣传', '夸大宣传', '欺骗', '坑人', '骗人', '忽悠', '后悔', '退学', '复读',
  '千万别来', '千万别报', '不要报', '最垃圾', '垃圾学校', '破学校', '烂学校', '野鸡大学',
  '误人子弟', '强制实习', '就业歧视', '学历歧视', '性别歧视', '不退费', '不给退',
  '押金不退', '扣毕业证', '扣档案', '威胁', '恐吓', '影响征信', '征信黑名单',
  '曝光', '黑幕', '内幕', '家长投诉', '集体投诉', '教育局', '教育厅', '12345', '12315',
  '信访', '上访', '舆情', '负面', '差评', '口碑差', '退宿', '离校',
  '停水', '停电', '断网', '甲醛', '甲醛超标', '食物变质', '吃出异物', '吃出虫子',
  '食堂卫生', '宿舍太差', '宿舍烂', '招生诈骗', '退费诈骗', '兼职诈骗', '刷单诈骗',
  '助学贷款', '助学金', '培训贷', '违约金', '三方协议', '强制签三方', '就业率造假',
  '被就业', '虚假就业', '工资低', '欠薪', '拖欠工资', '克扣工资', '工伤',
];

/* 普通抱怨词，用于拉开一般舆情的分差 */
const COMPLAINT_WORDS = [
  '吐槽', '无语', '离谱', '恶心', '失望', '太差', '很差', '真差', '差评', '烂',
  '贵', '太贵', '难吃', '难喝', '偏僻', '偏远', '山里', '山路', '交通不便', '出门几十块',
  '教官', '辅导员', '老师态度', '态度差', '食堂', '宿舍', '学费', '住宿费', '书本费',
  '考试', '补考', '重修', '挂科', '论文', '答辩', '课程', '专业', '实习', '加班',
  '就业', '找工作', '毕业证', '学位证', '档案', '合同', '收费', '管理',
];

const HARD_CRITICAL = new Set([
  '自杀', '轻生', '跳楼', '坠楼', '跳河', '割腕', '死亡', '身亡', '猝死', '伤亡', '失联',
  '食物中毒', '集体中毒', '校园霸凌', '校园暴力', '性侵', '性骚扰', '猥亵', '强奸',
  '殴打', '持刀', '砍人', '火灾', '爆炸', '坍塌', '踩踏', '溺水', '车祸',
  '罢课', '游行', '示威', '集体维权', '拉横幅', '群体事件',
]);

const PLATFORM_WEIGHT = { xiaohongshu: 6, douyin: 6, weibo: 5, wechat: 4, toutiao: 3, zhihu: 3, bilibili: 3, qqgroup: 5, wechatgroup: 5 };

function uniq(arr) {
  return [...new Set(arr)];
}

function parseInteraction(v) {
  if (!v) return {};
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return {}; }
}

function pickWords(text, words) {
  return words.filter(w => text.includes(w));
}

/**
 * @param {{text?:string,title?:string,content?:string,sentiment?:string,sensitive?:boolean,violation?:string,interaction?:object|string,platform?:string}} input
 * @returns {{level:string,label:string,score:number,reasons:string[]}}
 */
function classify(input = {}) {
  const text = String(input.text || `${input.title || ''} ${input.content || ''}`);
  const criticalHits = pickWords(text, CRITICAL_WORDS);
  const highHits = pickWords(text, HIGH_WORDS);
  const complaintHits = pickWords(text, COMPLAINT_WORDS);
  const interaction = parseInteraction(input.interaction);

  const positive = input.sentiment === 'positive';
  const hasHardCritical = criticalHits.some(w => HARD_CRITICAL.has(w));

  // 正面内容除重大负面事件词外不下调为严重
  if (positive && !hasHardCritical) {
    return { level: 'normal', label: LEVEL_LABEL.normal, score: 0, reasons: [] };
  }

  let score = input.sentiment === 'negative' ? 15 : 8;
  score += Math.min(60, criticalHits.length * 30);
  score += Math.min(36, highHits.length * 12);
  score += Math.min(20, complaintHits.length * 4);
  if (input.sensitive) score += 15;
  if (input.violation && String(input.violation).trim()) score += 15;

  const likes = Number(interaction.like || 0);
  const comments = Number(interaction.comment || 0);
  const shares = Number(interaction.share || interaction.repost || 0);
  if (shares >= 500 || comments >= 200 || likes >= 2000) score += 20;
  else if (shares >= 200 || comments >= 100 || likes >= 1000) score += 12;
  else if (shares >= 50 || comments >= 30 || likes >= 300) score += 6;

  score += PLATFORM_WEIGHT[input.platform] || 0;
  score = Math.min(100, score);

  // 命中硬性重大事件词、或同时命中多个重大词、或热度极高时判为严重
  let level = 'normal';
  if (hasHardCritical || criticalHits.length >= 2 || score >= 85) level = 'critical';
  else if (score >= 40 || highHits.length >= 3) level = 'high';

  const reasons = uniq([...criticalHits, ...highHits, ...complaintHits]).slice(0, 8);
  return { level, label: LEVEL_LABEL[level], score, reasons };
}

function label(level) {
  return LEVEL_LABEL[level] || LEVEL_LABEL.normal;
}

module.exports = { classify, label, LEVEL_LABEL, CRITICAL_WORDS, HIGH_WORDS, COMPLAINT_WORDS };
