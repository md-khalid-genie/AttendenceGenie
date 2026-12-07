'use strict';

const { z } = require('zod');
const QRCode = require('qrcode');
const config = require('../config/env');
const { QrCode, OfficeLocation } = require('../models');
const { signQrToken, generateQrHandle } = require('../utils/tokens');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');
const { hydrateArrayRefs } = require('../db/hydrate');
const { lanAddresses, bestLanAddress, holdsAddress, isIpv4 } = require('../utils/network');

const generateSchema = z.object({
  officeLocation: z.string().regex(/^[a-f\d]{24}$/i, 'Select an office location'),
  sessionLabel: z.string().trim().min(1).max(80).default('General Session'),
  purpose: z.enum(['clock_in', 'clock_out', 'both']).default('both'),
  validityMinutes: z.coerce.number().int().min(1).max(1440).default(
    config.qr.defaultValidityMinutes
  ),
  singleUsePerEmployee: z.coerce.boolean().default(true),
  maxScans: z.coerce.number().int().min(0).max(100000).default(0),
});

const listSchema = z.object({
  status: z
    .enum(['all', 'active', 'permanent', 'expired', 'disabled', 'revoked'])
    .default('all'),
  officeLocation: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/**
 * Where the QR should point.
 *
 * FRONTEND_URL is configuration, and configuration goes stale. A laptop's DHCP
 * lease changes and the address baked into every printed code stops existing.
 * That is the worst failure this feature has, because the phone shows only
 * ERR_CONNECTION_REFUSED — no error we can explain, no hint of the cause.
 *
 * So the configured value is honoured, but verified first:
 *
 *   - a hostname ('attend.example.com', 'localhost') is trusted as it stands;
 *     only DNS can resolve it, and that is not ours to second-guess;
 *   - an IP address this machine still holds is trusted;
 *   - an IP address this machine does NOT hold is replaced by the best address
 *     it does hold, keeping the scheme and the port.
 *
 * An admin can also name the host explicitly from the QR screen, which matters
 * on a machine sitting on more than one real network.
 */
function resolveFrontendOrigin(req) {
  let configured;
  try {
    configured = new URL(config.frontendUrl);
  } catch {
    configured = new URL('http://localhost:5173');
  }

  const candidates = lanAddresses().map(({ address, interface: iface, virtual }) => ({
    address,
    interface: iface,
    virtual,
  }));

  const host = {
    configured: configured.host,
    resolved: configured.host,
    source: 'configured',
    reachable: true,
    candidates,
  };

  const requested = String(req?.query?.host || '').trim();
  if (requested) {
    // Only an address this machine really holds. Taking the caller's word for
    // it would turn every printed code into an open redirect.
    if (!holdsAddress(requested)) {
      throw ApiError.badRequest(
        `This server does not answer on ${requested}, so a code pointing there could not be opened.`,
        { code: 'UNKNOWN_HOST', details: { host: requested } }
      );
    }
    const picked = new URL(configured.toString());
    picked.hostname = requested;
    host.resolved = picked.host;
    host.source = 'requested';
    return { origin: picked.origin, host };
  }

  if (!isIpv4(configured.hostname)) return { origin: configured.origin, host };
  if (holdsAddress(configured.hostname)) return { origin: configured.origin, host };

  const fallback = bestLanAddress();
  if (!fallback) {
    // Configured for an address we do not hold, with no network to fall back
    // on. Say so, rather than quietly emitting a code that cannot work.
    host.reachable = false;
    host.source = 'unreachable';
    return { origin: configured.origin, host };
  }

  const corrected = new URL(configured.toString());
  corrected.hostname = fallback;
  host.resolved = corrected.host;
  host.source = 'auto';
  return { origin: corrected.origin, host };
}

/**
 * Resolve once per request. A page of 25 codes all carry the same origin, and
 * re-reading the network interfaces for each one would be waste.
 */
function originFor(req) {
  if (!req) return { origin: config.frontendUrl, host: null };
  if (!req.__qrOrigin) req.__qrOrigin = resolveFrontendOrigin(req);
  return req.__qrOrigin;
}

/** The URL encoded into the QR image. Scanning it opens the verification flow. */
function attendanceUrl(token, origin) {
  return `${origin || config.frontendUrl}/attend/${token}`;
}

async function renderPngDataUrl(url) {
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 512,
    color: { dark: '#0B2545', light: '#FFFFFF' },
  });
}

