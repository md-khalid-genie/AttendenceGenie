'use strict';

const ApiError = require('../utils/ApiError');
const config = require('../config/env');

function notFound(req, _res, next) {
  next(ApiError.notFound(`No route matches ${req.method} ${req.originalUrl}`));
}

/**
 * Single exit point for every error. Translates Mongoose and JWT failures into
 * messages that are safe to show a user, and never leaks a stack trace or a
 * raw driver message to the client in production.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  let status = err.status || err.statusCode || 500;
  let message = err.message || 'Something went wrong.';
  let code = err.code || undefined;
  let details = err.details || undefined;

  if (err.name === 'ValidationError' && err.errors) {
    status = 422;
    code = 'VALIDATION_FAILED';
    details = Object.fromEntries(
      Object.entries(err.errors).map(([k, v]) => [k, v.message])
    );
    message = 'Some of the submitted values are not valid.';
  } else if (err.name === 'CastError') {
    status = 400;
    code = 'INVALID_ID';
    message = `"${err.value}" is not a valid ${err.path}.`;
  } else if (err.code === 11000) {
    status = 409;
    code = 'DUPLICATE_KEY';
    const field = Object.keys(err.keyPattern || {}).join(', ') || 'value';
    // The compound (employee, date) index is how we enforce one punch per
    // day; give that collision a message an employee can act on.
    message =
      field.includes('employee') && field.includes('date')
        ? 'Attendance for this employee has already been recorded for today.'
        : `That ${field} is already in use.`;
  } else if (err.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'The submitted data is too large.';
  } else if (err.type === 'entity.parse.failed') {
    status = 400;
    code = 'MALFORMED_JSON';
    message = 'The request body is not valid JSON.';
  }

  if (status >= 500) {
    console.error(
      `[error] ${req.method} ${req.originalUrl} -> ${status}:`,
      err.stack || err.message
    );
    if (config.isProd) {
      message = 'Something went wrong on our side. Please try again.';
      details = undefined;
    }
  }

  const body = { success: false, error: { message, code: code || ApiError.defaultCode(status) } };
  if (details) body.error.details = details;
  if (!config.isProd && status >= 500) body.error.stack = err.stack;

  res.status(status).json(body);
}

module.exports = { notFound, errorHandler };
