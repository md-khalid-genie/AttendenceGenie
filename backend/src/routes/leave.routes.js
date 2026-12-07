'use strict';

const express = require('express');
const ctrl = require('../controllers/leave.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

// An employee's own queue. Ownership is enforced in the controller, not here,
// because `/mine` resolves the employee from the session.
router.get('/mine', ctrl.listMine);
router.post('/', validate(ctrl.schemas.createSchema), ctrl.create);
router.post('/:id/cancel', validate(idParam, 'params'), ctrl.cancel);

router.get('/', requireAdmin, validate(ctrl.schemas.listSchema, 'query'), ctrl.list);
router.post(
  '/:id/review',
  requireAdmin,
  validate(idParam, 'params'),
  validate(ctrl.schemas.reviewSchema),
  ctrl.review
);

module.exports = router;
