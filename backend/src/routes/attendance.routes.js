'use strict';

const express = require('express');
const ctrl = require('../controllers/attendance.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin, requireSuperAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

/**
 * Literal paths first — otherwise GET /attendance/today would be matched by
 * GET /attendance/:id and fail an ObjectId cast.
 *
 * The read handlers scope themselves: an employee sees only their own records,
 * an admin sees everyone's. That check lives in the controller
 * (`scopeEmployee`) rather than here, because it depends on the query.
 */
router.get('/today', ctrl.today);
router.get('/summary', validate(ctrl.schemas.summarySchema, 'query'), ctrl.summary);
router.get('/history', ctrl.history);
router.get('/report', requireAdmin, ctrl.report);
router.get('/report.csv', requireAdmin, ctrl.reportCsv);
router.get('/pending', requireAdmin, ctrl.pendingReview);

router.post('/manual', requireAdmin, validate(ctrl.schemas.manualSchema), ctrl.manualEntry);

router.get('/', validate(ctrl.schemas.listSchema, 'query'), ctrl.list);
router.get('/:id', validate(idParam, 'params'), ctrl.getOne);

router.post(
  '/:id/review',
  requireAdmin,
  validate(idParam, 'params'),
  validate(ctrl.schemas.reviewSchema),
  ctrl.review
);

// Deleting attendance destroys evidence, so it is the narrowest permission in
// the system. The record is snapshotted into the audit log first.
router.delete('/:id', requireSuperAdmin, validate(idParam, 'params'), ctrl.remove);

module.exports = router;
