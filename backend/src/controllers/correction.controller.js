'use strict';

const { z } = require('zod');
const { AttendanceCorrection, Attendance, Employee } = require('../models');
const { fields } = require('../middleware/validate');
const attendanceService = require('../services/attendance.service');
const dt = require('../utils/datetime');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

const requestedTime = z.coerce
  .date({ errorMap: () => ({ message: 'Enter the correct time, including the date' }) })
  .nullable()
  .optional();

const createSchema = z.object({
  date: fields.dateKey.refine(dt.isValidDateKey, 'Choose a real calendar date'),
  requestedClockIn: requestedTime,
  requestedClockOut: requestedTime,
  reason: z
    .string()
    .trim()
    .min(5, 'Please explain what went wrong so your administrator can decide')
    .max(1000, 'Please keep the explanation under 1000 characters'),
});

const reviewSchema = z.object({
  status: z.enum(['approved', 'rejected'], {
    errorMap: () => ({ message: 'Choose whether to approve or reject this request' }),
  }),
  reviewNote: z.string().trim().max(500, 'Please keep the note under 500 characters').optional(),
});

const listSchema = z.object({
  status: z.enum(AttendanceCorrection.CORRECTION_STATUSES).optional(),
  employee: objectId('Choose a valid employee').optional(),
  from: fields.dateKey.optional(),
  to: fields.dateKey.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

function requireOwnEmployee(req) {
  const employee = req.user.employee;
  if (!employee) {
    throw ApiError.badRequest(
      'Your login is not linked to an employee record, so attendance corrections cannot be requested from it. Ask your administrator to link it.',
      { code: 'NO_EMPLOYEE_RECORD' }
    );
  }
  return employee;
}

/**
 * A punch typed in by an administrator has no selfie and no GPS fix, but the
 * Attendance model requires a location on every punch. We record the office's
 * own coordinates with zero distance: `source: 'manual'` and the record's
 * `isManual` flag make clear this punch is attested by an admin rather than
 * verified by the phone's location.
 */
function manualPunch(time, office) {
  return {
    time,
    selfieUrl: '',
    selfieStorageKey: '',
    location: {
      latitude: office.latitude,
      longitude: office.longitude,
      accuracyMeters: null,
      distanceMeters: 0,
      status: 'verified',
      withinGeofence: true,
      geofenceRadiusMeters: office.geofenceRadiusMeters,
      capturedAt: time,
    },
    source: 'manual',
  };
}

const create = asyncHandler(async (req, res) => {
  const employee = requireOwnEmployee(req);
  const { date, requestedClockIn, requestedClockOut, reason } = req.body;

  if (!requestedClockIn && !requestedClockOut) {
    throw ApiError.badRequest(
      'Enter the clock-in time, the clock-out time, or both — otherwise there is nothing to correct.',
      { code: 'NO_TIMES_GIVEN' }
    );
  }

  // A correction for a day that has not happened yet would create attendance
  // for the future when it is approved.
  if (date > dt.dateKey(new Date(), dt.DEFAULT_TZ)) {
    throw ApiError.badRequest('You can only request a correction for today or an earlier day.', {
      code: 'FUTURE_DATE',
    });
  }

  const alreadyPending = await AttendanceCorrection.findOne({
    employee: employee._id,
    date,
    status: 'pending',
  })
    .select('_id')
    .lean();

  if (alreadyPending) {
    throw ApiError.conflict(
      `You already have a correction request for ${date} waiting to be reviewed. Wait for a decision on that one before sending another.`,
      { code: 'CORRECTION_ALREADY_PENDING' }
    );
  }

  const existing = await Attendance.findOne({ employee: employee._id, date })
    .select('_id')
    .lean();

  const correction = await AttendanceCorrection.create({
    employee: employee._id,
    employeeId: employee.employeeId,
    employeeName: employee.name,
    attendance: existing?._id || null,
    date,
    requestedClockIn: requestedClockIn || null,
    requestedClockOut: requestedClockOut || null,
    reason,
  });

  await audit.record({
    req,
    action: 'correction.create',
    entity: 'AttendanceCorrection',
    entityId: correction._id,
    message: `${employee.name} requested an attendance correction for ${date}`,
    meta: { hasExistingRecord: Boolean(existing) },
  });

  res.status(201).json({ success: true, data: correction });
});

const listMine = asyncHandler(async (req, res) => {
  const employee = requireOwnEmployee(req);

  const data = await AttendanceCorrection.find({ employee: employee._id })
    .populate('reviewedBy', 'name')
    .sort({ createdAt: -1 })
    .lean();

  res.json({ success: true, data });
});

const list = asyncHandler(async (req, res) => {
  const { status, employee, from, to, page, limit } = req.query;

  const filter = {};
  if (status) filter.status = status;
  if (employee) filter.employee = employee;
  if (from || to) {
    filter.date = {};
    if (from) filter.date.$gte = from;
    if (to) filter.date.$lte = to;
  }

  const [data, total] = await Promise.all([
    AttendanceCorrection.find(filter)
      .populate('employee', 'employeeId name department')
      .populate('reviewedBy', 'name')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AttendanceCorrection.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data,
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  });
});

/** Write an approved correction onto the attendance record for that day. */
async function applyCorrection(correction, adminId) {
  const employee = await Employee.findById(correction.employee)
    .populate('officeLocation', 'name latitude longitude geofenceRadiusMeters timezone')
    .lean();

  if (!employee) {
    throw ApiError.notFound(
      'The employee record for this request no longer exists, so it cannot be approved.'
    );
  }

  const office = employee.officeLocation;
  if (!office) {
    throw ApiError.badRequest(
      'This employee has no office location, so a manual punch cannot be recorded. Assign them an office first.',
      { code: 'NO_OFFICE_LOCATION' }
    );
  }

  const shift = await attendanceService.resolveShift(employee);
  const timezone = office.timezone || dt.DEFAULT_TZ;

  let attendance = await Attendance.findOne({
    employee: employee._id,
    date: correction.date,
  });

  const created = !attendance;
  if (!attendance) {
    attendance = new Attendance({
      employee: employee._id,
      employeeId: employee.employeeId,
      employeeName: employee.name,
      mobile: employee.mobile || '',
      department: employee.department || '',
      officeLocation: office._id,
      shift: shift?._id || null,
      date: correction.date,
      dateAt: dt.dateKeyToUtcMidnight(correction.date),
    });
  }

  // When a punch already exists we move only its time and keep the original
  // selfie and GPS fix, because that evidence still describes a real punch.
  // A punch that never happened is built from scratch as a manual one.
  if (correction.requestedClockIn) {
    if (attendance.clockIn) {
      attendance.clockIn.time = correction.requestedClockIn;
      attendance.clockIn.source = 'manual';
    } else {
      attendance.clockIn = manualPunch(correction.requestedClockIn, office);
    }
  }
  if (correction.requestedClockOut) {
    if (attendance.clockOut) {
      attendance.clockOut.time = correction.requestedClockOut;
      attendance.clockOut.source = 'manual';
    } else {
      attendance.clockOut = manualPunch(correction.requestedClockOut, office);
    }
  }

  const clockInAt = attendance.clockIn?.time || null;
  const clockOutAt = attendance.clockOut?.time || null;
  const workingMinutes = attendanceService.computeWorkingMinutes(clockInAt, clockOutAt);
  const grade = clockInAt
    ? attendanceService.classifyClockIn(clockInAt, shift, timezone)
    : { status: attendance.status, lateByMinutes: 0 };

  attendance.workingMinutes = workingMinutes;
  attendance.lateByMinutes = grade.lateByMinutes;
  attendance.status = attendanceService.finalStatus({
    currentStatus: grade.status,
    workingMinutes,
    hadLate: grade.status === 'late',
  });
  attendance.isManual = true;
  attendance.createdByAdmin = attendance.createdByAdmin || adminId;
  // An administrator has looked at this day and attested the times, so the
  // record is verified even though the punches carry no automated proof.
  attendance.verificationStatus = 'verified';
  attendance.reviewedBy = adminId;
  attendance.reviewedAt = new Date();
  attendance.notes = [attendance.notes, `Corrected on request: ${correction.reason}`]
    .filter(Boolean)
    .join('; ')
    .slice(0, 500);

  await attendance.save();
  return { attendance, created };
}

const review = asyncHandler(async (req, res) => {
  const { status, reviewNote } = req.body;

  const correction = await AttendanceCorrection.findById(req.params.id);
  if (!correction) throw ApiError.notFound('That correction request does not exist.');

  if (correction.status !== 'pending') {
    throw ApiError.conflict(
      `This request has already been ${correction.status} and cannot be reviewed again.`,
      { code: 'CORRECTION_ALREADY_REVIEWED' }
    );
  }

  // Applied before the decision is saved: if the attendance record cannot be
  // written, the request stays pending rather than reading as approved with
  // nothing to show for it.
  let applied = null;
  if (status === 'approved') {
    applied = await applyCorrection(correction, req.user._id);
    correction.attendance = applied.attendance._id;
  }

  correction.status = status;
  correction.reviewedBy = req.user._id;
  correction.reviewedAt = new Date();
  correction.reviewNote = reviewNote || '';
  await correction.save();

  await audit.record({
    req,
    action: status === 'approved' ? 'correction.approve' : 'correction.reject',
    entity: 'AttendanceCorrection',
    entityId: correction._id,
    message: `${status === 'approved' ? 'Approved' : 'Rejected'} the attendance correction for ${
      correction.employeeName
    } (${correction.employeeId}) on ${correction.date}`,
    meta: applied
      ? {
          attendance: String(applied.attendance._id),
          createdNewRecord: applied.created,
          status: applied.attendance.status,
          workingMinutes: applied.attendance.workingMinutes,
        }
      : {},
  });

  res.json({
    success: true,
    data: { correction, attendance: applied?.attendance || null },
  });
});

module.exports = {
  schemas: { createSchema, reviewSchema, listSchema },
  create,
  listMine,
  list,
  review,
};
