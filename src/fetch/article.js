'use strict';
/** 正文抽取：cheerio 解析文章页，仅在信息命中方案时按需调用，控制抓取量。 */
const cheerio = require('cheerio');
const { fetchText } = require('./robots');

const NOISE = /(版权|转载|免责|声明|广告|关注我们|扫码|微信|微博|客户端下载|责任编辑|编辑：|来源：)/;

function clean(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

/** 从 HTML 中抽取正文段落 */
function extractFromHtml(html) {
  const $ = cheerio.load(html);
  $('script, style, noscript, iframe, nav, header, footer, aside, form').remove();
  const selectors = ['article p', '.article p', '.content p', '#content p', '.post p', '.detail p', 'main p', 'p'];
  let best = '';
  for (const sel of selectors) {
    const parts = [];
    $(sel).each((_, el) => {
      const t = clean($(el).text());
      if (t.length >= 20 && !NOISE.test(t)) parts.push(t);
    });
    const joined = parts.join('\n');
    if (joined.length > best.length) best = joined;
    if (best.length > 1200) break;
  }
  const meta = $('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '';
  return { content: best.slice(0, 6000), metaDescription: clean(meta) };
}

async function extractArticle(url) {
  try {
    const html = await fetchText(url, { timeout: 12000, retries: 1 });
    return extractFromHtml(html);
  } catch (_) {
    return { content: '', metaDescription: '' };
  }
}

module.exports = { extractArticle, extractFromHtml, clean };
