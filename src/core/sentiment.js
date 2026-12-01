'use strict';
/**
 * 情感分析：中文情感词典 + 规则引擎
 * - 以情感词为锚点，向左最多 WINDOW 个字符查找否定词（极性取反）与程度副词（加权，可叠加，封顶）
 * - 句尾感叹号连用加权
 * - 敏感词命中额外罚分并打标
 * - tanh 归一到 [-1, 1]，±阈值判定正/中/负
 */
const lex = require('./lexicon');

const POS_THRESHOLD = 0.15;
const NEG_THRESHOLD = -0.15;
const WINDOW = 8;      // 向左回溯字符数（约 3 个词）
const MAX_MULT = 3.0;  // 程度副词叠加封顶
const K = 2.2;         // tanh 缩放系数
const SENSITIVE_PENALTY = 0.6;

const ALL_TERMS = (() => {
  const list = [];
  for (const w of lex.positive) list.push({ term: w, polarity: 1 });
  for (const w of lex.negative) list.push({ term: w, polarity: -1 });
  // 长词优先，避免「好评」被「好」重复命中
  return list.sort((a, b) => b.term.length - a.term.length);
})();

function analyze(text) {
  const src = String(text || '');
  if (!src) return { sentiment: 'neutral', score: 0, raw: 0, hits: [], sensitive: false, sensitiveWords: [], violations: [] };

  const consumed = new Array(src.length).fill(false);
  const hits = [];
  let raw = 0;

  for (const { term, polarity } of ALL_TERMS) {
    let from = 0;
    while (true) {
      const idx = src.indexOf(term, from);
      if (idx === -1) break;
      const end = idx + term.length;
      let overlap = false;
      for (let i = idx; i < end; i++) { if (consumed[i]) { overlap = true; break; } }
      if (!overlap) {
        for (let i = idx; i < end; i++) consumed[i] = true;

        // 向左窗口：否定 / 程度
        const winStart = Math.max(0, idx - WINDOW);
        const win = src.slice(winStart, idx);
        let pol = polarity;
        if (lex.isNegation(win) || containsAny(win, lex.negation)) pol = -pol;
        let mult = 1;
        const dv = maxDegree(win);
        if (dv) mult = dv;
        // 感叹号加权
        raw += pol * mult;
        hits.push({ term, polarity: pol, mult, index: idx });
      }
      from = idx + 1;
    }
  }

  // 感叹号增强
  const bangs = (src.match(/[!！]/g) || []).length;
  const bangMult = bangs > 0 ? Math.min(1 + 0.2 * bangs, 1.8) : 1;
  raw *= bangMult;

  // 敏感词
  const sensitiveWords = [];
  for (const w of lex.sensitive) {
    if (src.includes(w)) sensitiveWords.push(w);
  }
  const sensitive = sensitiveWords.length > 0;
  if (sensitive) raw -= SENSITIVE_PENALTY * sensitiveWords.length;

  // 违规词 + 落马官员
  const violations = [];
  for (const w of lex.violation) {
    if (src.includes(w)) violations.push({ type: '违规词', word: w });
  }
  for (const w of lex.corruptedOfficials) {
    if (src.includes(w)) violations.push({ type: '落马官员', word: w });
  }
  if (violations.length) raw -= 0.4 * violations.length;

  const score = Math.tanh(raw / K);
  let sentiment = 'neutral';
  if (score >= POS_THRESHOLD) sentiment = 'positive';
  else if (score <= NEG_THRESHOLD) sentiment = 'negative';

  return { sentiment, score: Number(score.toFixed(3)), raw: Number(raw.toFixed(3)), hits, sensitive, sensitiveWords, violations };
}

function containsAny(win, set) {
  for (const w of set) { if (w && win.includes(w)) return true; }
  return false;
}

function maxDegree(win) {
  let best = 0;
  for (const [w, v] of lex.degrees) {
    if (w && win.includes(w) && v > best) best = v;
  }
  return best ? Math.min(best, MAX_MULT) : 0;
}

module.exports = { analyze, POS_THRESHOLD, NEG_THRESHOLD };