/** Shape a QrCode document for the admin UI, including a fresh PNG. */
async function present(doc, { includeImage = true, req } = {}) {
  const token = doc.token || (await QrCode.findById(doc._id).select('+token').lean())?.token;
  const resolved = originFor(req);
  const url = attendanceUrl(token, resolved.origin);
  const json = {
    id: doc._id,
    code: doc.code,
    sessionLabel: doc.sessionLabel,
    purpose: doc.purpose,
    officeLocation: doc.officeLocation,
    isPermanent: Boolean(doc.isPermanent),
    validityMinutes: doc.validityMinutes,
    expiresAt: doc.expiresAt || null,
    isActive: doc.isActive,
    singleUsePerEmployee: doc.singleUsePerEmployee,
    maxScans: doc.maxScans,
    scanCount: doc.scanCount,
    usageCount: doc.usages?.length || 0,
    status: statusOf(doc),
    isExpired: isExpired(doc),
    revokedAt: doc.revokedAt,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt,
    attendanceUrl: url,
    // Which address this URL names, and how it was chosen. The QR screen shows
    // it, so a stale FRONTEND_URL is visible rather than silently worked round.
    host: resolved.host,
  };
  if (includeImage) json.qrImage = await renderPngDataUrl(url);
  return json;
}

// Mirrors the model virtuals, for use on `.lean()` documents.
function isExpired(doc) {
  if (!doc.expiresAt) return false; // permanent
  return new Date(doc.expiresAt).getTime() <= Date.now();
}

function statusOf(doc) {
  if (doc.revokedAt) return 'revoked';
  if (!doc.isActive) return 'disabled';
  if (isExpired(doc)) return 'expired';
  if (doc.maxScans > 0 && doc.scanCount >= doc.maxScans) return 'exhausted';
  return doc.isPermanent ? 'permanent' : 'active';
}

const generate = asyncHandler(async (req, res) => {
  const body = req.body;

  const office = await OfficeLocation.findOne({ _id: body.officeLocation, isActive: true });
  if (!office) {
    throw ApiError.badRequest('That office location does not exist or is inactive.', {
      code: 'INVALID_OFFICE',
    });
  }

  const code = generateQrHandle();
  const expiresAt = new Date(Date.now() + body.validityMinutes * 60 * 1000);

  // Create first to obtain the _id, then sign a token bound to it. The token
  // is useless on its own — validation always reloads this document.
  const doc = await QrCode.create({
    code,
    token: 'pending',
    sessionLabel: body.sessionLabel,
    purpose: body.purpose,
    officeLocation: office._id,
    validityMinutes: body.validityMinutes,
    expiresAt,
    singleUsePerEmployee: body.singleUsePerEmployee,
    maxScans: body.maxScans,
    createdBy: req.user._id,
  });

  doc.token = signQrToken({
    qrId: doc._id,
    code,
    purpose: body.purpose,
    expiresAt,
  });
  await doc.save();

  await audit.record({
    req,
    action: 'qr.generate',
    entity: 'QrCode',
    entityId: doc._id,
    message: `Generated ${code} (${body.purpose}, ${body.validityMinutes} min)`,
    meta: { office: office.name, sessionLabel: body.sessionLabel },
  });

  const payload = await present(doc.toObject({ virtuals: false }), { req });
  payload.officeLocation = { id: office._id, name: office.name };
  res.status(201).json({ success: true, data: payload });
});

/**
 * Mint the office's standing attendance code.
 *
 * Permanent codes are deliberately not single-use and have no scan ceiling —
 * the same printed code is scanned by every employee, twice a day, forever.
 */
async function createPermanent(office, userId) {
  const code = generateQrHandle();
  const doc = await QrCode.create({
    code,
    token: 'pending',
    sessionLabel: `${office.name} — Attendance`,
    purpose: 'both',
    officeLocation: office._id,
    isPermanent: true,
    validityMinutes: null,
    expiresAt: null,
    singleUsePerEmployee: false,
    maxScans: 0,
    createdBy: userId,
  });

  doc.token = signQrToken({ qrId: doc._id, code, purpose: 'both', expiresAt: null });
  await doc.save();
  return doc;
}

const primaryQuerySchema = z.object({
  officeLocation: z.string().regex(/^[a-f\d]{24}$/i, 'Select an office location'),
  // Optional: encode a specific one of this machine's addresses, for an admin
  // whose office network is not the one the server would have guessed.
  host: z.string().trim().max(64).optional(),
});

/**
 * GET /api/qr/primary?officeLocation=<id>
 *
 * Returns the office's one permanent code, creating it on first request so an
 * administrator never has to "generate" anything. Idempotent.
 */
