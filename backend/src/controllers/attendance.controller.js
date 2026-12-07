'use strict';

const { z } = require('zod');
const { Attendance, Employee } = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const dt = require('../utils/datetime');
const audit = require('../services/audit.service');
const attendanceService = require('../services/attendance.service');
const storage = require('../services/storage.service');
const sockets = require('../sockets');
const aggregates = require('../db/aggregates');
const atomics = require('../db/atomics');
const { hydrateRefs } = require('../db/hydrate');
const { isAdmin } = require('../middleware/auth');

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid id');
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format');

const listSchema = z.object({
  employee: objectId.optional(),
  officeLocation: objectId.optional(),
  department: z.string().trim().max(80).optional(),
  status: z.enum(['present', 'late', 'half_day', 'absent', 'on_leave']).optional(),
  verificationStatus: z
    .enum(['verified', 'pending_review', 'failed', 'rejected'])
    .optional(),
  from: dateKey.optional(),
  to: dateKey.optional(),
  search: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

const summarySchema = z.object({
  employee: objectId.optional(),
  from: dateKey.optional(),
  to: dateKey.optional(),
});

const reviewSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(500).optional().default(''),
});

const manualSchema = z.object({
  employee: objectId,
  date: dateKey,
  clockIn: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'Use 24-hour HH:mm').optional(),
  clockOut: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'Use 24-hour HH:mm').optional(),
  status: z.enum(['present', 'late', 'half_day', 'absent', 'on_leave']).optional(),
  note: z.string().trim().max(500).default(''),
});

// ── Serialisation ────────────────────────────────────────────────────────

/**
 * Attendance photos and GPS coordinates are personal data. Employees see
 * their own; only admins see everyone's, and only admins get the raw device
 * and audit detail.
 */
function presentPunch(punch, { full }) {
  if (!punch) return null;
  const base = {
    time: punch.time,
    source: punch.source,
    location: {
      // Pre-dates the status field on older records, hence the fallback.
      status: punch.location?.status || (punch.location?.withinGeofence ? 'verified' : 'outside_geofence'),
      withinGeofence: punch.location?.withinGeofence,
      unavailableReason: punch.location?.unavailableReason || '',
      distanceMeters: punch.location?.distanceMeters,
      geofenceRadiusMeters: punch.location?.geofenceRadiusMeters,
      accuracyMeters: punch.location?.accuracyMeters ?? null,
    },
    background: punch.background
      ? {
          status: punch.background.status,
          score: punch.background.score,
          detail: punch.background.detail,
        }
      : null,
    selfieUrl: punch.selfieUrl || '',
  };

  if (!full) return base;

  return {
    ...base,
    location: {
      ...base.location,
      latitude: punch.location?.latitude,
      longitude: punch.location?.longitude,
      capturedAt: punch.location?.capturedAt,
    },
    background: punch.background
      ? {
          ...base.background,
          threshold: punch.background.threshold,
          metrics: punch.background.metrics,
          reference: punch.background.reference,
          imageUrl: punch.background.imageUrl || '',
        }
      : null,
    qrCodeHandle: punch.qrCodeHandle || '',
    device: punch.device || {},
  };
}

