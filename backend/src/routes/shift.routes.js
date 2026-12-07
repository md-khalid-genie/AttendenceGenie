'use strict';

const express = require('express');
const { z } = require('zod');
const ctrl = require('../controllers/shift.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const activeSchema = z.object({ isActive: z.coerce.boolean() });

router.use(requireAuth);

// Employees read their own roster from here.
router.get('/', ctrl.list);
router.get('/:id', validate(idParam, 'params'), ctrl.getOne);

router.use(requireAdmin);

router.post('/', validate(ctrl.schemas.createSchema), ctrl.create);
router.post('/assign', validate(ctrl.schemas.assignSchema), ctrl.assignEmployees);
router.put(
  '/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateSchema),
  ctrl.update
);
router.patch(
  '/:id/active',
  validate(idParam, 'params'),
  validate(activeSchema),
  ctrl.setActive
);
router.delete('/:id', validate(idParam, 'params'), ctrl.remove);

module.exports = router;
