'use strict';
/**
 * 前端公共壳层：导航、顶栏、API 助手、图表与格式化工具。
 * 所有页面通过 window.YQ 使用。
 */
(function () {
  const NAV = [
    { key: 'dashboard', href: '/dashboard.html', label: '总览', ico: '◫' },
    { key: 'radar', href: '/radar.html', label: '热点雷达', ico: '◎' },
    { key: 'monitor', harness: true, href: '/monitor.html', label: '实时监控', ico: '⌕' },
    { key: 'insight', href: '/insight.html', label: '智能研判', ico: '◈' },
    { key: 'schemes', href: '/schemes.html', label: '监测方案', ico: '⚑' },
    { key: 'alerts', href: '/alerts.html', label: '预警中心', ico: '◔' },
    { key: 'analysis', href: '/analysis.html', label: '舆情分析', ico: '∿' },
    { key: 'reports', href: '/reports.html', label: '报告中心', ico: '▤' },
    { key: 'accounts', href: '/accounts.html', label: '账号管理', ico: '◍', roles: ['developer', 'admin'] },
    { key: 'settings', href: '/settings.html', label: '系统设置', ico: '⚙' },
  ];

  const ROLE_CN = { developer: '开发者', admin: '主管理员', user: '普通用户' };

  const TOAST_ID = 'yq-toast';

  /* ---------------- 网络 ---------------- */
  async function api(path, opts = {}) {
    const { method = 'GET', body, query } = opts;
    let url = '/api' + path;
    if (query) {
      const u = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') u.append(k, v);
      }
      const qs = u.toString();
      if (qs) url += '?' + qs;
    }
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(url, init);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = { raw: text }; }
    if (res.status === 401 && !/login\.html/.test(location.pathname)) {
      location.href = '/login.html';
      throw new Error('登录已过期');
    }
    if (!res.ok) throw new Error((data && data.error) || ('请求失败（HTTP ' + res.status + '）'));
    return data;
  }

  /* ---------------- 工具 ---------------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  function fmtTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function rel(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (isNaN(t)) return '';
    const diff = Date.now() - t;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    return Math.floor(diff / 86400000) + ' 天前';
  }
  function splitList(s) {
    return String(s || '').split(/[,，、;；\n]/).map(x => x.trim()).filter(Boolean);
  }
  const SENT = {
    positive: { label: '正面', cls: 'pos', color: '#0F9D58' },
    negative: { label: '负面', cls: 'neg', color: '#D93025' },
    neutral: { label: '中性', cls: 'neu', color: '#6B7280' },
  };
  const sentMeta = s => SENT[s] || SENT.neutral;
  function sentBadge(s) {
    const m = sentMeta(s);
    return `<span class="badge ${m.cls}">${m.label}</span>`;
  }

  /* ---------------- 提示 ---------------- */
  function toast(msg, type = '') {
    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = 'toast show ' + type;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = 'toast ' + type; }, 2600);
  }

  /* ---------------- 弹层 ---------------- */
  function openModal(id) { const m = document.getElementById(id); if (m) { m.classList.add('show'); const k = document.getElementById(id + '-mask'); if (k) k.classList.add('show'); } }
  function closeModal(id) { const m = document.getElementById(id); if (m) { m.classList.remove('show'); const k = document.getElementById(id + '-mask'); if (k) k.classList.remove('show'); } }

  /* ---------------- 壳层 ---------------- */
  async function shell(activeKey, title) {
    let user = null;
    try { const r = await api('/auth/me'); user = r.user; } catch (_) { /* 交给 requireAuth 处理 */ }
    const role = user ? (user.role || 'user') : 'user';
    const nav = NAV.filter(n => !n.roles || n.roles.includes(role));

    const side = document.getElementById('sidebar');
    if (side && !side.dataset.done) {
      side.innerHTML = `
        <div class="brand">
          <div class="logo"><div class="mark">舆</div><div class="name">舆情监控</div></div>
          <div class="sub">关键词精准监测 · 实时预警</div>
        </div>
        <nav class="nav">
          ${nav.map(n => `<a href="${n.href}" class="${n.key === activeKey ? 'active' : ''}"><span class="ico">${n.ico}</span>${n.label}</a>`).join('')}
        </nav>
        <div class="sidebar-foot">v1.0 · 本地部署</div>`;
      side.dataset.done = '1';
    }
    const bar = document.getElementById('topbar');
    if (bar) {
      bar.innerHTML = `
        <div class="title">${esc(title || '')}</div>
        <div class="spacer"></div>
        ${user ? `<span class="badge ${role === 'developer' ? 'danger' : role === 'admin' ? 'blue' : 'neu'}">${esc(ROLE_CN[role] || role)}</span>` : ''}
        <div class="who">${user ? esc(user.displayName || user.username) : ''}</div>
        <button class="btn sm" id="yq-logout">退出</button>`;
      const b = document.getElementById('yq-logout');
      if (b) b.onclick = async () => { try { await api('/auth/logout', { method: 'POST' }); } catch (_) { } location.href = '/login.html'; };
    }
  }

  /* ---------------- 图表 ---------------- */
  function chart(elOrId, option) {
    const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
    if (!el || typeof echarts === 'undefined') return null;
    const inst = echarts.init(el);
    inst.setOption(Object.assign({
      color: ['#0B5FFF', '#0F9D58', '#D93025', '#F5A623', '#7C4DFF', '#00B8D4'],
      grid: { left: 44, right: 20, top: 30, bottom: 30, containLabel: true },
      tooltip: { trigger: 'axis' },
      textStyle: { fontFamily: 'inherit', color: '#4A4F58' },
    }, option));
    window.addEventListener('resize', () => inst.resize());
    return inst;
  }

  window.YQ = { api, $, $$, esc, fmtTime, rel, splitList, sentMeta, sentBadge, toast, openModal, closeModal, shell, chart };
})();
