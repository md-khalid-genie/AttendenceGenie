'use strict';

const express = require('express');
const ctrl = require('../controllers/publicAttendance.controller');
const { validate } = require('../middleware/validate');
const upload = require('../middleware/upload');
const {
  otpRequestLimiter,
  otpRequestIpLimiter,
  otpVerifyLimiter,
  submitLimiter,
} = require('../middleware/rateLimit');

const router = express.Router();

/**
 * The only unauthenticated surface in the API — this is what an employee's
 * phone talks to after scanning a QR code. Everything here is rate limited,
 * and every step is re-validated server-side at submit time.
 */

// Step 2: the scanned QR lands here. The token is in the path because it
// arrives as part of the URL encoded in the QR image.
router.get('/session/:token', ctrl.getSession);

// Roster mode: the staff picker replaces the ID-plus-OTP step. Both routes
// refuse with 403 unless ATTENDANCE_IDENTITY_MODE=roster.
router.get('/session/:token/employees', otpRequestIpLimiter, ctrl.listRosterEmployees);
router.post(
  '/identify',
  otpRequestIpLimiter,
  validate(ctrl.schemas.identifySchema),
  ctrl.identify
);

// Step 3: identify + OTP. Two limiters: one keyed on the target identifier so
// a single employee cannot be flooded, one on the IP so one device cannot
// spray requests across many employees.
router.post(
  '/otp/request',
  otpRequestIpLimiter,
  otpRequestLimiter,
  validate(ctrl.schemas.otpRequestSchema),
  ctrl.requestOtp
);

router.post(
  '/otp/verify',
  otpVerifyLimiter,
  validate(ctrl.schemas.otpVerifySchema),
  ctrl.verifyOtp
);

// Step 7: submit. multipart — the two captured images plus the GPS fix.
// `upload.fields` must run before `validate`, because multer is what parses
// the multipart body into req.body in the first place.
router.post(
  '/attendance/submit',
  submitLimiter,
  upload.fields([
    { name: 'selfie', maxCount: 1 },
    { name: 'workplace', maxCount: 1 },
  ]),
  validate(ctrl.schemas.submitSchema),
  ctrl.submit
);

module.exports = router;
