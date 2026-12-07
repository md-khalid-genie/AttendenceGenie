'use strict';

const express = require('express');
const ctrl = require('../controllers/audit.controller');
const { validate } = require('../middleware/validate');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// The audit trail records who looked at and changed what; it is admin-only.
router.use(requireAuth, requireAdmin);

router.get('/actions', ctrl.actions);
router.get('/', validate(ctrl.schemas.listSchema, 'query'), ctrl.list);

module.exports = router;
