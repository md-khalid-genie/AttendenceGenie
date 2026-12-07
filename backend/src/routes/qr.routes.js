'use strict';

const express = require('express');
const { z } = require('zod');
const ctrl = require('../controllers/qr.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const activeSchema = z.object({ isActive: z.coerce.boolean() });
const regenerateSchema = z.object({
  validityMinutes: z.coerce.number().int().min(1).max(1440).optional(),
});

const rotateSchema = z.object({
  officeLocation: z.string().regex(/^[a-f\d]{24}$/i, 'Select an office location'),
});

// Generating and managing QR codes is an administrative action throughout.
router.use(requireAuth, requireAdmin);

// Literal paths before '/:id', or 'primary' is parsed as an ObjectId.
router.get('/hosts', ctrl.hosts);
router.get('/primary', validate(ctrl.schemas.primaryQuerySchema, 'query'), ctrl.getPrimary);
router.post('/primary/rotate', validate(rotateSchema), ctrl.rotatePrimary);

router.post('/generate', validate(ctrl.schemas.generateSchema), ctrl.generate);
router.get('/', validate(ctrl.schemas.listSchema, 'query'), ctrl.list);

router.get('/:id', validate(idParam, 'params'), ctrl.getOne);
router.get('/:id/png', validate(idParam, 'params'), ctrl.downloadPng);

router.patch(
  '/:id/active',
  validate(idParam, 'params'),
  validate(activeSchema),
  ctrl.setActive
);
router.post(
  '/:id/regenerate',
  validate(idParam, 'params'),
  validate(regenerateSchema),
  ctrl.regenerate
);
router.delete('/:id', validate(idParam, 'params'), ctrl.revoke);

module.exports = router;
