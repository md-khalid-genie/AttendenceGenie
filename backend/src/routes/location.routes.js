'use strict';

const express = require('express');
const { z } = require('zod');
const ctrl = require('../controllers/location.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const activeSchema = z.object({ isActive: z.coerce.boolean() });

router.use(requireAuth);

// Employees need to read their own office's coordinates and radius — the
// verification screen shows "you are N m from the office" before submitting.
router.get('/', ctrl.list);
router.get('/:id', validate(idParam, 'params'), ctrl.getOne);

router.use(requireAdmin);

router.post('/', validate(ctrl.schemas.createSchema), ctrl.create);
router.put(
  '/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateSchema),
  ctrl.update
);
router.patch(
  '/:id/geofence',
  validate(idParam, 'params'),
  validate(ctrl.schemas.geofenceSchema),
  ctrl.updateGeofence
);
router.patch(
  '/:id/active',
  validate(idParam, 'params'),
  validate(activeSchema),
  ctrl.setActive
);
router.delete('/:id', validate(idParam, 'params'), ctrl.remove);

module.exports = router;