function presentAttendance(doc, { full = false } = {}) {
  return {
    id: doc._id,
    employee: doc.employee,
    employeeId: doc.employeeId,
    employeeName: doc.employeeName,
    department: doc.department,
    date: doc.date,
    dateAt: doc.dateAt,
    status: doc.status,
    verificationStatus: doc.verificationStatus,
    workingMinutes: doc.workingMinutes,
    workingHoursLabel: dt.formatDuration(doc.workingMinutes),
    lateByMinutes: doc.lateByMinutes,
    clockIn: presentPunch(doc.clockIn, { full }),
    clockOut: presentPunch(doc.clockOut, { full }),
    isManual: doc.isManual,
    isTestRecord: Boolean(doc.isTestRecord),
    notes: doc.notes || '',
    reviewNote: doc.reviewNote || '',
    reviewedAt: doc.reviewedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Escape user input before it reaches a RegExp. */
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Resolve which employee a request is allowed to read. */
function scopeEmployee(req, requested) {
  if (isAdmin(req.user)) return requested || null;

  const own = req.user.employee?._id;
  if (!own) {
    throw ApiError.forbidden(
      'Your login is not linked to an employee record, so there is no attendance to show.',
      { code: 'NO_EMPLOYEE_RECORD' }
    );
  }
  if (requested && String(requested) !== String(own)) {
    throw ApiError.forbidden('You can only view your own attendance.', {
      code: 'NOT_OWN_RECORD',
    });
  }
  return own;
}

// ── Reads ────────────────────────────────────────────────────────────────

/** GET /api/attendance — admin list / employee's own list. */
const list = asyncHandler(async (req, res) => {
  const q = req.query;
  const filter = {};

  const employeeScope = scopeEmployee(req, q.employee);
  if (employeeScope) filter.employee = employeeScope;

  if (q.officeLocation) filter.officeLocation = q.officeLocation;
  if (q.department) filter.department = q.department;
  if (q.status) filter.status = q.status;
  if (q.verificationStatus) filter.verificationStatus = q.verificationStatus;
  if (q.from || q.to) {
    filter.date = {};
    if (q.from) filter.date.$gte = q.from;
    if (q.to) filter.date.$lte = q.to;
  }
  if (q.search) {
    const re = new RegExp(escapeRe(q.search), 'i');
    filter.$or = [{ employeeName: re }, { employeeId: re }, { department: re }];
  }

  const full = isAdmin(req.user);

  const [docs, total] = await Promise.all([
    Attendance.find(filter)
      .sort({ dateAt: -1, employeeId: 1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    Attendance.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data: docs.map((d) => presentAttendance(d, { full })),
    meta: {
      page: q.page,
      limit: q.limit,
      total,
      pages: Math.ceil(total / q.limit) || 1,
    },
  });
});

/** GET /api/attendance/:id — full detail, including photos. */
const getOne = asyncHandler(async (req, res) => {
  const doc = await Attendance.findById(req.params.id)
    .populate('officeLocation', 'name address latitude longitude geofenceRadiusMeters')
    .populate('shift', 'name startTime endTime graceMinutes')
    .populate('reviewedBy', 'name email')
    .lean();

  if (!doc) throw ApiError.notFound('Attendance record not found.');

  // The matched reference lives inside the clockIn/clockOut sub-document, so
  // it is resolved explicitly rather than by the query layer.
  await hydrateRefs(
    doc,
    'BackgroundReference',
    ['clockIn.background.reference', 'clockOut.background.reference'],
    ['name', 'imageUrl']
  );

  // An employee may only open their own record.
  if (!isAdmin(req.user)) {
    const own = req.user.employee?._id;
    if (!own || String(doc.employee) !== String(own)) {
      throw ApiError.forbidden('You can only view your own attendance.', {
        code: 'NOT_OWN_RECORD',
      });
    }
  }

  const data = presentAttendance(doc, { full: true });
  data.office = doc.officeLocation;
  data.shift = doc.shift;
  data.reviewedBy = doc.reviewedBy || null;
  res.json({ success: true, data });
});

/** GET /api/attendance/today — the employee's own day, for the Clock In card. */
const today = asyncHandler(async (req, res) => {
  const employeeId = scopeEmployee(req, req.query.employee);
  if (!employeeId) {
    throw ApiError.badRequest('Specify which employee to look up.', {
      code: 'EMPLOYEE_REQUIRED',
    });
  }

  const employee = await Employee.findById(employeeId)
    .populate('officeLocation', 'name timezone geofenceRadiusMeters')
    .lean();
  if (!employee) throw ApiError.notFound('Employee not found.');

  const timezone = employee.officeLocation?.timezone || dt.DEFAULT_TZ;
  const todayKey = dt.dateKey(new Date(), timezone);
  const doc = await Attendance.findOne({ employee: employeeId, date: todayKey }).lean();

  const shift = await attendanceService.resolveShift(employee);

  // Live working time for an open day, so the dashboard ticks up rather than
  // showing 0h until clock-out.
  let liveMinutes = doc?.workingMinutes || 0;
  if (doc?.clockIn && !doc?.clockOut) {
    liveMinutes = attendanceService.computeWorkingMinutes(doc.clockIn.time, new Date());
  }

  res.json({
    success: true,
    data: {
      date: todayKey,
      timezone,
      attendance: doc ? presentAttendance(doc, { full: true }) : null,
      hasClockIn: Boolean(doc?.clockIn),
      hasClockOut: Boolean(doc?.clockOut),
      workingMinutes: liveMinutes,
      workingHoursLabel: dt.formatDuration(liveMinutes),
      clockInTime: dt.formatTime(doc?.clockIn?.time, timezone),
      clockOutTime: dt.formatTime(doc?.clockOut?.time, timezone),
      shift: shift
        ? {
            name: shift.name,
            startTime: shift.startTime,
            endTime: shift.endTime,
            graceMinutes: shift.graceMinutes,
          }
        : null,
      // What the employee should do next, so the UI doesn't have to guess.
      nextAction: !doc?.clockIn ? 'clock_in' : !doc?.clockOut ? 'clock_out' : 'complete',
    },
  });
});

/** GET /api/attendance/summary — month or custom range statistics. */
const summary = asyncHandler(async (req, res) => {
  const employeeId = scopeEmployee(req, req.query.employee);
  if (!employeeId) {
    throw ApiError.badRequest('Specify which employee to summarise.', {
      code: 'EMPLOYEE_REQUIRED',
    });
  }

  const employee = await Employee.findById(employeeId)
    .populate('officeLocation', 'timezone')
    .lean();
  if (!employee) throw ApiError.notFound('Employee not found.');

  const timezone = employee.officeLocation?.timezone || dt.DEFAULT_TZ;
  const bounds = dt.monthBounds(new Date(), timezone);
  const fromKey = req.query.from || bounds.start;
  const toKey = req.query.to || bounds.end;

  if (fromKey > toKey) {
    throw ApiError.badRequest('The start date cannot be after the end date.', {
      code: 'INVALID_RANGE',
    });
  }

  const shift = await attendanceService.resolveShift(employee);
  const stats = await attendanceService.summarise({
    employeeId,
    employee,
    fromKey,
    toKey,
    shift,
  });

  res.json({ success: true, data: stats });
});

/**
 * GET /api/attendance/history — day-by-day calendar for a month, including
 * the days with no record so the UI can render absences and holidays.
 */
const history = asyncHandler(async (req, res) => {
  const employeeId = scopeEmployee(req, req.query.employee);
  if (!employeeId) {
    throw ApiError.badRequest('Specify which employee to look up.', {
      code: 'EMPLOYEE_REQUIRED',
    });
  }

  const employee = await Employee.findById(employeeId)
    .populate('officeLocation', 'timezone')
    .lean();
  if (!employee) throw ApiError.notFound('Employee not found.');

  const timezone = employee.officeLocation?.timezone || dt.DEFAULT_TZ;
  const bounds = dt.monthBounds(new Date(), timezone);
  const fromKey = req.query.from || bounds.start;
  const toKey = req.query.to || bounds.end;

  const docs = await Attendance.find({
    employee: employeeId,
    date: { $gte: fromKey, $lte: toKey },
  })
    .sort({ date: 1 })
    .lean();

  const byDate = new Map(docs.map((d) => [d.date, d]));
  const shift = await attendanceService.resolveShift(employee);
  const workingDays = shift?.workingDays?.length ? shift.workingDays : [1, 2, 3, 4, 5];
  const todayKey = dt.dateKey(new Date(), timezone);
  // scopeEmployee above has already established that the caller is either an
  // admin or the subject, so full detail is appropriate either way.
  const full = true;

  const days = dt.dateKeyRange(fromKey, toKey).map((key) => {
    const rec = byDate.get(key);
    const isWorkingDay = workingDays.includes(dt.dayOfWeek(key));
    return {
      date: key,
      dayOfWeek: dt.dayOfWeek(key),
      isWorkingDay,
      isFuture: key > todayKey,
      attendance: rec ? presentAttendance(rec, { full }) : null,
      // Derived label so every cell has something to show.
      display: rec
        ? rec.status
        : key > todayKey
        ? 'upcoming'
        : isWorkingDay
        ? 'absent'
        : 'weekly_off',
    };
  });

  res.json({ success: true, data: { from: fromKey, to: toKey, days } });
});

// ── Admin actions ────────────────────────────────────────────────────────

/**
 * GET /api/attendance/pending — the approval queue.
 *
 * Includes `failed` as well as `pending_review`. A failed background check
 * still recorded the punch, and if it never surfaced here nobody would ever
 * adjudicate it — an employee working in a freshly rearranged office would
 * silently lose the day. `verified` and `rejected` are the two decided
 * states, so only those leave the queue.
 */
const pendingReview = asyncHandler(async (req, res) => {
  const page = Number(req.query.page) || 1;
  const limit = Math.min(100, Number(req.query.limit) || 25);

  const filter = { verificationStatus: { $in: ['pending_review', 'failed'] } };
  const [docs, total] = await Promise.all([
    Attendance.find(filter)
      .sort({ dateAt: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Attendance.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data: docs.map((d) => presentAttendance(d, { full: true })),
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  });
});

/** POST /api/attendance/:id/review — approve or reject a flagged punch. */
const review = asyncHandler(async (req, res) => {
  const { decision, note } = req.body;

  const doc = await Attendance.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Attendance record not found.');

  if (doc.verificationStatus === 'verified' && decision === 'approve') {
    throw ApiError.conflict('This attendance record is already verified.', {
      code: 'ALREADY_VERIFIED',
    });
  }

  doc.verificationStatus = decision === 'approve' ? 'verified' : 'rejected';
  doc.reviewedBy = req.user._id;
  doc.reviewedAt = new Date();
  doc.reviewNote = note;

  // A rejected punch must not count towards attendance, but the record and
  // its photos are kept so the decision stays auditable.
  if (decision === 'reject') doc.status = 'absent';

  await doc.save();

  await audit.record({
    req,
    action: `attendance.${decision}`,
    entity: 'Attendance',
    entityId: doc._id,
    message: `${decision === 'approve' ? 'Approved' : 'Rejected'} ${doc.employeeName} (${
      doc.employeeId
    }) for ${doc.date}`,
    meta: { note },
  });

  sockets.broadcastAttendance('attendance:reviewed', doc);

  res.json({ success: true, data: presentAttendance(doc.toObject(), { full: true }) });
});

/**
 * POST /api/attendance/manual — admin-entered attendance.
 *
 * A manual punch is admin-attested rather than device-verified: there is no
 * selfie, no GPS fix and no background check. We still have to satisfy the
 * punch schema's required `location`, so we record the office's own
 * coordinates with distance 0 and mark the punch source as 'manual' — that
 * flag is what tells a reader not to treat it as evidence of presence.
 */
const manualEntry = asyncHandler(async (req, res) => {
  const { employee: employeeId, date, clockIn, clockOut, status, note } = req.body;

  if (!clockIn && !clockOut && !status) {
    throw ApiError.badRequest(
      'Provide a clock-in time, a clock-out time, or a status to record.',
      { code: 'NOTHING_TO_RECORD' }
    );
  }

  const employee = await Employee.findById(employeeId)
    .populate('officeLocation', 'name latitude longitude geofenceRadiusMeters timezone')
    .lean();
  if (!employee) throw ApiError.notFound('Employee not found.');
  if (!employee.officeLocation) {
    throw ApiError.badRequest('This employee has no office location assigned.', {
      code: 'NO_OFFICE',
    });
  }

  const office = employee.officeLocation;
  const timezone = office.timezone || dt.DEFAULT_TZ;

  if (!dt.isValidDateKey(date)) {
    throw ApiError.badRequest('That is not a valid calendar date.', { code: 'INVALID_DATE' });
  }
  if (date > dt.dateKey(new Date(), timezone)) {
    throw ApiError.badRequest('You cannot record attendance for a future date.', {
      code: 'FUTURE_DATE',
    });
  }

  const manualLocation = {
    latitude: office.latitude,
    longitude: office.longitude,
    accuracyMeters: null,
    distanceMeters: 0,
    status: 'verified',
    withinGeofence: true,
    geofenceRadiusMeters: office.geofenceRadiusMeters,
    capturedAt: new Date(),
  };

  // Build the punch timestamps from HH:mm on the given calendar date.
  const atTime = (hhmm) => {
    const minutes = dt.parseHHmm(hhmm);
    return new Date(dt.dateKeyToUtcMidnight(date).getTime() + minutes * 60000);
  };

  const shift = await attendanceService.resolveShift(employee);
  const existing = await Attendance.findOne({ employee: employeeId, date });

  const update = {
    isManual: true,
    createdByAdmin: req.user._id,
    notes: note,
    verificationStatus: 'verified',
    reviewedBy: req.user._id,
    reviewedAt: new Date(),
  };

  const inAt = clockIn ? atTime(clockIn) : existing?.clockIn?.time || null;
  const outAt = clockOut ? atTime(clockOut) : existing?.clockOut?.time || null;

  if (outAt && inAt && outAt < inAt) {
    throw ApiError.badRequest('The clock-out time cannot be before the clock-in time.', {
      code: 'INVALID_TIMES',
    });
  }

  if (clockIn) {
    update.clockIn = {
      time: inAt,
      location: manualLocation,
      source: 'manual',
      device: { userAgent: 'admin-manual-entry', ip: audit.clientIp(req) },
    };
  }
  if (clockOut) {
    update.clockOut = {
      time: outAt,
      location: manualLocation,
      source: 'manual',
      device: { userAgent: 'admin-manual-entry', ip: audit.clientIp(req) },
    };
  }

  const workingMinutes = attendanceService.computeWorkingMinutes(inAt, outAt);
  update.workingMinutes = workingMinutes;

  if (status) {
    update.status = status;
    update.lateByMinutes = status === 'late' ? existing?.lateByMinutes || 0 : 0;
  } else if (inAt) {
    const grade = attendanceService.classifyClockIn(inAt, shift, timezone);
    update.lateByMinutes = grade.lateByMinutes;
    update.status = outAt
      ? attendanceService.finalStatus({
          currentStatus: grade.status,
          workingMinutes,
          hadLate: grade.status === 'late',
        })
      : grade.status;
  }

  const doc = await atomics.manualUpsert({
    employee,
    office,
    shift,
    dateKey: date,
    dateAt: dt.dateKeyToUtcMidnight(date),
    update,
  });


  await audit.record({
    req,
    action: existing ? 'attendance.manual_update' : 'attendance.manual_create',
    entity: 'Attendance',
    entityId: doc._id,
    message: `Manual attendance for ${employee.name} (${employee.employeeId}) on ${date}`,
    meta: { clockIn, clockOut, status, note },
  });

  sockets.broadcastAttendance('attendance:updated', doc);

  res.status(existing ? 200 : 201).json({
    success: true,
    data: presentAttendance(doc.toObject(), { full: true }),
  });
});

/** DELETE /api/attendance/:id — super admin only, fully audited. */
const remove = asyncHandler(async (req, res) => {
  const doc = await Attendance.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Attendance record not found.');

  // Snapshot the record into the audit log before it disappears, so a
  // deletion is never an untraceable gap in the attendance history.
  await audit.record({
    req,
    action: 'attendance.delete',
    entity: 'Attendance',
    entityId: doc._id,
    message: `Deleted attendance for ${doc.employeeName} (${doc.employeeId}) on ${doc.date}`,
    meta: {
      snapshot: {
        date: doc.date,
        status: doc.status,
        verificationStatus: doc.verificationStatus,
        clockInAt: doc.clockIn?.time || null,
        clockOutAt: doc.clockOut?.time || null,
        workingMinutes: doc.workingMinutes,
      },
    },
  });

  // Remove the stored photos too — keeping orphaned selfies of a deleted
  // record would be retaining personal data with no purpose.
  for (const key of [doc.clockIn?.selfieStorageKey, doc.clockIn?.background?.storageKey, doc.clockOut?.selfieStorageKey, doc.clockOut?.background?.storageKey]) {
    if (key) await storage.remove(key).catch(() => {});
  }

  await doc.deleteOne();
  res.json({ success: true, data: { message: 'Attendance record deleted.' } });
});

/**
 * Shared report builder. Extracted so the CSV route can reuse the exact same
 * aggregation rather than re-implementing it (or calling the HTTP handler with
 * a fake response object, which swallowed errors).
 */
async function buildReport(req) {
  const bounds = dt.monthBounds(new Date());
  const fromKey = req.query.from || bounds.start;
  const toKey = req.query.to || bounds.end;

  if (!dt.isValidDateKey(fromKey) || !dt.isValidDateKey(toKey)) {
    throw ApiError.badRequest('Provide valid from and to dates in YYYY-MM-DD format.', {
      code: 'INVALID_RANGE',
    });
  }
  if (fromKey > toKey) {
    throw ApiError.badRequest('The start date cannot be after the end date.', {
      code: 'INVALID_RANGE',
    });
  }

  const rows = await aggregates.attendanceReport({
    from: fromKey,
    to: toKey,
    officeLocation: req.query.officeLocation || null,
    department: req.query.department || null,
  });

  const dayCount = dt.dateKeyRange(fromKey, toKey).length;

  return {
    from: fromKey,
    to: toKey,
    calendarDays: dayCount,
    rows: rows.map((r) => ({
      employee: r._id,
      employeeId: r.employeeId,
      employeeName: r.employeeName,
      department: r.department,
      presentDays: r.presentDays,
      halfDays: r.halfDays,
      lateArrivals: r.lateArrivals,
      leaveDays: r.leaveDays,
      absentDays: r.absentDays,
      pendingReview: r.pendingReview,
      totalWorkingMinutes: r.totalWorkingMinutes,
      totalWorkingHours: Math.round((r.totalWorkingMinutes / 60) * 10) / 10,
      averageWorkingMinutes:
        r.recordedDays > 0 ? Math.round(r.totalWorkingMinutes / r.recordedDays) : 0,
    })),
    totals: {
      employees: rows.length,
      presentDays: rows.reduce((s, r) => s + r.presentDays, 0),
      absentDays: rows.reduce((s, r) => s + r.absentDays, 0),
      lateArrivals: rows.reduce((s, r) => s + r.lateArrivals, 0),
      totalWorkingHours:
        Math.round((rows.reduce((s, r) => s + r.totalWorkingMinutes, 0) / 60) * 10) / 10,
    },
  };
}

/** GET /api/attendance/report — aggregated report for the admin Reports page. */
const report = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await buildReport(req) });
});

/** GET /api/attendance/report.csv — same data, downloadable. */
const reportCsv = asyncHandler(async (req, res) => {
  const data = await buildReport(req);

  const header = [
    'Employee ID',
    'Name',
    'Department',
    'Present Days',
    'Half Days',
    'Late Arrivals',
    'Leave Days',
    'Absent Days',
    'Pending Review',
    'Total Hours',
  ];

  // Prefix any value that a spreadsheet would read as a formula, so an
  // employee name like "=cmd" cannot become a CSV-injection payload.
  const cell = (v) => {
    const s = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };

  const lines = [header.map(cell).join(',')];
  for (const r of data.rows) {
    lines.push(
      [
        r.employeeId,
        r.employeeName,
        r.department,
        r.presentDays,
        r.halfDays,
        r.lateArrivals,
        r.leaveDays,
        r.absentDays,
        r.pendingReview,
        r.totalWorkingHours,
      ]
        .map(cell)
        .join(',')
    );
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="attendance-${data.from}-to-${data.to}.csv"`
  );
  res.send(`﻿${lines.join('\r\n')}`);
});

module.exports = {
  schemas: { listSchema, summarySchema, reviewSchema, manualSchema },
  list,
  getOne,
  today,
  summary,
  history,
  pendingReview,
  review,
  manualEntry,
  remove,
  report,
  reportCsv,
  presentAttendance,
};
