'use strict';

const express = require('express');
const ctrl = require('../controllers/holiday.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

// Every employee needs the holiday calendar.
router.get('/', validate(ctrl.schemas.listSchema, 'query'), ctrl.list);

router.use(requireAdmin);

router.post('/', validate(ctrl.schemas.createSchema), ctrl.create);
router.put(
  '/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateSchema),
  ctrl.update
);
router.delete('/:id', validate(idParam, 'params'), ctrl.remove);

module.exports = router;
