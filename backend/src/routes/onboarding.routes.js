'use strict';

const express = require('express');
const ctrl = require('../controllers/onboarding.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin, requireSuperAdmin } = require('../middleware/auth');
const upload = require('../middleware/upload');

const router = express.Router();

/**
 * Onboarding is entirely administrative. A candidate has no login — they are
 * not an employee yet — so there is no self-service surface here at all and
 * the whole router is behind requireAdmin.
 */
router.use(requireAuth, requireAdmin);

// Literal paths before /:id, so `candidates.csv` is not read as an id.
router.get('/stats', ctrl.stats);
router.get(
  '/candidates.csv',
  validate(ctrl.schemas.listSchema, 'query'),
  ctrl.exportCsv
);
router.get('/candidates', validate(ctrl.schemas.listSchema, 'query'), ctrl.listCandidates);
router.post('/candidates', validate(ctrl.schemas.createSchema), ctrl.createCandidate);

router.get('/candidates/:id', validate(idParam, 'params'), ctrl.getCandidate);
router.put(
  '/candidates/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateSchema),
  ctrl.updateCandidate
);
router.patch(
  '/candidates/:id/stage',
  validate(idParam, 'params'),
  validate(ctrl.schemas.stageSchema),
  ctrl.setStage
);

/**
 * Hiring. Creating an employee record is the point of no return, so it is
 * kept distinct from the ordinary stage transitions above.
 */
router.post(
  '/candidates/:id/convert',
  validate(idParam, 'params'),
  validate(ctrl.schemas.convertSchema),
  ctrl.convert
);

router.post('/candidates/:id/reset-checklist', validate(idParam, 'params'), ctrl.reseed);

/**
 * Documents. The multer instance runs before validate() because the fields
 * live in a multipart body that does not exist until it has been parsed.
 */
router.post(
  '/candidates/:id/documents',
  validate(idParam, 'params'),
  upload.document('file'),
  validate(ctrl.schemas.uploadSchema),
  ctrl.uploadDocument
);
router.post(
  '/documents/:id/review',
  validate(idParam, 'params'),
  validate(ctrl.schemas.reviewDocSchema),
  ctrl.reviewDocument
);
router.delete('/documents/:id', validate(idParam, 'params'), ctrl.removeDocument);

// Background checks and orientation tasks are addressed by their own key
// rather than a row id: there is exactly one of each per candidate, and the
// UI knows the key without having to look the row up first.
router.put(
  '/candidates/:id/checks/:type',
  validate(ctrl.schemas.checkTypeParam, 'params'),
  validate(ctrl.schemas.checkSchema),
  ctrl.setCheck
);
router.put(
  '/candidates/:id/tasks/:task',
  validate(ctrl.schemas.taskKeyParam, 'params'),
  validate(ctrl.schemas.taskSchema),
  ctrl.setTask
);

/**
 * Deleting a candidate destroys their uploaded identity documents, so it is
 * the narrowest permission in this module — the same reasoning that puts
 * attendance deletion behind super admin.
 */
router.delete(
  '/candidates/:id',
  requireSuperAdmin,
  validate(idParam, 'params'),
  ctrl.removeCandidate
);

module.exports = router;