const getPrimary = asyncHandler(async (req, res) => {
  const office = await OfficeLocation.findOne({
    _id: req.query.officeLocation,
    isActive: true,
  });
  if (!office) {
    throw ApiError.badRequest('That office location does not exist or is inactive.', {
      code: 'INVALID_OFFICE',
    });
  }

  let doc = await QrCode.findOne({
    officeLocation: office._id,
    isPermanent: true,
    revokedAt: null,
  }).select('+token');

  let created = false;
  if (!doc) {
    try {
      doc = await createPermanent(office, req.user._id);
      created = true;
    } catch (err) {
      // Two admins opening this screen together race on the partial unique
      // index; the loser just reads the winner's code.
      if (err.code !== 11000) throw err;
      doc = await QrCode.findOne({
        officeLocation: office._id,
        isPermanent: true,
        revokedAt: null,
      }).select('+token');
    }
  }

  if (created) {
    await audit.record({
      req,
      action: 'qr.primary_create',
      entity: 'QrCode',
      entityId: doc._id,
      message: `Created the permanent attendance code ${doc.code} for ${office.name}`,
    });
  }

  const payload = await present(doc.toObject({ virtuals: false }), { req });
  payload.officeLocation = {
    id: office._id,
    name: office.name,
    address: office.address,
    geofenceRadiusMeters: office.geofenceRadiusMeters,
  };
  payload.created = created;

  res.json({ success: true, data: payload });
});

/**
 * POST /api/qr/primary/rotate — body { officeLocation }
 *
 * Replaces the office's permanent code and revokes the old one immediately.
 * The only remedy if a photographed code leaks: without it, a permanent code
 * could never be taken out of circulation.
 */
const rotatePrimary = asyncHandler(async (req, res) => {
  const office = await OfficeLocation.findOne({
    _id: req.body.officeLocation,
    isActive: true,
  });
  if (!office) {
    throw ApiError.badRequest('That office location does not exist or is inactive.', {
      code: 'INVALID_OFFICE',
    });
  }

  const old = await QrCode.findOne({
    officeLocation: office._id,
    isPermanent: true,
    revokedAt: null,
  });

  // Revoke first: the partial unique index allows only one live permanent
  // code per office, so the replacement cannot be inserted until this clears.
  if (old) {
    old.isActive = false;
    old.revokedAt = new Date();
    old.revokedBy = req.user._id;
    await old.save();
  }

  const fresh = await createPermanent(office, req.user._id);
  fresh.replaces = old?._id || null;
  await fresh.save();

  await audit.record({
    req,
    action: 'qr.primary_rotate',
    entity: 'QrCode',
    entityId: fresh._id,
    message: old
      ? `Replaced the permanent code ${old.code} with ${fresh.code} for ${office.name}`
      : `Created the permanent code ${fresh.code} for ${office.name}`,
    meta: { previous: old?.code || null, office: office.name },
  });

  const payload = await present(fresh.toObject({ virtuals: false }), { req });
  payload.officeLocation = { id: office._id, name: office.name };
  payload.previousCode = old?.code || null;

  res.status(201).json({ success: true, data: payload });
});

const list = asyncHandler(async (req, res) => {
  const { status, officeLocation, page, limit } = req.query;
  const now = new Date();

  const filter = {};
  if (officeLocation) filter.officeLocation = officeLocation;
  if (status === 'active') {
    // A permanent code has expiresAt: null, which `$gt: now` would exclude.
    Object.assign(filter, {
      isActive: true,
      revokedAt: null,
      $or: [{ expiresAt: { $gt: now } }, { expiresAt: null }],
    });
  } else if (status === 'permanent') {
    Object.assign(filter, { isPermanent: true, revokedAt: null });
  } else if (status === 'expired') {
    Object.assign(filter, { revokedAt: null, expiresAt: { $ne: null, $lte: now } });
  } else if (status === 'disabled') {
    Object.assign(filter, { isActive: false, revokedAt: null });
  } else if (status === 'revoked') {
    filter.revokedAt = { $ne: null };
  }

  const [docs, total] = await Promise.all([
    QrCode.find(filter)
      .populate('officeLocation', 'name')
      .populate('createdBy', 'name')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    QrCode.countDocuments(filter),
  ]);

  // The list view doesn't need 25 inline PNGs; the detail view renders them.
  const data = await Promise.all(docs.map((d) => present(d, { includeImage: false, req })));

  res.json({
    success: true,
    data,
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  });
});

const getOne = asyncHandler(async (req, res) => {
  const doc = await QrCode.findById(req.params.id)
    .select('+token')
    .populate('officeLocation', 'name address latitude longitude geofenceRadiusMeters')
    .populate('createdBy', 'name email')
    .lean();
  if (!doc) throw ApiError.notFound('QR code not found.');

  // usages is an embedded array, so its employee reference is resolved here.
  await hydrateArrayRefs(doc.usages, 'Employee', 'employee', [
    'employeeId',
    'name',
    'department',
  ]);

  const data = await present(doc, { req });
  data.usages = (doc.usages || []).map((u) => ({
    employee: u.employee,
    action: u.action,
    at: u.at,
    attendance: u.attendance,
  }));
  res.json({ success: true, data });
});

