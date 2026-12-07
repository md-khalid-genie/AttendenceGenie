'use strict';

const { z } = require('zod');
const { Holiday } = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const dt = require('../utils/datetime');
const audit = require('../services/audit.service');

const createSchema = z.object({
  name: z.string().trim().min(2).max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format'),
  type: z.enum(['public', 'optional', 'company']).default('public'),
  description: z.string().trim().max(500).default(''),
  officeLocation: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional()
    .nullable(),
});

const updateSchema = createSchema.partial();

const listSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  officeLocation: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  upcoming: z.coerce.boolean().optional(),
});

const list = asyncHandler(async (req, res) => {
  const { year, officeLocation, upcoming } = req.query;
  const filter = {};

  if (year) {
    filter.date = { $gte: `${year}-01-01`, $lte: `${year}-12-31` };
  }
  if (upcoming) {
    const todayKey = dt.dateKey(new Date());
    filter.date = { ...(filter.date || {}), $gte: todayKey };
  }
  if (officeLocation) {
    // A null officeLocation means the holiday applies company-wide.
    filter.$or = [{ officeLocation }, { officeLocation: null }];
  }

  const docs = await Holiday.find(filter)
    .populate('officeLocation', 'name')
    .sort({ date: 1 })
    .lean();

  res.json({
    success: true,
    data: docs.map((h) => ({
      id: h._id,
      name: h.name,
      date: h.date,
      type: h.type,
      description: h.description,
      officeLocation: h.officeLocation || null,
      dayOfWeek: dt.dayOfWeek(h.date),
    })),
  });
});

const create = asyncHandler(async (req, res) => {
  const body = req.body;
  if (!dt.isValidDateKey(body.date)) {
    throw ApiError.badRequest('That is not a valid calendar date.', { code: 'INVALID_DATE' });
  }

  const exists = await Holiday.findOne({
    date: body.date,
    officeLocation: body.officeLocation || null,
  });
  if (exists) {
    throw ApiError.conflict(
      `A holiday is already recorded for ${body.date}${
        body.officeLocation ? ' at that office' : ''
      }.`,
      { code: 'HOLIDAY_EXISTS' }
    );
  }

  const doc = await Holiday.create({
    ...body,
    officeLocation: body.officeLocation || null,
    dateAt: dt.dateKeyToUtcMidnight(body.date),
    createdBy: req.user._id,
  });

  await audit.record({
    req,
    action: 'holiday.create',
    entity: 'Holiday',
    entityId: doc._id,
    message: `Added holiday "${doc.name}" on ${doc.date}`,
  });

  res.status(201).json({ success: true, data: doc });
});

const update = asyncHandler(async (req, res) => {
  const doc = await Holiday.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Holiday not found.');

  const body = req.body;
  if (body.date) {
    if (!dt.isValidDateKey(body.date)) {
      throw ApiError.badRequest('That is not a valid calendar date.', {
        code: 'INVALID_DATE',
      });
    }
    doc.dateAt = dt.dateKeyToUtcMidnight(body.date);
  }

  Object.assign(doc, body);
  if ('officeLocation' in body) doc.officeLocation = body.officeLocation || null;
  await doc.save();

  await audit.record({
    req,
    action: 'holiday.update',
    entity: 'Holiday',
    entityId: doc._id,
    message: `Updated holiday "${doc.name}"`,
  });

  res.json({ success: true, data: doc });
});

const remove = asyncHandler(async (req, res) => {
  const doc = await Holiday.findByIdAndDelete(req.params.id);
  if (!doc) throw ApiError.notFound('Holiday not found.');

  await audit.record({
    req,
    action: 'holiday.delete',
    entity: 'Holiday',
    entityId: doc._id,
    message: `Removed holiday "${doc.name}" on ${doc.date}`,
  });

  res.json({ success: true, data: { message: 'Holiday removed.' } });
});

module.exports = {
  schemas: { createSchema, updateSchema, listSchema },
  list,
  create,
  update,
  remove,
};
