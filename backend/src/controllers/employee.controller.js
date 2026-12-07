'use strict';

const { z } = require('zod');
const { Employee, User, Attendance, OfficeLocation } = require('../models');
const { fields } = require('../middleware/validate');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');
const aggregates = require('../db/aggregates');
const storage = require('../services/storage.service');

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

const optionalEmail = z.union([
  z.string().trim().toLowerCase().email('Enter a valid email address'),
  z.literal(''),
]);

/**
 * `z.coerce.boolean()` on its own turns the string 'false' into true, which
 * would silently show active employees when the filter asked for inactive ones.
 */
const optionalBoolean = z.preprocess((v) => {
  if (v === 'false' || v === '0') return false;
  if (v === 'true' || v === '1') return true;
  return v;
}, z.coerce.boolean().optional());

const createSchema = z.object({
  employeeId: z
    .string()
    .trim()
    .toUpperCase()
    .min(1, 'Enter the employee ID used on their ID card')
    .max(32, 'Employee ID can be at most 32 characters'),
  name: z.string().trim().min(2, 'Enter the full name of the employee').max(120),
  mobile: fields.mobile,
  email: optionalEmail.optional(),
  department: z.string().trim().min(1, 'Enter a department').max(80).default('General'),
  designation: z.string().trim().max(80).default(''),
  officeLocation: objectId('Choose the office this employee reports to'),
  shift: objectId('Choose a valid shift').nullable().optional(),
  joiningDate: z.coerce
    .date({ invalid_type_error: 'Enter the joining date as a calendar date' })
    .optional(),
});

const updateSchema = z.object({
  employeeId: z.string().trim().toUpperCase().min(1).max(32).optional(),
  name: z.string().trim().min(2, 'Enter the full name of the employee').max(120).optional(),
  mobile: fields.mobile.optional(),
  email: optionalEmail.optional(),
  department: z.string().trim().min(1, 'Enter a department').max(80).optional(),
  designation: z.string().trim().max(80).optional(),
  officeLocation: objectId('Choose the office this employee reports to').optional(),
  shift: objectId('Choose a valid shift').nullable().optional(),
  joiningDate: z.coerce
    .date({ invalid_type_error: 'Enter the joining date as a calendar date' })
    .optional(),
});

const listSchema = z.object({
  search: z.string().trim().max(120).optional(),
  department: z.string().trim().max(80).optional(),
  officeLocation: objectId('Choose a valid office location').optional(),
  isActive: optionalBoolean,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

/** Treat a typed search term as literal text, never as a pattern. */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Reject an office that cannot legitimately receive new staff. */
async function assertUsableOffice(officeLocationId) {
  const office = await OfficeLocation.findById(officeLocationId).select('name isActive').lean();
  if (!office) {
    throw ApiError.badRequest(
      'That office location no longer exists. Pick one from the office list.',
      { code: 'INVALID_OFFICE' }
    );
  }
  if (!office.isActive) {
    throw ApiError.badRequest(
      `${office.name} is switched off, so employees cannot be assigned to it. Re-activate the office first or choose another one.`,
      { code: 'OFFICE_INACTIVE' }
    );
  }
  return office;
}

async function assertEmployeeIdFree(employeeId, exceptId = null) {
  const filter = exceptId ? { employeeId, _id: { $ne: exceptId } } : { employeeId };
  const clash = await Employee.findOne(filter).select('name').lean();
  if (clash) {
    throw ApiError.conflict(
      `Employee ID ${employeeId} already belongs to ${clash.name}. Give this employee a different ID.`,
      { code: 'EMPLOYEE_ID_TAKEN' }
    );
  }
}

async function assertMobileFree(mobile, exceptId = null) {
  const filter = exceptId ? { mobile, _id: { $ne: exceptId } } : { mobile };
  const clash = await Employee.findOne(filter).select('name employeeId').lean();
  if (clash) {
    throw ApiError.conflict(
      `That mobile number is already registered to ${clash.name} (${clash.employeeId}). ` +
        'Every employee needs their own number because attendance is confirmed by an SMS code.',
      { code: 'MOBILE_TAKEN' }
    );
  }
}

const list = asyncHandler(async (req, res) => {
  const { search, department, officeLocation, isActive, page, limit } = req.query;

  const filter = {};
  if (department) filter.department = department;
  if (officeLocation) filter.officeLocation = officeLocation;
  if (isActive !== undefined) filter.isActive = isActive;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ employeeId: rx }, { name: rx }, { department: rx }];
  }

  const [data, total] = await Promise.all([
    Employee.find(filter)
      .populate('officeLocation', 'name')
      .populate('shift', 'name startTime endTime')
      .sort({ employeeId: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Employee.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data,
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  });
});

const getOne = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id)
    .populate(
      'officeLocation',
      'name address latitude longitude geofenceRadiusMeters timezone'
    )
    .populate('shift', 'name startTime endTime graceMinutes workingDays')
    .lean();
  if (!employee) throw ApiError.notFound('That employee record does not exist.');

  const recentAttendance = await Attendance.find({ employee: employee._id })
    .select('date status clockIn.time clockOut.time workingMinutes verificationStatus')
    .sort({ date: -1 })
    .limit(10)
    .lean();

  res.json({ success: true, data: { ...employee, recentAttendance } });
});

