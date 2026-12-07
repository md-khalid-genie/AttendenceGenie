'use strict';

const express = require('express');
const { z } = require('zod');
const ctrl = require('../controllers/employee.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const upload = require('../middleware/upload');

const router = express.Router();

const activeSchema = z.object({ isActive: z.coerce.boolean() });

router.use(requireAuth);

// Any signed-in user may read the employee directory (the employee dashboard
// needs names and departments); only admins may change it.
router.get('/departments', ctrl.departments);
router.get('/', validate(ctrl.schemas.listSchema, 'query'), ctrl.list);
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
  '/:id/active',
  validate(idParam, 'params'),
  validate(activeSchema),
  ctrl.setActive
);
router.post(
  '/:id/photo',
  validate(idParam, 'params'),
  upload.single('photo'),
  ctrl.uploadPhoto
);
router.delete('/:id', validate(idParam, 'params'), ctrl.remove);

module.exports = router;
