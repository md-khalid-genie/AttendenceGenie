'use strict';

const { z } = require('zod');
const ApiError = require('../utils/ApiError');

/**
 * Validate and REPLACE the named request property with the parsed result, so
 * handlers only ever see coerced, trimmed, known-shaped data. Unknown keys are
 * stripped by Zod objects, which is what stops mass-assignment through the
 * body.
 */
function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      const details = {};
      for (const issue of result.error.issues) {
        const key = issue.path.join('.') || source;
        if (!details[key]) details[key] = issue.message;
      }
      return next(
        ApiError.unprocessable('Some of the submitted values are not valid.', {
          code: 'VALIDATION_FAILED',
          details,
        })
      );
    }
    // req.query / req.params are getters on some Express versions; define
    // rather than assign so this works either way.
    Object.defineProperty(req, source, {
      value: result.data,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    return next();
  };
}

// ── Reusable field schemas ───────────────────────────────────────────────

const objectId = z
  .string()
  .regex(/^[a-f\d]{24}$/i, 'Must be a valid id');

/** Accepts +91 98765 43210, 098765-43210 etc. Stores digits only. */
const mobile = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s\-()]/g, '').replace(/^\+/, ''))
  .refine((v) => /^\d{10,15}$/.test(v), 'Enter a valid mobile number (10-15 digits)');

const dateKey = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format');

const latitude = z.coerce.number().min(-90).max(90);
const longitude = z.coerce.number().min(-180).max(180);

const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

const idParam = z.object({ id: objectId });

module.exports = {
  validate,
  z,
  fields: { objectId, mobile, dateKey, latitude, longitude },
  pagination,
  idParam,
};