/** Download the QR as a real PNG file rather than a data URL. */
const downloadPng = asyncHandler(async (req, res) => {
  const doc = await QrCode.findById(req.params.id).select('+token code').lean();
  if (!doc) throw ApiError.notFound('QR code not found.');

  const buffer = await QRCode.toBuffer(attendanceUrl(doc.token, originFor(req).origin), {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 1024,
    color: { dark: '#0B2545', light: '#FFFFFF' },
  });

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Disposition', `attachment; filename="${doc.code}.png"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(buffer);
});

const setActive = asyncHandler(async (req, res) => {
  const doc = await QrCode.findById(req.params.id);
  if (!doc) throw ApiError.notFound('QR code not found.');
  if (doc.revokedAt) {
    throw ApiError.badRequest('This QR code has been revoked and cannot be re-enabled.', {
      code: 'QR_REVOKED',
    });
  }

  doc.isActive = Boolean(req.body.isActive);
  await doc.save();

  await audit.record({
    req,
    action: 'qr.set_active',
    entity: 'QrCode',
    entityId: doc._id,
    message: `${doc.isActive ? 'Enabled' : 'Disabled'} ${doc.code}`,
  });

  res.json({ success: true, data: await present(doc.toObject({ virtuals: false }), { includeImage: false, req }) });
});

/**
 * Issue a replacement QR with the same settings and permanently revoke the
 * old one. The old token keeps failing validation even if someone photographed
 * it, because validation checks revokedAt on the stored document.
 */
const regenerate = asyncHandler(async (req, res) => {
  const old = await QrCode.findById(req.params.id);
  if (!old) throw ApiError.notFound('QR code not found.');

  // A permanent code has no validity window, so replacing it means minting
  // another permanent one — that is what the rotate endpoint does, including
  // revoking the old one first so the one-per-office index stays satisfied.
  if (old.isPermanent) {
    req.body.officeLocation = String(old.officeLocation);
    return rotatePrimary(req, res);
  }

  const code = generateQrHandle();
  const validityMinutes = req.body.validityMinutes
    ? Number(req.body.validityMinutes)
    : old.validityMinutes || config.qr.defaultValidityMinutes;
  const expiresAt = new Date(Date.now() + validityMinutes * 60 * 1000);

  const fresh = await QrCode.create({
    code,
    token: 'pending',
    sessionLabel: old.sessionLabel,
    purpose: old.purpose,
    officeLocation: old.officeLocation,
    isPermanent: false,
    validityMinutes,
    expiresAt,
    singleUsePerEmployee: old.singleUsePerEmployee,
    maxScans: old.maxScans,
    createdBy: req.user._id,
    replaces: old._id,
  });
  fresh.token = signQrToken({ qrId: fresh._id, code, purpose: old.purpose, expiresAt });
  await fresh.save();

  old.isActive = false;
  old.revokedAt = new Date();
  old.revokedBy = req.user._id;
  await old.save();

  await audit.record({
    req,
    action: 'qr.regenerate',
    entity: 'QrCode',
    entityId: fresh._id,
    message: `Replaced ${old.code} with ${code}`,
    meta: { previous: old.code },
  });

  res.status(201).json({
    success: true,
    data: await present(fresh.toObject({ virtuals: false }), { req }),
  });
});

const revoke = asyncHandler(async (req, res) => {
  const doc = await QrCode.findById(req.params.id);
  if (!doc) throw ApiError.notFound('QR code not found.');

  doc.isActive = false;
  doc.revokedAt = doc.revokedAt || new Date();
  doc.revokedBy = req.user._id;
  await doc.save();

  await audit.record({
    req,
    action: 'qr.revoke',
    entity: 'QrCode',
    entityId: doc._id,
    message: `Revoked ${doc.code}`,
  });

  res.json({ success: true, data: { message: `${doc.code} has been revoked.` } });
});

/**
 * GET /api/qr/hosts
 *
 * The addresses this machine answers on, with the one the QR currently carries
 * marked. Read-only — asking changes nothing. The QR screen uses it to say out
 * loud where a phone will be sent, and to offer the alternatives.
 */
const hosts = asyncHandler(async (req, res) => {
  const { origin, host } = originFor(req);
  res.json({ success: true, data: { origin, ...host } });
});

module.exports = {
  schemas: { generateSchema, listSchema, primaryQuerySchema },
  hosts,
  getPrimary,
  rotatePrimary,
  generate,
  list,
  getOne,
  downloadPng,
  setActive,
  regenerate,
  revoke,
  attendanceUrl,
  statusOf,
};
