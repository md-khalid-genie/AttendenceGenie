'use strict';

const multer = require('multer');
const config = require('../config/env');
const ApiError = require('../utils/ApiError');
const { ALLOWED_MIME, DOCUMENT_MIME } = require('../services/storage.service');

/**
 * Uploads are buffered in memory, never written to a temp path. Every file is
 * re-encoded through sharp in storage.service before it reaches disk, so the
 * stored bytes are provably an image.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.storage.maxUploadBytes,
    files: 3,
    fields: 24,
  },
  fileFilter(_req, file, cb) {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      return cb(
        ApiError.badRequest('Only JPEG, PNG and WebP images are accepted.', {
          code: 'UNSUPPORTED_IMAGE_TYPE',
        })
      );
    }
    return cb(null, true);
  },
});

/**
 * Onboarding paperwork, which is the only upload path that accepts a PDF.
 * Kept as a separate instance rather than widening the filter above, so a
 * selfie endpoint can never be handed a PDF by mistake.
 */
const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.storage.maxUploadBytes, files: 1, fields: 24 },
  fileFilter(_req, file, cb) {
    if (!DOCUMENT_MIME.has(file.mimetype)) {
      return cb(
        ApiError.badRequest('Only PDF, JPEG, PNG and WebP files are accepted.', {
          code: 'UNSUPPORTED_DOCUMENT_TYPE',
        })
      );
    }
    return cb(null, true);
  },
});

/** Translate multer's own errors into our ApiError shape. */
function wrap(handler) {
  return (req, res, next) =>
    handler(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        const map = {
          LIMIT_FILE_SIZE: `Image is too large. Maximum size is ${Math.round(
            config.storage.maxUploadBytes / (1024 * 1024)
          )} MB.`,
          LIMIT_FILE_COUNT: 'Too many files were uploaded.',
          LIMIT_UNEXPECTED_FILE: `Unexpected file field "${err.field}".`,
        };
        return next(
          ApiError.badRequest(map[err.code] || 'Upload failed.', { code: err.code })
        );
      }
      return next(err);
    });
}

module.exports = {
  single: (field) => wrap(upload.single(field)),
  fields: (defs) => wrap(upload.fields(defs)),
  none: () => wrap(upload.none()),
  document: (field) => wrap(documentUpload.single(field)),
};