const create = asyncHandler(async (req, res) => {
  const body = req.body;

  const office = await assertUsableOffice(body.officeLocation);
  await assertEmployeeIdFree(body.employeeId);
  await assertMobileFree(body.mobile);

  const employee = await Employee.create({
    employeeId: body.employeeId,
    name: body.name,
    mobile: body.mobile,
    email: body.email || '',
    department: body.department,
    designation: body.designation,
    officeLocation: body.officeLocation,
    shift: body.shift || null,
    ...(body.joiningDate ? { joiningDate: body.joiningDate } : {}),
  });

  await audit.record({
    req,
    action: 'employee.create',
    entity: 'Employee',
    entityId: employee._id,
    message: `Added ${employee.name} (${employee.employeeId})`,
    meta: { office: office.name, department: employee.department },
  });

  res.status(201).json({ success: true, data: employee });
});

const update = asyncHandler(async (req, res) => {
  const patch = req.body;
  const employee = await Employee.findById(req.params.id);
  if (!employee) throw ApiError.notFound('That employee record does not exist.');

  if (patch.officeLocation && String(patch.officeLocation) !== String(employee.officeLocation)) {
    await assertUsableOffice(patch.officeLocation);
  }
  if (patch.employeeId && patch.employeeId !== employee.employeeId) {
    await assertEmployeeIdFree(patch.employeeId, employee._id);
  }
  if (patch.mobile && patch.mobile !== employee.mobile) {
    await assertMobileFree(patch.mobile, employee._id);
  }

  Object.assign(employee, patch);
  if (patch.shift === null) employee.shift = null;
  await employee.save();

  await audit.record({
    req,
    action: 'employee.update',
    entity: 'Employee',
    entityId: employee._id,
    message: `Updated ${employee.name} (${employee.employeeId})`,
    meta: { changed: Object.keys(patch) },
  });

  res.json({ success: true, data: employee });
});

const setActive = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id);
  if (!employee) throw ApiError.notFound('That employee record does not exist.');

  employee.isActive = Boolean(req.body.isActive);
  await employee.save();

  // Switching off the employee must also close the door behind them: the login
  // is disabled and tokensValidFrom is moved to now, which invalidates every
  // JWT already issued. Without the bump a leaver keeps a working session until
  // their token expires on its own.
  if (!employee.isActive && employee.user) {
    await User.updateOne(
      { _id: employee.user },
      { $set: { isActive: false, tokensValidFrom: new Date() } }
    );
  }

  await audit.record({
    req,
    action: 'employee.set_active',
    entity: 'Employee',
    entityId: employee._id,
    message: `${employee.isActive ? 'Activated' : 'Deactivated'} ${employee.name} (${
      employee.employeeId
    })`,
    meta: { loginRevoked: Boolean(!employee.isActive && employee.user) },
  });

  res.json({ success: true, data: employee });
});

const remove = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id);
  if (!employee) throw ApiError.notFound('That employee record does not exist.');

  // Attendance history is the auditable record of who was at work and when, so
  // it must never disappear with the employee it describes.
  const attendanceCount = await Attendance.countDocuments({ employee: employee._id });
  if (attendanceCount > 0) {
    throw ApiError.conflict(
      `${employee.name} has ${attendanceCount} attendance record${
        attendanceCount === 1 ? '' : 's'
      }, which must be kept for your records. Deactivate this employee instead of deleting them.`,
      { code: 'EMPLOYEE_HAS_ATTENDANCE' }
    );
  }

  if (employee.user) await User.deleteOne({ _id: employee.user });
  await Employee.deleteOne({ _id: employee._id });

  await audit.record({
    req,
    action: 'employee.delete',
    entity: 'Employee',
    entityId: employee._id,
    message: `Deleted ${employee.name} (${employee.employeeId}) — no attendance history existed`,
  });

  res.json({
    success: true,
    data: { message: `${employee.name} has been removed.` },
  });
});

const uploadPhoto = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id);
  if (!employee) throw ApiError.notFound('That employee record does not exist.');

  const stored = await storage.saveImage('profiles', req.file, { maxDimension: 512 });
  employee.profilePhoto = stored.url;
  await employee.save();

  await audit.record({
    req,
    action: 'employee.upload_photo',
    entity: 'Employee',
    entityId: employee._id,
    message: `Updated the profile photo for ${employee.name} (${employee.employeeId})`,
  });

  res.json({ success: true, data: employee });
});

/** Department list with headcounts, for filter dropdowns and the org summary. */
const departments = asyncHandler(async (req, res) => {
  const counts = await aggregates.employeeCounts('department');

  res.json({
    success: true,
    data: [...counts.entries()]
      .map(([department, count]) => ({ department: department || 'General', count }))
      .sort((a, b) => a.department.localeCompare(b.department)),
  });
});

module.exports = {
  schemas: { createSchema, updateSchema, listSchema },
  list,
  getOne,
  create,
  update,
  setActive,
  remove,
  uploadPhoto,
  departments,
};
