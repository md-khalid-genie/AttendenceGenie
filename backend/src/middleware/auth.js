'use strict';

const { User } = require('../models');
const { verifyAuthToken } = require('../utils/tokens');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');

function extractToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return null;
}

/** Require a valid session. Populates req.user with a live DB record. */
const requireAuth = asyncHandler(async (req, _res, next) => {
  const token = extractToken(req);
  if (!token) throw ApiError.unauthorized('Please sign in to continue.');

  let payload;
  try {
    payload = verifyAuthToken(token);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw ApiError.unauthorized('Your session has expired. Please sign in again.', {
        code: 'TOKEN_EXPIRED',
      });
    }
    throw ApiError.unauthorized('Invalid session. Please sign in again.');
  }

  // Always re-read the user: a token alone must not keep a deactivated
  // account or a demoted role alive.
  const user = await User.findById(payload.sub).populate({
    path: 'employee',
    select: 'employeeId name department designation officeLocation shift profilePhoto isActive',
  });

  if (!user || !user.isActive) {
    throw ApiError.unauthorized('This account is no longer active.', {
      code: 'ACCOUNT_INACTIVE',
    });
  }

  // Password changes and forced logouts invalidate every earlier token.
  if (payload.iat && user.tokensValidFrom) {
    const issuedAt = payload.iat * 1000;
    if (issuedAt < user.tokensValidFrom.getTime() - 1000) {
      throw ApiError.unauthorized('Your session is no longer valid. Please sign in again.', {
        code: 'TOKEN_REVOKED',
      });
    }
  }

  req.user = user;
  return next();
});

/** Restrict a route to the given roles. */
function requireRole(...roles) {
  const allowed = roles.flat();
  return (req, _res, next) => {
    if (!req.user) return next(ApiError.unauthorized('Please sign in to continue.'));
    if (!allowed.includes(req.user.role)) {
      return next(
        ApiError.forbidden('Your role does not have permission to perform this action.', {
          code: 'INSUFFICIENT_ROLE',
        })
      );
    }
    return next();
  };
}

const requireAdmin = requireRole('super_admin', 'hr_admin');
const requireSuperAdmin = requireRole('super_admin');

/**
 * Attach req.user when a token is present, but allow the request through
 * without one. Used by the authenticated file route, which serves employees
 * their own photos and admins everyone's.
 */
const optionalAuth = asyncHandler(async (req, _res, next) => {
  if (!extractToken(req)) return next();
  try {
    await new Promise((resolve, reject) =>
      requireAuth(req, _res, (err) => (err ? reject(err) : resolve()))
    );
  } catch {
    // An invalid token on an optional route is treated as anonymous.
  }
  return next();
});

module.exports = {
  requireAuth,
  requireRole,
  requireAdmin,
  requireSuperAdmin,
  optionalAuth,
  isAdmin: (user) => ['super_admin', 'hr_admin'].includes(user?.role),
};
