'use strict';
/** 账号管理 API：开发者可分配主管理员与普通用户；主管理员仅可分配普通用户 */
const express = require('express');
const repo = require('../store/repo');
const auth = require('../auth/session');

const router = express.Router();

const ROLES = ['developer', 'admin', 'user'];
const ROLE_CN = { developer: '开发者', admin: '主管理员', user: '普通用户' };

/** 当前账号能否管理目标账号 */
function canManage(actor, target) {
  if (!actor || !target) return false;
  if (actor.id === target.id) return false;
  if (actor.role === 'developer') return target.role !== 'developer';
  if (actor.role === 'admin') return target.role === 'user';
  return false;
}

router.get('/', auth.requireRole('developer', 'admin'), (req, res) => {
  const users = repo.listUsers().map(u => ({ ...u, roleName: ROLE_CN[u.role] || u.role }));
  res.json({
    users,
    me: { id: req.user.userId, role: req.user.role },
    canCreate: req.user.role === 'developer' ? ['admin', 'user'] : ['user'],
  });
});

router.post('/', auth.requireRole('developer', 'admin'), (req, res) => {
  const { username, password, displayName, role } = req.body || {};
  const name = String(username || '').trim();
  const pass = String(password || '');
  const wantRole = String(role || 'user');

  if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) {
    return res.status(400).json({ error: '账号需为 3-20 位字母、数字或下划线' });
  }
  if (pass.length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  if (!ROLES.includes(wantRole) || wantRole === 'developer') {
    return res.status(400).json({ error: '不支持分配该角色' });
  }
  if (req.user.role === 'admin' && wantRole !== 'user') {
    return res.status(403).json({ error: '主管理员仅可分配普通用户' });
  }
  if (repo.getUserByName(name)) return res.status(409).json({ error: '该账号已存在' });

  const created = repo.createUser(name, pass, String(displayName || '').trim(), wantRole, req.user.username);
  res.json({ ok: true, user: { ...created, roleName: ROLE_CN[created.role] } });
});

router.patch('/:id', auth.requireRole('developer', 'admin'), (req, res) => {
  const target = repo.getUserById(Number(req.params.id));
  if (!target) return res.status(404).json({ error: '账号不存在' });
  if (target.id === req.user.userId) return res.status(400).json({ error: '不能修改自己的账号状态' });
  if (!canManage({ id: req.user.userId, role: req.user.role }, target)) {
    return res.status(403).json({ error: '无权限管理该账号' });
  }

  const { displayName, enabled } = req.body || {};
  if (typeof displayName === 'string') repo.setUserDisplayName(target.id, displayName.trim() || target.username);
  if (typeof enabled === 'boolean') repo.setUserEnabled(target.id, enabled);

  const fresh = repo.getUserById(target.id);
  res.json({ ok: true, user: { ...fresh, roleName: ROLE_CN[fresh.role] } });
});

router.post('/:id/password', auth.requireRole('developer', 'admin'), (req, res) => {
  const target = repo.getUserById(Number(req.params.id));
  if (!target) return res.status(404).json({ error: '账号不存在' });
  if (!canManage({ id: req.user.userId, role: req.user.role }, target)) {
    return res.status(403).json({ error: '无权限管理该账号' });
  }
  const password = String((req.body || {}).password || '');
  if (password.length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  repo.updatePassword(target.id, password);
  res.json({ ok: true });
});

router.delete('/:id', auth.requireRole('developer', 'admin'), (req, res) => {
  const target = repo.getUserById(Number(req.params.id));
  if (!target) return res.status(404).json({ error: '账号不存在' });
  if (target.id === req.user.userId) return res.status(400).json({ error: '不能删除自己的账号' });
  if (!canManage({ id: req.user.userId, role: req.user.role }, target)) {
    return res.status(403).json({ error: '无权限删除该账号' });
  }
  repo.deleteUser(target.id);
  res.json({ ok: true });
});

module.exports = router;
