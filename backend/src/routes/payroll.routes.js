'use strict';

const express = require('express');
const ctrl = require('../controllers/payroll.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin, requireSuperAdmin } = require('../middleware/auth');

const router = express.Router();

/**
 * Payroll is administrative throughout.
 *
 * Every row behind this router is somebody's salary, so there is no
 * self-service surface here at all — not even "my own payslip". An employee
 * receives their payslip through the distribution step, which sends it to
 * them; it is not fetched from an endpoint that would also have to be proved
 * incapable of returning anybody else's.
 */
router.use(requireAuth, requireAdmin);

router.get('/stats', ctrl.stats);

// ── salary structures ────────────────────────────────────────────────────
// Literal paths before /:id, so `structures.csv` is not read as an id.
router.get(
  '/structures.csv',
  validate(ctrl.schemas.structureListSchema, 'query'),
  ctrl.exportStructures
);
router.get('/structures', validate(ctrl.schemas.structureListSchema, 'query'), ctrl.listStructures);
router.post('/structures', validate(ctrl.schemas.createStructureSchema), ctrl.createStructure);

router.get('/structures/:id', validate(idParam, 'params'), ctrl.getStructure);
router.put(
  '/structures/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateStructureSchema),
  ctrl.updateStructure
);

/**
 * Separate from the field edits above because activating a structure is not
 * an edit: it retires whichever structure held that place and changes what
 * the next payroll run will pay the person.
 */
router.patch(
  '/structures/:id/status',
  validate(idParam, 'params'),
  validate(ctrl.schemas.structureStatusSchema),
  ctrl.setStructureStatus
);

router.delete(
  '/structures/:id',
  requireSuperAdmin,
  validate(idParam, 'params'),
  ctrl.removeStructure
);

// ── payroll runs ─────────────────────────────────────────────────────────
router.get('/runs.csv', validate(ctrl.schemas.runListSchema, 'query'), ctrl.exportRuns);
router.get('/runs', validate(ctrl.schemas.runListSchema, 'query'), ctrl.listRuns);
router.post('/runs', validate(ctrl.schemas.createRunSchema), ctrl.createRun);

router.get('/runs/:id', validate(idParam, 'params'), ctrl.getRun);
router.put(
  '/runs/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateRunSchema),
  ctrl.updateRun
);

/** Builds the payslips from each employee's live structure and attendance. */
router.post(
  '/runs/:id/generate',
  validate(idParam, 'params'),
  validate(ctrl.schemas.generateSchema),
  ctrl.generatePayslips
);

router.patch(
  '/runs/:id/status',
  validate(idParam, 'params'),
  validate(ctrl.schemas.runStatusSchema),
  ctrl.setRunStatus
);

/**
 * The outward-facing step: this one leaves the building. Kept distinct from
 * the status machine because sending forty people their salary figures is not
 * something a status change should do as a side effect.
 */
router.post(
  '/runs/:id/distribute',
  validate(idParam, 'params'),
  validate(ctrl.schemas.distributeSchema),
  ctrl.distributeRun
);

/**
 * Deleting a run destroys its payslips and their delivery history, so it is
 * the narrowest permission in this module — and a paid run cannot be deleted
 * at all.
 */
router.delete('/runs/:id', requireSuperAdmin, validate(idParam, 'params'), ctrl.removeRun);

// ── payslips ─────────────────────────────────────────────────────────────
router.get('/payslips.csv', validate(ctrl.schemas.payslipListSchema, 'query'), ctrl.exportPayslips);
router.get('/payslips', validate(ctrl.schemas.payslipListSchema, 'query'), ctrl.listPayslips);

router.get('/payslips/:id', validate(idParam, 'params'), ctrl.getPayslip);
router.put(
  '/payslips/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updatePayslipSchema),
  ctrl.updatePayslip
);
router.patch(
  '/payslips/:id/status',
  validate(idParam, 'params'),
  validate(ctrl.schemas.payslipStatusSchema),
  ctrl.setPayslipStatus
);
router.post(
  '/payslips/:id/distribute',
  validate(idParam, 'params'),
  validate(ctrl.schemas.distributeSchema),
  ctrl.distributePayslip
);

// ── distribution logs ────────────────────────────────────────────────────
// Read-only by design: the log records what happened, and nothing in the
// application may edit it afterwards.
router.get('/logs.csv', validate(ctrl.schemas.logListSchema, 'query'), ctrl.exportLogs);
router.get('/logs', validate(ctrl.schemas.logListSchema, 'query'), ctrl.listLogs);

module.exports = router;
