'use strict';

const { Attendance, BackgroundReference } = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const storage = require('../services/storage.service');
const { isAdmin } = require('../middleware/auth');

/**
 * Attendance selfies are the most sensitive data in this system. They are NOT
 * served by a static mount — every byte goes through this handler, which
 * requires a session and proves the caller is entitled to that specific
 * image. The filenames are also random, so a leaked URL reveals nothing about
 * other employees' photos.
 */

const CATEGORY_RULES = {
  // Anyone signed in may see their own; admins may see all.
  selfies: 'own_or_admin',
  backgrounds: 'own_or_admin',
  // Approved workplace reference photos are an administrative artefact.
  references: 'admin_only',
  // Profile photos are visible to any signed-in colleague, like a directory.
  profiles: 'any_authenticated',
  // Onboarding paperwork: Aadhaar, PAN and passport scans. A candidate has no
  // login at all, so there is no "own" case to allow — only HR reads these.
  documents: 'admin_only',
};

/**
 * Stored extension -> what to send back.
 *
 * A PDF is served as an attachment rather than inline: the bytes are not
 * re-encoded on the way in (storage.service explains why), so we decline to
 * render them in our own origin where a crafted PDF's scripting would run
 * against this site.
 */
const SERVE_RULES = {
  jpg: { type: 'image/jpeg', disposition: 'inline' },
  jpeg: { type: 'image/jpeg', disposition: 'inline' },
  png: { type: 'image/png', disposition: 'inline' },
  webp: { type: 'image/webp', disposition: 'inline' },
  pdf: { type: 'application/pdf', disposition: 'attachment' },
};

/** Does this employee own the attendance record that references `key`? */
async function ownsAttendanceImage(employeeId, key) {
  return Attendance.exists({
    employee: employeeId,
    $or: [
      { 'clockIn.selfieStorageKey': key },
      { 'clockOut.selfieStorageKey': key },
      { 'clockIn.background.storageKey': key },
      { 'clockOut.background.storageKey': key },
    ],
  });
}

async function assertAccess(req, category, key) {
  const rule = CATEGORY_RULES[category];
  if (!rule) throw ApiError.notFound('Unknown file category.');

  if (!req.user) {
    throw ApiError.unauthorized('Please sign in to view this image.', {
      code: 'AUTH_REQUIRED',
    });
  }

  if (isAdmin(req.user)) return;

  if (rule === 'admin_only') {
    throw ApiError.forbidden('Only administrators can view this image.', {
      code: 'ADMIN_ONLY',
    });
  }
  if (rule === 'any_authenticated') return;

  const own = req.user.employee?._id;
  if (!own) {
    throw ApiError.forbidden('Your login is not linked to an employee record.', {
      code: 'NO_EMPLOYEE_RECORD',
    });
  }

  if (await ownsAttendanceImage(own, key)) return;

  // 404 rather than 403: confirming that someone else's photo exists at this
  // key would itself leak information.
  throw ApiError.notFound('Image not found.');
}

/** GET /api/files/:category/:filename */
const serveLocal = asyncHandler(async (req, res) => {
  const { category, filename } = req.params;

  // Reject anything that isn't a plain generated filename before it reaches
  // path resolution. Traversal is also blocked in storage.resolveLocal, but
  // refusing it here keeps the error honest.
  if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.includes('..')) {
    throw ApiError.badRequest('Invalid file reference.', { code: 'INVALID_FILENAME' });
  }

  const key = `${category}/${filename}`;
  await assertAccess(req, category, key);

  let buffer;
  try {
    buffer = await storage.read(key);
  } catch (err) {
    if (err.code === 'ENOENT') throw ApiError.notFound('Image not found.');
    throw err;
  }

  const ext = filename.split('.').pop().toLowerCase();
  const rule = SERVE_RULES[ext] || SERVE_RULES.jpg;

  res.setHeader('Content-Type', rule.type);
  res.setHeader('Content-Length', buffer.length);
  // Private, so a shared proxy never caches one employee's selfie for another.
  res.setHeader('Cache-Control', 'private, max-age=300, no-transform');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    rule.disposition === 'attachment'
      ? // The filename is generated, never user input, so it needs no escaping.
        `attachment; filename="${filename}"`
      : 'inline'
  );
  res.send(buffer);
});

/**
 * GET /api/files/cloudinary/:publicId
 * Same access rules, but instead of proxying bytes we mint a short-lived
 * signed Cloudinary URL and redirect. The stored asset is private, so the
 * unsigned delivery URL is rejected by Cloudinary itself.
 */
const serveCloudinary = asyncHandler(async (req, res) => {
  const publicId = decodeURIComponent(req.params.publicId || '');
  if (!publicId) throw ApiError.badRequest('Invalid file reference.');

  // public_id looks like "<folder>/<category>/<name>"; the category is the
  // second-to-last segment.
  const segments = publicId.split('/');
  const category = segments[segments.length - 2];
  await assertAccess(req, category, publicId);

  const url = await storage.signedUrl(publicId, { ttlSeconds: 120 });
  res.setHeader('Cache-Control', 'private, no-store');
  res.redirect(302, url);
});

/**
 * Route by key shape rather than by the configured driver: a deployment that
 * switches from local to Cloudinary still has to serve the keys written before
 * the switch, and those are local paths.
 */
const serve = asyncHandler(async (req, res, next) => {
  if (req.params.category === 'cloudinary') {
    req.params.publicId = req.params.filename;
    return serveCloudinary(req, res, next);
  }
  return serveLocal(req, res, next);
});

/**
 * GET /api/files/meta/:category/:filename
 * Lets the admin UI confirm an image is reachable without downloading it.
 */
const head = asyncHandler(async (req, res) => {
  const { category, filename } = req.params;
  const key = `${category}/${filename}`;
  await assertAccess(req, category, key);

  let exists = true;
  try {
    await storage.read(key);
  } catch {
    exists = false;
  }

  res.json({
    success: true,
    data: { key, exists, driver: storage.driverName, category },
  });
});

/** Referenced by the admin background-reference screen for a quick preview. */
const referenceThumb = asyncHandler(async (req, res, next) => {
  const ref = await BackgroundReference.findById(req.params.id).select('storageKey').lean();
  if (!ref) throw ApiError.notFound('Reference image not found.');
  req.params.category = 'references';
  req.params.filename = String(ref.storageKey).split('/').pop();
  return serveLocal(req, res, next);
});

module.exports = {
  serve,
  serveLocal,
  serveCloudinary,
  head,
  referenceThumb,
  CATEGORY_RULES,
};
