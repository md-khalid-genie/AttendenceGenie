'use strict';

const { z } = require('zod');
const { Shift, Employee } = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');
const aggregates = require('../db/aggregates');

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

const hhmm = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'Use 24-hour HH:mm, for example 09:30');

const graceMinutes = z.coerce
  .number({ invalid_type_error: 'Enter the grace period in minutes' })
  .int('The grace period must be a whole number of minutes')
  .min(0, 'The grace period cannot be negative')
  .max(240, 'The grace period must be 240 minutes or less');

const workingDays = z
  .array(
    z.coerce
      .number()
      .int()
      .min(0, 'Working days are numbered 0 for Sunday to 6 for Saturday')
      .max(6, 'Working days are numbered 0 for Sunday to 6 for Saturday')
  )
  .min(1, 'Choose at least one working day');

const createSchema = z.object({
  name: z.string().trim().min(2, 'Give this shift a name, for example General Shift').max(80),
  startTime: hhmm,
  endTime: hhmm,
  graceMinutes: graceMinutes.default(15),
  workingDays: workingDays.default([1, 2, 3, 4, 5]),
  isDefault: z.coerce.boolean().default(false),
});

const updateSchema = z.object({
  name: z.string().trim().min(2, 'Give this shift a name').max(80).optional(),
  startTime: hhmm.optional(),
  endTime: hhmm.optional(),
  graceMinutes: graceMinutes.optional(),
  workingDays: workingDays.optional(),
  isDefault: z.coerce.boolean().optional(),
});

const assignSchema = z.object({
  employeeIds: z
    .array(objectId('One of the selected employees is not valid'))
    .min(1, 'Choose at least one employee'),
  shift: objectId('Choose the shift to assign'),
});

const list = asyncHandler(async (req, res) => {
  const [shifts, counts] = await Promise.all([
    Shift.find().sort({ name: 1 }).lean(),
    aggregates.employeeCounts('shift'),
  ]);

  const byShift = counts;

  res.json({
    success: true,
    data: shifts.map((s) => ({ ...s, employeeCount: byShift.get(String(s._id)) || 0 })),
  });
});

const getOne = asyncHandler(async (req, res) => {
  const shift = await Shift.findById(req.params.id).lean();
  if (!shift) throw ApiError.notFound('That shift does not exist.');

  const employeeCount = await Employee.countDocuments({ shift: shift._id, isActive: true });

  res.json({ success: true, data: { ...shift, employeeCount } });
});

const create = asyncHandler(async (req, res) => {
  const shift = await Shift.create(req.body);

  await audit.record({
    req,
    action: 'shift.create',
    entity: 'Shift',
    entityId: shift._id,
    message: `Added shift ${shift.name} (${shift.startTime}–${shift.endTime})`,
    meta: { isDefault: shift.isDefault, workingDays: shift.workingDays },
  });

  res.status(201).json({ success: true, data: shift });
});

const update = asyncHandler(async (req, res) => {
  const shift = await Shift.findById(req.params.id);
  if (!shift) throw ApiError.notFound('That shift does not exist.');

  Object.assign(shift, req.body);
  await shift.save();

  await audit.record({
    req,
    action: 'shift.update',
    entity: 'Shift',
    entityId: shift._id,
    message: `Updated shift ${shift.name} (${shift.startTime}–${shift.endTime})`,
    meta: { changed: Object.keys(req.body) },
  });

  res.json({ success: true, data: shift });
});

const setActive = asyncHandler(async (req, res) => {
  const shift = await Shift.findById(req.params.id);
  if (!shift) throw ApiError.notFound('That shift does not exist.');

  const isActive = Boolean(req.body.isActive);

  // The default shift is the fallback for every employee who has none of their
  // own, so switching it off would leave late arrivals ungraded.
  if (!isActive && shift.isDefault) {
    throw ApiError.conflict(
      `${shift.name} is the default shift used for employees who have no shift of their own. Make another shift the default first, then switch this one off.`,
      { code: 'SHIFT_IS_DEFAULT' }
    );
  }

  shift.isActive = isActive;
  await shift.save();

  await audit.record({
    req,
    action: 'shift.set_active',
    entity: 'Shift',
    entityId: shift._id,
    message: `${shift.isActive ? 'Activated' : 'Deactivated'} shift ${shift.name}`,
  });

  res.json({ success: true, data: shift });
});

const remove = asyncHandler(async (req, res) => {
  const shift = await Shift.findById(req.params.id);
  if (!shift) throw ApiError.notFound('That shift does not exist.');

  if (shift.isDefault) {
    throw ApiError.conflict(
      `${shift.name} is the default shift. Make another shift the default first, then delete this one.`,
      { code: 'SHIFT_IS_DEFAULT' }
    );
  }

  const assigned = await Employee.countDocuments({ shift: shift._id });
  if (assigned > 0) {
    throw ApiError.conflict(
      `${assigned} employee${assigned === 1 ? ' is' : 's are'} working on ${
        shift.name
      }. Move them to another shift first, then delete this one.`,
      { code: 'SHIFT_HAS_EMPLOYEES' }
    );
  }

  await Shift.deleteOne({ _id: shift._id });

  await audit.record({
    req,
    action: 'shift.delete',
    entity: 'Shift',
    entityId: shift._id,
    message: `Deleted shift ${shift.name}`,
  });

  res.json({ success: true, data: { message: `${shift.name} has been removed.` } });
});

const assignEmployees = asyncHandler(async (req, res) => {
  const { employeeIds, shift: shiftId } = req.body;

  const shift = await Shift.findById(shiftId).select('name isActive').lean();
  if (!shift) throw ApiError.notFound('That shift does not exist.');
  if (!shift.isActive) {
    throw ApiError.badRequest(
      `${shift.name} is switched off, so employees cannot be moved onto it. Re-activate the shift first.`,
      { code: 'SHIFT_INACTIVE' }
    );
  }

  const result = await Employee.updateMany(
    { _id: { $in: employeeIds } },
    { $set: { shift: shift._id } }
  );

  // Ids that match nothing are reported back rather than silently ignored, so
  // the admin knows the whole selection did not move.
  const matched = result.matchedCount ?? result.n ?? 0;

  await audit.record({
    req,
    action: 'shift.assign_employees',
    entity: 'Shift',
    entityId: shift._id,
    message: `Moved ${matched} employee${matched === 1 ? '' : 's'} onto shift ${shift.name}`,
    meta: { requested: employeeIds.length, matched },
  });

  res.json({
    success: true,
    data: {
      shift: { id: shift._id, name: shift.name },
      requested: employeeIds.length,
      updated: matched,
      message: `${matched} employee${matched === 1 ? '' : 's'} now work${
        matched === 1 ? 's' : ''
      } on ${shift.name}.`,
    },
  });
});

module.exports = {
  schemas: { createSchema, updateSchema, assignSchema },
  list,
  getOne,
  create,
  update,
  setActive,
  remove,
  assignEmployees,
};
