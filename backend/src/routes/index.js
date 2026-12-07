'use strict';

const express = require('express');
const config = require('../config/env');
const storage = require('../services/storage.service');
const sms = require('../services/sms.service');
const email = require('../services/email.service');

const router = express.Router();

/**
 * Route map. The ordering matters in two places:
 *  - `/public/*` is mounted before everything that requires a session, and is
 *    the only unauthenticated surface in the API.
 *  - inside each resource router, literal paths come before `/:id` so that
 *    e.g. GET /attendance/today is not swallowed by GET /attendance/:id.
 */

router.get('/health', (_req, res) => {
  res.json({
    success: true,
    data: {
      status: 'ok',
      env: config.env,
      storageDriver: storage.driverName,
      smsProvider: sms.activeProviderName(),
      emailProvider: email.providerName(),
      // null until the boot-time check has run.
      emailVerified: email.wasVerified(),
      time: new Date().toISOString(),
    },
  });
});

router.use('/auth', require('./auth.routes'));
router.use('/public', require('./public.routes'));
router.use('/files', require('./file.routes'));
router.use('/dashboard', require('./dashboard.routes'));
router.use('/employees', require('./employee.routes'));
router.use('/qr', require('./qr.routes'));
router.use('/attendance', require('./attendance.routes'));
router.use('/locations', require('./location.routes'));
router.use('/backgrounds', require('./background.routes'));
router.use('/shifts', require('./shift.routes'));
router.use('/leaves', require('./leave.routes'));
router.use('/corrections', require('./correction.routes'));
router.use('/holidays', require('./holiday.routes'));
router.use('/onboarding', require('./onboarding.routes'));
router.use('/offboarding', require('./offboarding.routes'));
router.use('/payroll', require('./payroll.routes'));
router.use('/audit', require('./audit.routes'));

module.exports = router;
