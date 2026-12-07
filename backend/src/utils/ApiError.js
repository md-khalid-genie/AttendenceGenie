'use strict';

class ApiError extends Error {
  /**
   * @param {number} status HTTP status code
   * @param {string} message Safe to show the user
   * @param {object} [options]
   * @param {string} [options.code] Stable machine-readable code for the client
   * @param {object} [options.details] Field-level validation detail
   */
  constructor(status, message, { code, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || ApiError.defaultCode(status);
    if (details) this.details = details;
    Error.captureStackTrace(this, ApiError);
  }

  static defaultCode(status) {
    return (
      {
        400: 'BAD_REQUEST',
        401: 'UNAUTHORIZED',
        403: 'FORBIDDEN',
        404: 'NOT_FOUND',
        409: 'CONFLICT',
        410: 'GONE',
        422: 'UNPROCESSABLE',
        429: 'RATE_LIMITED',
      }[status] || 'SERVER_ERROR'
    );
  }

  static badRequest(msg, opts) {
    return new ApiError(400, msg, opts);
  }
  static unauthorized(msg = 'Authentication required', opts) {
    return new ApiError(401, msg, opts);
  }
  static forbidden(msg = 'You do not have access to this resource', opts) {
    return new ApiError(403, msg, opts);
  }
  static notFound(msg = 'Resource not found', opts) {
    return new ApiError(404, msg, opts);
  }
  static conflict(msg, opts) {
    return new ApiError(409, msg, opts);
  }
  static gone(msg, opts) {
    return new ApiError(410, msg, opts);
  }
  static unprocessable(msg, opts) {
    return new ApiError(422, msg, opts);
  }
  static tooMany(msg = 'Too many requests', opts) {
    return new ApiError(429, msg, opts);
  }
}

module.exports = ApiError;
