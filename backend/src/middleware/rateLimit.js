'use strict';

const rateLimit = require('express-rate-limit');
const config = require('../config/env');
const ApiError = require('../utils/ApiError');

function make({ windowMs, max, message, keyGenerator }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    // Don't burn an attacker's budget on requests that succeeded legitimately
    // where it makes sense (login), but do count everything for OTP cost.
    handler: (_req, _res, next) => next(ApiError.tooMany(message)),
  });
}

/** Broad backstop for the whole API. */
const apiLimiter = make({
  windowMs: 60 * 1000,
  max: config.isProd ? 120 : 1000,
  message: 'Too many requests. Please slow down and try again shortly.',
});

/** Credential stuffing defence. Keyed on IP + submitted email. */
const loginLimiter = make({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many sign-in attempts. Please wait 15 minutes and try again.',
  keyGenerator: (req) => `${req.ip}:${String(req.body?.email || '').toLowerCase()}`,
});

/**
 * OTP requests cost real money and are a spam vector. Keyed on the target
 * mobile number so one attacker cannot flood a specific employee, plus a
 * separate per-IP cap below.
 */
const otpRequestLimiter = make({
  windowMs: 10 * 60 * 1000,
  max: 5,
  message:
    'Too many verification codes requested for this number. Please wait a few minutes.',
  keyGenerator: (req) => `otp:${String(req.body?.identifier || req.ip)}`,
});

const otpRequestIpLimiter = make({
  windowMs: 10 * 60 * 1000,
  max: config.isProd ? 20 : 200,
  message: 'Too many verification requests from this device. Please wait a few minutes.',
});

/** Brute-forcing a 6-digit OTP. The per-record attempt counter is the real
 *  defence; this stops someone cycling records. */
const otpVerifyLimiter = make({
  windowMs: 10 * 60 * 1000,
  max: 15,
  message: 'Too many incorrect codes. Please request a new verification code.',
});

/** Attendance submission: uploads two images and runs image processing. */
const submitLimiter = make({
  windowMs: 10 * 60 * 1000,
  max: config.isProd ? 10 : 100,
  message: 'Too many attendance submissions. Please wait a few minutes.',
});

module.exports = {
  apiLimiter,
  loginLimiter,
  otpRequestLimiter,
  otpRequestIpLimiter,
  otpVerifyLimiter,
  submitLimiter,
};
