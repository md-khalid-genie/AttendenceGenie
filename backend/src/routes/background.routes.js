'use strict';

const express = require('express');
const { z } = require('zod');
const ctrl = require('../controllers/background.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const upload = require('../middleware/upload');

const router = express.Router();

const activeSchema = z.object({ isActive: z.coerce.boolean() });

// Approved workplace reference photos are administrative artefacts; an
// employee has no reason to enumerate them.
router.use(requireAuth, requireAdmin);

router.get('/', validate(ctrl.schemas.listSchema, 'query'), ctrl.list);
router.get('/:id', validate(idParam, 'params'), ctrl.getOne);

// multer runs first so req.body exists for validate().
router.post(
  '/',
  upload.single('image'),
  validate(ctrl.schemas.createSchema),
  ctrl.create
);
router.put(
  '/:id',
  validate(idParam, 'params'),
  validate(ctrl.schemas.updateSchema),
  ctrl.update
);
router.post(
  '/:id/image',
  validate(idParam, 'params'),
  upload.single('image'),
  ctrl.replaceImage
);
router.patch(
  '/:id/active',
  validate(idParam, 'params'),
  validate(activeSchema),
  ctrl.setActive
);
router.delete('/:id', validate(idParam, 'params'), ctrl.remove);

module.exports = router;
