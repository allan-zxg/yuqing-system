'use strict';
/** 词典加载：内置词典文件 + 数据库自定义词典（情绪更正闭环） */
const fs = require('fs');
const path = require('path');
const { all } = require('../store/db');

const LEX_DIR = path.resolve(__dirname, '..', '..', 'data', 'lexicon');

function readLines(file) {
  const p = path.join(LEX_DIR, file);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
}

function readWeighted(file) {
  const map = new Map();
  readLines(file).forEach(line => {
    const [word, w] = line.split('\t');
    if (!word) return;
    map.set(word.trim(), w ? parseFloat(w) : 1.5);
  });
  return map;
}

// 基础词典
const positive = new Set(readLines('positive.txt'));
const negative = new Set(readLines('negative.txt'));
const negation = new Set(readLines('negation.txt'));
const sensitive = new Set(readLines('sensitive.txt'));
const degrees = readWeighted('degree.txt');
// 违规词与落马官员
const violation = new Set(readLines('violation.txt'));
const corruptedOfficials = new Set(readLines('corrupted_officials.txt'));

/** 从数据库加载用户自定义词典并合并（reload 可在更正后调用） */
function loadCustom() {
  try {
    const rows = all('SELECT term, polarity, kind FROM custom_lexicon');
    for (const r of rows) {
      if (r.kind === 'sensitive') {
        sensitive.add(r.term);
        continue;
      }
      if (r.kind === 'violation') {
        violation.add(r.term);
        continue;
      }
      if (r.polarity > 0) { positive.add(r.term); negative.delete(r.term); }
      else if (r.polarity < 0) { negative.add(r.term); positive.delete(r.term); }
    }
  } catch (_) { /* 表尚未建立时忽略 */ }
}
loadCustom();

/** 判断词是否属于情感/否定/程度/敏感词 */
const isPositive = w => positive.has(w);
const isNegative = w => negative.has(w);
const isNegation = w => negation.has(w);
const isSensitive = w => sensitive.has(w);
const isViolation = w => violation.has(w);
const isCorruptedOfficial = w => corruptedOfficials.has(w);
const degreeOf = w => degrees.get(w);

module.exports = {
  positive, negative, negation, sensitive, degrees, violation, corruptedOfficials,
  isPositive, isNegative, isNegation, isSensitive, isViolation, isCorruptedOfficial, degreeOf,
  loadCustom,
  stats: () => ({
    positive: positive.size,
    negative: negative.size,
    negation: negation.size,
    degree: degrees.size,
    sensitive: sensitive.size,
    violation: violation.size,
    corruptedOfficials: corruptedOfficials.size,
  }),
};
