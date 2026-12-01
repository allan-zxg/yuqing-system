'use strict';
/** API 汇总路由 */
const express = require('express');
const auth = require('../auth/session');

function buildRouter() {
  const r = express.Router();
  // 无需登录
  r.use('/auth', require('./auth'));
  // 以下均需登录
  r.use(auth.requireAuth);
  r.use('/schemes', require('./schemes'));
  r.use('/articles', require('./articles'));
  r.use('/sources', require('./sources'));
  r.use('/alerts', require('./alerts'));
  r.use('/system', require('./system'));
  // 新增：多平台内容
  r.use('/platform', require('./platform'));
  // 新增：评论区舆情
  r.use('/comments', require('./comments'));
  // 新增：舆情举报 + 自动报告
  r.use('/reports', require('./reports'));
  // 新增：定位筛选
  r.use('/locations', require('./locations'));
  // 新增：账号管理（开发者 / 主管理员分配账号）
  r.use('/users', require('./users'));
  // 新增：热点雷达
  r.use('/hot', require('./hot'));
  // 新增：智能研判
  r.use('/insight', require('./insight'));
  // 新增：历史舆情全网检索（SearXNG）
  r.use('/websearch', require('./websearch'));
  // 新增：站内检索旁路（MediaCrawler）
  r.use('/mediacrawler', require('./mediacrawler'));
  // 新增：群聊监控（QQ / 微信）管理与测试
  r.use('/groupchat', require('./groupchat'));
  return r;
}

module.exports = buildRouter;
