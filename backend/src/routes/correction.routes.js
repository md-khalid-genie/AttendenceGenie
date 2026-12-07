'use strict';

const express = require('express');
const ctrl = require('../controllers/correction.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

router.get('/mine', ctrl.listMine);
router.post('/', validate(ctrl.schemas.createSchema), ctrl.create);

router.get('/', requireAdmin, validate(ctrl.schemas.listSchema, 'query'), ctrl.list);
router.post(
  '/:id/review',
  requireAdmin,
  validate(idParam, 'params'),
  validate(ctrl.schemas.reviewSchema),
  ctrl.review
);

module.exports = router;
