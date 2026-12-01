'use strict';
/** 账号与会话 API */
const express = require('express');
const auth = require('../auth/session');
const repo = require('../store/repo');

const router = express.Router();

router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: '请输入账号和密码' });
  const r = auth.login(req, res, String(username).trim(), String(password));
  if (!r.ok) return res.status(401).json({ error: r.error });
  return res.json({
    ok: true,
    token: r.token,
    user: { username: r.user.username, displayName: r.user.displayName, role: r.user.role },
  });
});

router.post('/logout', (req, res) => {
  auth.logout(req, res);
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  const user = auth.currentUser(req);
  if (!user) return res.status(401).json({ error: '未登录' });
  res.json({ user: { username: user.username, displayName: user.displayName, role: user.role } });
});

router.post('/password', (req, res) => {
  const user = auth.currentUser(req);
  if (!user) return res.status(401).json({ error: '未登录' });
  const { oldPassword, newPassword } = req.body || {};
  if (!oldPassword || !newPassword) return res.status(400).json({ error: '请填写原密码与新密码' });
  if (String(newPassword).length < 6) return res.status(400).json({ error: '新密码至少 6 位' });
  if (!repo.verifyUser(user.username, String(oldPassword))) return res.status(400).json({ error: '原密码不正确' });
  repo.updatePassword(user.userId, String(newPassword));
  res.json({ ok: true });
});

module.exports = router;
