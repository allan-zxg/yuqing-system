'use strict';
/** 预警评估：按规则筛选窗口内信息 → 生成预警 → 聚合推送（企业微信 / 邮箱） */
const repo = require('../store/repo');
const wecom = require('../push/wecom');
const webhook = require('../push/webhook');
const mail = require('../push/mail');

const FREQ_WINDOW = { realtime: 30 * 60e3, hourly: 3600e3, daily: 24 * 3600e3 };

function windowStart(rule) {
  const cap = FREQ_WINDOW[rule.frequency] || FREQ_WINDOW.realtime;
  const last = repo.getSetting(`rule_last_eval_${rule.id}`, '');
  const base = last ? new Date(last).getTime() : Date.now() - cap;
  return new Date(Math.max(base, Date.now() - cap)).toISOString();
}

function matchesRule(article, rule) {
  const sentiments = rule.sentiments || ['negative'];
  if (!sentiments.includes(article.sentiment)) return false;
  if (rule.scheme_id && !(article.matched_schemes || []).includes(String(rule.scheme_id))) return false;
  const media = rule.media_types || [];
  if (media.length && !media.includes(article.media_type)) return false;
  return true;
}

/** 执行一次评估；返回本次新增的预警与推送结果 */
async function evaluate() {
  const rules = repo.listEnabledRules();
  const summary = { rules: rules.length, created: 0, pushed: [] };
  if (!rules.length) return summary;

  for (const rule of rules) {
    const start = windowStart(rule);
    const candidates = repo.listArticles({ since: start, limit: 800 });
    const hit = candidates.filter(a => matchesRule(a, rule) && !repo.alertExistsForArticle(a.id, rule.id));
    if (hit.length < (rule.threshold || 1)) {
      repo.setSetting(`rule_last_eval_${rule.id}`, repo.now());
      continue;
    }

    const created = hit.map(a => repo.createAlert({
      article_id: a.id, scheme_id: rule.scheme_id, rule_id: rule.id, level: rule.level,
      title: a.title, url: a.url, sentiment: a.sentiment, score: a.score,
      reason: (a.hits || []).join('、'),
    }));
    summary.created += created.length;

    const title = rule.scheme_id
      ? `监测方案「${(repo.getScheme(rule.scheme_id) || {}).name || rule.scheme_id}」预警`
      : '全网舆情预警';
    try {
      const w = await wecom.pushAlerts(created, rule.recipients, title);
      const m = await mail.pushAlerts(created, rule.recipients, title);
      const h = await webhook.pushAlerts(created, title);
      summary.pushed.push({ ruleId: rule.id, count: created.length, wecom: w, mail: m, webhook: h });
    } catch (err) {
      summary.pushed.push({ ruleId: rule.id, count: created.length, error: err.message });
    }
    repo.setSetting(`rule_last_eval_${rule.id}`, repo.now());
  }
  return summary;
}

module.exports = { evaluate, matchesRule, windowStart };
