'use strict';

const { z } = require('zod');
const { BackgroundReference, OfficeLocation } = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');
const storage = require('../services/storage.service');
const backgroundService = require('../services/background.service');

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

const threshold = z.coerce
  .number({ invalid_type_error: 'The match threshold must be a number between 0 and 1' })
  .min(0, 'The match threshold must be between 0 and 1')
  .max(1, 'The match threshold must be between 0 and 1');

const createSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Give this reference photo a name, for example Reception Desk')
    .max(120),
  description: z.string().trim().max(500).optional(),
  officeLocation: objectId('Choose the office this reference photo belongs to'),
  threshold: threshold.optional().nullable(),
});

const updateSchema = z.object({
  name: z.string().trim().min(2, 'Give this reference photo a name').max(120).optional(),
  description: z.string().trim().max(500).optional(),
  threshold: threshold.optional().nullable(),
  isActive: z.coerce.boolean().optional(),
});

const listSchema = z.object({
  officeLocation: objectId('Choose a valid office location').optional(),
});

// The histogram (96 numbers) and block means (64 numbers) are only ever read by
// the comparison service. Sending them with every row would multiply the list
// payload for data the admin screen cannot use.
const LIST_PROJECTION = '-fingerprint.histogram -fingerprint.blockMean';

async function assertOffice(officeLocationId) {
  const office = await OfficeLocation.findById(officeLocationId).select('name').lean();
  if (!office) {
    throw ApiError.badRequest(
      'That office location no longer exists. Pick one from the office list.',
      { code: 'INVALID_OFFICE' }
    );
  }
  return office;
}

function requireFile(file) {
  if (!file) {
    throw ApiError.badRequest(
      'Choose a photo of the workplace to use as the reference image.',
      { code: 'NO_IMAGE' }
    );
  }
  return file;
}

const list = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.officeLocation) filter.officeLocation = req.query.officeLocation;

  const data = await BackgroundReference.find(filter)
    .select(LIST_PROJECTION)
    .populate('officeLocation', 'name')
    .populate('uploadedBy', 'name')
    .sort({ createdAt: -1 })
    .lean();

  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const doc = await BackgroundReference.findById(req.params.id)
    .select(LIST_PROJECTION)
    .populate('officeLocation', 'name address timezone')
    .populate('uploadedBy', 'name email')
    .lean();
  if (!doc) throw ApiError.notFound('That reference photo does not exist.');

  res.json({ success: true, data: doc });
});

const create = asyncHandler(async (req, res) => {
  requireFile(req.file);
  // Checked before the upload so a bad office id cannot leave an orphan file
  // sitting in storage with no document pointing at it.
  const office = await assertOffice(req.body.officeLocation);

  const stored = await storage.saveImage('references', req.file, { maxDimension: 1600 });
  const fingerprint = await backgroundService.fingerprintReference(stored.buffer);

  const doc = await BackgroundReference.create({
    name: req.body.name,
    description: req.body.description || '',
    officeLocation: office._id,
    imageUrl: stored.url,
    storageKey: stored.key,
    fingerprint,
    threshold: req.body.threshold ?? null,
    uploadedBy: req.user._id,
  });

  await audit.record({
    req,
    action: 'background.create',
    entity: 'BackgroundReference',
    entityId: doc._id,
    message: `Added workplace reference photo "${doc.name}" for ${office.name}`,
    meta: { threshold: doc.threshold, storageKey: doc.storageKey },
  });

  res.status(201).json({
    success: true,
    data: await BackgroundReference.findById(doc._id).select(LIST_PROJECTION).lean(),
  });
});

const update = asyncHandler(async (req, res) => {
  const doc = await BackgroundReference.findById(req.params.id);
  if (!doc) throw ApiError.notFound('That reference photo does not exist.');

  Object.assign(doc, req.body);
  if (req.body.threshold === null) doc.threshold = null;
  await doc.save();

  await audit.record({
    req,
    action: 'background.update',
    entity: 'BackgroundReference',
    entityId: doc._id,
    message: `Updated reference photo "${doc.name}"`,
    meta: { changed: Object.keys(req.body) },
  });

  res.json({
    success: true,
    data: await BackgroundReference.findById(doc._id).select(LIST_PROJECTION).lean(),
  });
});

const replaceImage = asyncHandler(async (req, res) => {
  requireFile(req.file);
  const doc = await BackgroundReference.findById(req.params.id);
  if (!doc) throw ApiError.notFound('That reference photo does not exist.');

  const previousKey = doc.storageKey;
  const stored = await storage.saveImage('references', req.file, { maxDimension: 1600 });
  const fingerprint = await backgroundService.fingerprintReference(stored.buffer);

  doc.imageUrl = stored.url;
  doc.storageKey = stored.key;
  doc.fingerprint = fingerprint;
  await doc.save();

  // Delete the old file only after the document points at the new one. In the
  // other order a failure between the two steps would leave the reference
  // pointing at an image that no longer exists; this way the worst case is an
  // unused file left behind.
  if (previousKey && previousKey !== stored.key) {
    try {
      await storage.remove(previousKey);
    } catch (err) {
      console.error('[background] could not delete replaced image:', previousKey, err.message);
    }
  }

  await audit.record({
    req,
    action: 'background.replace_image',
    entity: 'BackgroundReference',
    entityId: doc._id,
    message: `Replaced the photo for reference "${doc.name}"`,
    meta: { previousKey, storageKey: doc.storageKey },
  });

  res.json({
    success: true,
    data: await BackgroundReference.findById(doc._id).select(LIST_PROJECTION).lean(),
  });
});

const setActive = asyncHandler(async (req, res) => {
  const doc = await BackgroundReference.findById(req.params.id);
  if (!doc) throw ApiError.notFound('That reference photo does not exist.');

  doc.isActive = Boolean(req.body.isActive);
  await doc.save();

  await audit.record({
    req,
    action: 'background.set_active',
    entity: 'BackgroundReference',
    entityId: doc._id,
    message: `${doc.isActive ? 'Activated' : 'Deactivated'} reference photo "${doc.name}"`,
  });

  res.json({
    success: true,
    data: await BackgroundReference.findById(doc._id).select(LIST_PROJECTION).lean(),
  });
});

const remove = asyncHandler(async (req, res) => {
  const doc = await BackgroundReference.findById(req.params.id);
  if (!doc) throw ApiError.notFound('That reference photo does not exist.');

  // A file that has already gone from storage must not stop the admin from
  // clearing the record that points at it.
  try {
    if (doc.storageKey) await storage.remove(doc.storageKey);
  } catch (err) {
    console.error('[background] could not delete stored image:', doc.storageKey, err.message);
  }

  await BackgroundReference.deleteOne({ _id: doc._id });

  await audit.record({
    req,
    action: 'background.delete',
    entity: 'BackgroundReference',
    entityId: doc._id,
    message: `Deleted reference photo "${doc.name}"`,
    meta: { storageKey: doc.storageKey },
  });

  res.json({ success: true, data: { message: `"${doc.name}" has been removed.` } });
});

module.exports = {
  schemas: { createSchema, updateSchema, listSchema },
  list,
  getOne,
  create,
  update,
  replaceImage,
  setActive,
  remove,
};
