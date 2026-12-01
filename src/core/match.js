'use strict';
/**
 * 关键词匹配引擎（对标清博方案设置）
 * - 主体词：人物/品牌/机构名
 * - 分析词：多组，组内 AND、组间 OR，逗号分隔
 * - 排除词：命中即丢弃
 * - 歧义词：命中且未命中主体词时丢弃
 * 中文不分词，直接子串匹配；英文不区分大小写。
 */

const MAX_GROUPS = 10;
const MAX_TERMS = 150;
const MAX_KEYWORDS = 2000;

/** 行业分类默认分析词（最多二级，简化为常用预设） */
const INDUSTRY_PRESETS = {
  '教育': ['学校', '教育', '学生', '招生', '高校'],
  '高校': ['大学', '学院', '招生', '录取', '学历'],
  '民办教育': ['民办', '本科', '学费', '招生', '报到'],
  '医疗': ['医院', '医生', '患者', '医疗', '诊疗'],
  '政务': ['政府', '部门', '政策', '监管', '通报'],
  '企业': ['企业', '公司', '品牌', '经营', '产品'],
};

function parseList(v) {
  if (Array.isArray(v)) return v.map(s => String(s).trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) {
    return v.split(/[,，;；\n]/).map(s => s.trim()).filter(Boolean);
  }
  return [];
}

function parseGroups(v) {
  if (!Array.isArray(v)) return [];
  return v
    .map(g => parseList(g))
    .filter(g => g.length > 0);
}

/** 文本归一化：全角转半角、去空白/零宽字符、英文小写，提升简称与排版差异的召回率 */
function normalizeText(v) {
  return String(v == null ? '' : v)
    .normalize('NFKC')
    .replace(/[\s\u3000\u200b-\u200f\ufeff]+/g, '')
    .toLowerCase();
}

/** 校名变体：兼容“技术”漏写、大学/学院混用等常见写法 */
function expandSubject(term) {
  const base = String(term || '').trim();
  if (!base) return [];
  const out = [base];
  if (/职业技术(大学|学院)/.test(base)) {
    out.push(base.replace(/职业技术(大学|学院)/g, '职业$1'));
    out.push(base.replace(/职业技术大学/g, '职业技术学院'));
  }
  if (/技术学院$/.test(base)) out.push(base.replace(/技术学院$/, '技术大学'));
  return [...new Set(out)];
}

/** 校区类短别名单独命中时信息量低，宽松召回阶段忽略 */
function isWeakSubject(term) {
  const t = normalizeText(term);
  return /校区$/.test(t) && t.length <= 6;
}

/** 编译方案为匹配器，编译期强校验配额 */
function compile(scheme) {
  const subject = [...new Set(parseList(scheme.subject).flatMap(expandSubject))];
  const keywords = parseList(scheme.keywords);
  const excludes = parseList(scheme.excludes);
  const ambiguous = parseList(scheme.ambiguous);
  let groups = parseGroups(scheme.groups);

  const industry = (scheme.industry || '').trim();
  if (industry && INDUSTRY_PRESETS[industry] && groups.length === 0) {
    groups = [INDUSTRY_PRESETS[industry].slice()];
  }

  const analysisTerms = groups.reduce((n, g) => n + g.length, 0);
  const total = subject.length + analysisTerms + excludes.length;

  if (groups.length > MAX_GROUPS) {
    throw new Error(`分析词组数 ${groups.length} 超过上限 ${MAX_GROUPS} 组`);
  }
  if (total > MAX_TERMS) {
    throw new Error(`主体词+分析词+排除词共 ${total} 个，超过上限 ${MAX_TERMS} 个`);
  }
  if (keywords.length > MAX_KEYWORDS) {
    throw new Error(`监测关键词 ${keywords.length} 个，超过上限 ${MAX_KEYWORDS} 个`);
  }
  if (subject.length === 0 && groups.length === 0 && keywords.length === 0) {
    throw new Error('主体词、监测关键词与分析词至少需设置一项');
  }

  return { id: scheme.id, name: scheme.name, subject, keywords, groups, excludes, ambiguous };
}

/** 单条文本匹配：strict 为原严格规则，loose 为“仅命中主体词”的待研判召回 */
function matchText(matcher, text) {
  const lower = normalizeText(text);
  const has = t => lower.includes(normalizeText(t));

  const excludeHits = matcher.excludes.filter(has);
  if (excludeHits.length) {
    return { matched: false, looseMatched: false, level: 'none', reason: 'exclude', hits: excludeHits };
  }

  const subjectHits = matcher.subject.filter(has);
  const ambiguousHits = matcher.ambiguous.filter(has);
  if (ambiguousHits.length && subjectHits.length === 0) {
    return { matched: false, looseMatched: false, level: 'none', reason: 'ambiguous', hits: ambiguousHits };
  }

  // 组内 AND、组间 OR
  const groupHits = [];
  for (const g of matcher.groups) {
    const hits = g.filter(has);
    if (hits.length === g.length) groupHits.push(hits);
  }

  const keywordHits = matcher.keywords.filter(has);

  const analysisOk = matcher.groups.length === 0 ? true : groupHits.length > 0;
  const subjectOk = matcher.subject.length === 0 ? true : subjectHits.length > 0;
  const keywordOk = matcher.keywords.length === 0 ? true : keywordHits.length > 0;
  const matched = analysisOk && subjectOk && keywordOk;
  const looseMatched = !matched && analysisOk && subjectOk;

  const hits = [...new Set([...subjectHits, ...keywordHits, ...groupHits.flat()])];
  return {
    matched, looseMatched, level: matched ? 'strict' : looseMatched ? 'loose' : 'none',
    subjectHits, keywordHits, groupHits, hits,
  };
}

/** 对一组方案批量匹配，返回命中的方案；includeLoose 时同时返回待研判项 */
function matchAll(matchers, text, { includeLoose = false } = {}) {
  const out = [];
  for (const m of matchers) {
    const r = matchText(m, text);
    if (r.matched) {
      out.push({ schemeId: m.id, schemeName: m.name, level: 'strict', hits: r.hits, subjectHits: r.subjectHits });
    } else if (includeLoose && r.looseMatched) {
      out.push({ schemeId: m.id, schemeName: m.name, level: 'loose', hits: r.hits, subjectHits: r.subjectHits });
    }
  }
  return out;
}

module.exports = {
  compile, matchText, matchAll, parseList, parseGroups, INDUSTRY_PRESETS,
  normalizeText, expandSubject, isWeakSubject,
  MAX_GROUPS, MAX_TERMS, MAX_KEYWORDS,
};
