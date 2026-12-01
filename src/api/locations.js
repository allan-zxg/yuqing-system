'use strict';
/** 定位筛选 API */
const express = require('express');
const repo = require('../store/repo');

const router = express.Router();

router.get('/', (req, res) => {
  res.json({ items: repo.listLocationFilters() });
});

router.post('/', (req, res) => {
  const { name, latitude, longitude, radius_m, remark } = req.body || {};
  if (!name) return res.status(400).json({ error: '请填写定位名称' });
  if (latitude == null || longitude == null) return res.status(400).json({ error: '请提供经纬度' });
  const r = repo.createLocationFilter({ name, latitude: parseFloat(latitude), longitude: parseFloat(longitude), radius_m: radius_m || 5000, remark });
  res.json({ ok: true, item: r });
});

router.post('/:id/toggle', (req, res) => {
  repo.toggleLocationFilter(Number(req.params.id), !!req.body.enabled);
  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  repo.deleteLocationFilter(Number(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
