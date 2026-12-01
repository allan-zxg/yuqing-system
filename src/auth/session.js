'use strict';
/** 鉴权：scrypt 密码校验、会话 Cookie、登录限流 */
const repo = require('../store/repo');

const COOKIE = 'yq_token';
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 10 * 60 * 1000;
const attempts = new Map();

function ensureAdmin() {
  if (repo.countUsers() === 0) {
    const username = process.env.YQ_ADMIN_USER || 'admin';
    const password = process.env.YQ_ADMIN_PASS || 'Admin@123';
    repo.createUser(username, password, '系统管理员');
    console.log('─'.repeat(58));
    console.log('[初始化] 已创建默认管理员账号');
    console.log(`          账号：${username}`);
    console.log(`          密码：${password}`);
    console.log('          请登录后在「系统设置」中及时修改密码');
    console.log('─'.repeat(58));
  }
}

/** 确保存在开发者账号（可分配主管理员与普通用户） */
function ensureDeveloper() {
  const username = process.env.YQ_DEV_USER || 'dev';
  const password = process.env.YQ_DEV_PASS || 'Dev@123456';
  const existing = repo.getUserByName(username);
  if (existing) {
    if (existing.role !== 'developer') repo.setUserRole(existing.id, 'developer');
    return;
  }
  if (repo.countUsersByRole('developer') > 0) return;
  repo.createUser(username, password, '开发者', 'developer', 'system');
  console.log('─'.repeat(58));
  console.log('[初始化] 已创建开发者账号');
  console.log(`          账号：${username}`);
  console.log(`          密码：${password}`);
  console.log('          开发者可分配主管理员与普通用户，请及时修改密码');
  console.log('─'.repeat(58));
}

/** 角色校验中间件 */
function requireRole(...roles) {
  return (req, res, next) => {
    const user = req.user || currentUser(req);
    if (!user) return res.status(401).json({ error: '未登录或登录已过期' });
    if (!roles.includes(user.role)) return res.status(403).json({ error: '无权限执行该操作' });
    req.user = user;
    next();
  };
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res, token, maxAgeSec = 7 * 24 * 3600) {
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`);
}
function clearCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function rateLimited(key) {
  const rec = attempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > WINDOW_MS) { attempts.delete(key); return false; }
  return rec.count >= MAX_ATTEMPTS;
}
function recordFailure(key) {
  const rec = attempts.get(key);
  if (!rec || Date.now() - rec.first > WINDOW_MS) attempts.set(key, { first: Date.now(), count: 1 });
  else rec.count++;
}
function clearFailures(key) { attempts.delete(key); }

/** 从 Authorization 头取 token（兼容 `Bearer xxx` 与裸 token） */
function headerToken(req) {
  const raw = req.headers.authorization || '';
  if (!raw) return '';
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw.trim();
}

/** 当前登录用户（未登录返回 null）；优先 Cookie，其次 Authorization 头（供小程序使用） */
function currentUser(req) {
  const token = headerToken(req) || parseCookies(req)[COOKIE];
  return repo.getSession(token);
}

/** 鉴权中间件：API 返回 401，页面重定向到登录页 */
function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (user) { req.user = user; return next(); }
  if ((req.originalUrl || req.url || '').startsWith('/api/')) {
    return res.status(401).json({ error: '未登录或登录已过期' });
  }
  return res.redirect('/login.html');
}

function login(req, res, username, password) {
  const key = `${req.ip || ''}:${username}`;
  if (rateLimited(key)) return { ok: false, error: '登录失败次数过多，请 10 分钟后再试' };
  const user = repo.verifyUser(username, password);
  if (user && user.disabled) return { ok: false, error: '该账号已被禁用，请联系管理员' };
  if (!user) { recordFailure(key); return { ok: false, error: '账号或密码错误' }; }
  clearFailures(key);
  const { token } = repo.createSession(user.id);
  setCookie(res, token);
  return { ok: true, user, token };
}

function logout(req, res) {
  const token = parseCookies(req)[COOKIE];
  if (token) repo.deleteSession(token);
  clearCookie(res);
}

module.exports = { ensureAdmin, ensureDeveloper, currentUser, requireAuth, requireRole, login, logout, parseCookies, COOKIE };
