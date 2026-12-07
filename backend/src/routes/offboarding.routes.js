'use strict';

const express = require('express');
const ctrl = require('../controllers/offboarding.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin, requireSuperAdmin } = require('../middleware/auth');
const upload = require('../middleware/upload');

const router = express.Router();

/**
 * Offboarding is administrative throughout. An employee does not file their
 * own exit here — HR records it — and the settlement figures on these rows
 * are salary data, so there is no self-service surface and the whole router
 * sits behind requireAdmin.
 */
router.use(requireAuth, requireAdmin);

// Literal paths before /:id, so `requests.csv` is not read as an id.
router.get('/stats', ctrl.stats);
router.get('/requests.csv', validate(ctrl.schemas.listSchema, 'query'), ctrl.exportCsv);
router.get('/requests', validate(ctrl.schemas.listSchema, 'query'), ctrl.listRequests);
router.post('/requests', validate(ctrl.schemas.createSchema), ctrl.createRequest);

router.get('/requests/:id', validate(idParam, 'params'), ctrl.getRequest);
router.put(
  '/requests/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateSchema),
  ctrl.updateRequest
);

/**
 * Approving or rejecting the resignation. Separate from the field edits
 * above because it is the moment someone takes responsibility, and it is
 * what unlocks the clearance phase.
 */
router.patch(
  '/requests/:id/decision',
  validate(idParam, 'params'),
  validate(ctrl.schemas.decideSchema),
  ctrl.decide
);

router.patch(
  '/requests/:id/stage',
  validate(idParam, 'params'),
  validate(ctrl.schemas.stageSchema),
  ctrl.setStage
);

/**
 * The point of no return: deactivates the employee and invalidates any token
 * they are already holding. Kept distinct from the ordinary stage moves for
 * the same reason onboarding keeps `convert` separate.
 */
router.post(
  '/requests/:id/complete',
  validate(idParam, 'params'),
  validate(ctrl.schemas.completeSchema),
  ctrl.complete
);

router.post('/requests/:id/reset-checklist', validate(idParam, 'params'), ctrl.reseed);

// Clearances and letters are addressed by their own key rather than a row id:
// there is exactly one of each per exit, and the UI knows the key without
// having to look the row up first.
router.put(
  '/requests/:id/clearances/:department',
  validate(ctrl.schemas.clearanceParam, 'params'),
  validate(ctrl.schemas.clearanceSchema),
  ctrl.setClearance
);
router.put(
  '/requests/:id/documents/:docType',
  validate(ctrl.schemas.docTypeParam, 'params'),
  validate(ctrl.schemas.documentSchema),
  ctrl.setDocument
);

/**
 * The multer instance runs before validate() because the fields live in a
 * multipart body that does not exist until it has been parsed.
 */
router.post(
  '/requests/:id/documents',
  validate(idParam, 'params'),
  upload.document('file'),
  validate(ctrl.schemas.uploadSchema),
  ctrl.uploadDocument
);

router.put(
  '/requests/:id/settlement',
  validate(idParam, 'params'),
  validate(ctrl.schemas.settlementSchema),
  ctrl.setSettlement
);
router.post(
  '/requests/:id/settlement/pull-dues',
  validate(idParam, 'params'),
  ctrl.pullDues
);

/**
 * Deleting an exit destroys signed letters and the settlement figures behind
 * a payment, so it is the narrowest permission in this module — and a
 * completed exit cannot be deleted at all.
 */
router.delete(
  '/requests/:id',
  requireSuperAdmin,
  validate(idParam, 'params'),
  ctrl.removeRequest
);

module.exports = router;
