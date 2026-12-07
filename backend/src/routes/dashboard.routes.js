'use strict';

const express = require('express');
const ctrl = require('../controllers/dashboard.controller');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

router.get('/admin', requireAdmin, ctrl.adminOverview);
// Resolves the employee from the session, so there is nothing to authorise
// beyond "is signed in and linked to an employee record".
router.get('/employee', ctrl.employeeOverview);

module.exports = router;
