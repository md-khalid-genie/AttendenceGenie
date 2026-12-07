'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config/env');
const ApiError = require('./ApiError');

/** Session JWT for an authenticated dashboard user. */
function signAuthToken(user) {
  return jwt.sign(
    { sub: String(user._id), role: user.role, typ: 'auth' },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );
}

function verifyAuthToken(token) {
  const payload = jwt.verify(token, config.jwt.secret);
  if (payload.typ !== 'auth') throw new Error('Wrong token type');
  return payload;
}

/**
 * The token embedded in a QR image. Short, signed, and carries nothing
 * secret — the server still loads the QrCode document to check whether it is
 * active, unexpired and not exhausted. The signature only means "we issued
 * this", never "this is currently valid".
 *
 * `expiresAt` is null for an office's permanent code, which is signed without
 * an `exp` claim. Revocation still works, because validity is decided by the
 * stored document, not by the token.
 */
function signQrToken({ qrId, code, purpose, expiresAt }) {
  const options = {};
  if (expiresAt) {
    options.expiresIn = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  }
  return jwt.sign(
    { sub: String(qrId), code, purpose, typ: 'qr' },
    config.qr.secret,
    options
  );
}

function verifyQrToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, config.qr.secret);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw ApiError.gone('This QR code has expired. Ask your administrator for a fresh one.', {
        code: 'QR_EXPIRED',
      });
    }
    throw ApiError.badRequest('This QR code is not valid.', { code: 'QR_INVALID' });
  }
  if (payload.typ !== 'qr') {
    throw ApiError.badRequest('This QR code is not valid.', { code: 'QR_INVALID' });
  }
  return payload;
}

/**
 * Issued only after a successful OTP check and presented with the attendance
 * submission. Binds employee + QR + OTP record together so a token minted for
 * one QR cannot be replayed against another.
 */
function signVerificationToken({ employeeId, qrId, otpId, action }) {
  return jwt.sign(
    {
      sub: String(employeeId),
      qr: String(qrId),
      otp: String(otpId),
      action,
      typ: 'verify',
      // Unique per issue, so a replayed token is detectable.
      jti: crypto.randomUUID(),
    },
    config.verification.secret,
    { expiresIn: `${config.verification.ttlMinutes}m` }
  );
}

function verifyVerificationToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, config.verification.secret);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw ApiError.unauthorized(
        'Your verification session expired. Please scan the QR code again.',
        { code: 'VERIFICATION_EXPIRED' }
      );
    }
    throw ApiError.unauthorized('Invalid verification session.', {
      code: 'VERIFICATION_INVALID',
    });
  }
  if (payload.typ !== 'verify') {
    throw ApiError.unauthorized('Invalid verification session.', {
      code: 'VERIFICATION_INVALID',
    });
  }
  return payload;
}

/** Cryptographically strong numeric OTP of `length` digits. */
function generateOtp(length = config.otp.length) {
  const digits = Math.max(4, Math.min(10, length));
  const max = 10 ** digits;
  // Rejection sampling keeps the distribution uniform.
  const limit = Math.floor(0xffffffff / max) * max;
  let value;
  do {
    value = crypto.randomBytes(4).readUInt32BE(0);
  } while (value >= limit);
  return String(value % max).padStart(digits, '0');
}

/** Short, unambiguous handle for a QR code, e.g. 'QR-7F3K9D'. */
function generateQrHandle() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
  let out = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return `QR-${out}`;
}

module.exports = {
  signAuthToken,
  verifyAuthToken,
  signQrToken,
  verifyQrToken,
  signVerificationToken,
  verifyVerificationToken,
  generateOtp,
  generateQrHandle,
};
