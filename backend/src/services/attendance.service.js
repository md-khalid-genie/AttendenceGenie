'use strict';

const config = require('../config/env');
const { Attendance, Shift, Holiday, LeaveRequest } = require('../models');
const dt = require('../utils/datetime');

/**
 * Classify a clock-in against the employee's shift.
 * Returns 'present' or 'late', plus how many minutes late.
 */
function classifyClockIn(clockInAt, shift, timezone = dt.DEFAULT_TZ) {
  if (!shift) return { status: 'present', lateByMinutes: 0 };

  const shiftStart = dt.parseHHmm(shift.startTime);
  if (shiftStart == null) return { status: 'present', lateByMinutes: 0 };

  const actual = dt.minutesSinceMidnight(clockInAt, timezone);
  const grace = Number(shift.graceMinutes ?? 0);
  const lateBy = actual - (shiftStart + grace);

  if (lateBy <= 0) return { status: 'present', lateByMinutes: 0 };
  return { status: 'late', lateByMinutes: lateBy };
}

/**
 * Minutes worked between two punches. Handles a shift that crosses midnight —
 * a clock-out "before" the clock-in by wall-clock is the next calendar day.
 */
function computeWorkingMinutes(clockInAt, clockOutAt) {
  if (!clockInAt || !clockOutAt) return 0;
  let ms = new Date(clockOutAt).getTime() - new Date(clockInAt).getTime();
  if (ms < 0) ms += 24 * 60 * 60 * 1000;
  // Nothing plausible exceeds 18 hours; clamp rather than store nonsense.
  return Math.min(18 * 60, Math.max(0, Math.round(ms / 60000)));
}

/**
 * Re-grade a day once both punches exist. A short day becomes a half day;
 * lateness is preserved because it describes the arrival, not the duration.
 */
function finalStatus({ currentStatus, workingMinutes, hadLate }) {
  if (currentStatus === 'on_leave' || currentStatus === 'absent') return currentStatus;
  if (workingMinutes > 0 && workingMinutes < config.attendance.halfDayMinutes) {
    return 'half_day';
  }
  return hadLate ? 'late' : 'present';
}

/**
 * The shift that governs an employee: their own, else the configured default.
 *
 * `employee.shift` may be an ObjectId or an already-populated document. Note
 * that a Mongoose ObjectId has an `_id` getter returning itself, so checking
 * for `_id` does NOT distinguish the two — we look for a field only a real
 * shift document has.
 */
async function resolveShift(employee) {
  const ref = employee?.shift;
  if (ref) {
    if (ref.startTime) return ref;
    const own = await Shift.findById(ref).lean();
    if (own) return own;
  }
  return Shift.findOne({ isDefault: true, isActive: true }).lean();
}

/**
 * Which punch should this submission be?
 * Honours the QR's declared purpose, then falls back to the day's state.
 *
 * @returns {{action:'clock_in'|'clock_out', reason:string}}
 * @throws {Error & {status:number, code:string}} when neither punch applies
 */
function resolveAction({ qrPurpose, attendance, requested }) {
  const hasIn = Boolean(attendance?.clockIn);
  const hasOut = Boolean(attendance?.clockOut);

  const reject = (message, code) => {
    const err = new Error(message);
    err.status = 409;
    err.code = code;
    throw err;
  };

  if (qrPurpose === 'clock_in') {
    if (hasIn) {
      reject(
        'You have already clocked in today. Use a clock-out QR code to end your day.',
        'ALREADY_CLOCKED_IN'
      );
    }
    return { action: 'clock_in', reason: 'qr_purpose' };
  }

  if (qrPurpose === 'clock_out') {
    if (!hasIn) {
      reject(
        'You have not clocked in today, so there is nothing to clock out from.',
        'NOT_CLOCKED_IN'
      );
    }
    if (hasOut) {
      reject('You have already clocked out today.', 'ALREADY_CLOCKED_OUT');
    }
    return { action: 'clock_out', reason: 'qr_purpose' };
  }

  // purpose === 'both' — infer from the day's state.
  if (!hasIn) {
    if (requested === 'clock_out') {
      reject(
        'You have not clocked in today, so there is nothing to clock out from.',
        'NOT_CLOCKED_IN'
      );
    }
    return { action: 'clock_in', reason: 'inferred' };
  }
  if (!hasOut) return { action: 'clock_out', reason: 'inferred' };

  return reject(
    'Your attendance for today is already complete — both clock-in and clock-out are recorded.',
    'DAY_COMPLETE'
  );
}

/**
 * Overall verification verdict for a punch.
 *
 * Location is a hard gate: outside the geofence, nothing is recorded at all
 * (the caller rejects before reaching here). Background similarity is a soft
 * gate: a weak match marks the punch for human review rather than discarding
 * a legitimate employee's day.
 */
function verdictFor(backgroundStatus) {
  if (backgroundStatus === 'verified' || backgroundStatus === 'skipped') return 'verified';
  if (backgroundStatus === 'pending_review') return 'pending_review';
  return 'failed';
}

/**
 * Promote or demote the record-level verification status when a second punch
 * arrives. A day is only 'verified' if every punch in it was.
 */
function mergeVerification(existing, incoming) {
  const rank = { verified: 0, pending_review: 1, failed: 2, rejected: 3 };
  return (rank[incoming] ?? 0) > (rank[existing] ?? 0) ? incoming : existing;
}

/** Is this date a non-working day for the employee (weekend or holiday)? */
async function dayContext(dateKeyStr, shift, officeLocationId) {
  const dow = dt.dayOfWeek(dateKeyStr);
  const workingDays = shift?.workingDays?.length ? shift.workingDays : [1, 2, 3, 4, 5];
  const holiday = await Holiday.findOne({
    date: dateKeyStr,
    $or: [{ officeLocation: officeLocationId }, { officeLocation: null }],
  }).lean();

  return {
    isWeeklyOff: !workingDays.includes(dow),
    holiday: holiday || null,
  };
}

/**
 * Aggregate attendance statistics for one employee over a date-key range.
 * Working days are derived from the shift's working-day mask minus holidays,
 * so the percentage is honest rather than "present / days elapsed".
 */
async function summarise({ employeeId, employee, fromKey, toKey, shift }) {
  const records = await Attendance.find({
    employee: employeeId,
    date: { $gte: fromKey, $lte: toKey },
  })
    .select('date status workingMinutes lateByMinutes verificationStatus clockIn clockOut')
    .lean();

  const byDate = new Map(records.map((r) => [r.date, r]));
  const allDays = dt.dateKeyRange(fromKey, toKey);
  const workingDayMask = shift?.workingDays?.length ? shift.workingDays : [1, 2, 3, 4, 5];

  const holidays = await Holiday.find({
    date: { $gte: fromKey, $lte: toKey },
    $or: [
      { officeLocation: employee?.officeLocation || null },
      { officeLocation: null },
    ],
  })
    .select('date name')
    .lean();
  const holidayKeys = new Set(holidays.map((h) => h.date));

  const approvedLeaves = await LeaveRequest.find({
    employee: employeeId,
    status: 'approved',
    fromDate: { $lte: dt.dateKeyToUtcMidnight(toKey) },
    toDate: { $gte: dt.dateKeyToUtcMidnight(fromKey) },
  })
    .select('fromDate toDate')
    .lean();

  const leaveKeys = new Set();
  for (const lv of approvedLeaves) {
    for (const k of dt.dateKeyRange(
      dt.dateKey(lv.fromDate, 'UTC'),
      dt.dateKey(lv.toDate, 'UTC')
    )) {
      leaveKeys.add(k);
    }
  }

  const todayKey = dt.dateKey(new Date(), employee?.timezone || dt.DEFAULT_TZ);

  let present = 0;
  let late = 0;
  let halfDay = 0;
  let absent = 0;
  let onLeave = 0;
  let scheduled = 0;
  let totalMinutes = 0;
  let pendingReview = 0;

  for (const key of allDays) {
    const rec = byDate.get(key);
    const isWorkingDay =
      workingDayMask.includes(dt.dayOfWeek(key)) && !holidayKeys.has(key);

    if (isWorkingDay && key <= todayKey) scheduled += 1;

    if (rec) {
      totalMinutes += rec.workingMinutes || 0;
      if (rec.verificationStatus === 'pending_review') pendingReview += 1;
      if (rec.status === 'late') {
        late += 1;
        present += 1;
      } else if (rec.status === 'half_day') {
        halfDay += 1;
      } else if (rec.status === 'present') {
        present += 1;
      } else if (rec.status === 'on_leave') {
        onLeave += 1;
      } else if (rec.status === 'absent') {
        absent += 1;
      }
    } else if (leaveKeys.has(key)) {
      onLeave += 1;
    } else if (isWorkingDay && key < todayKey) {
      // Past working day with no record and no leave: absent.
      absent += 1;
    }
  }

  // Half days count as half towards attendance.
  const credited = present + halfDay * 0.5;
  const percentage = scheduled > 0 ? Math.round((credited / scheduled) * 1000) / 10 : 0;

  return {
    from: fromKey,
    to: toKey,
    scheduledDays: scheduled,
    presentDays: present,
    lateArrivals: late,
    halfDays: halfDay,
    absentDays: absent,
    leaveDays: onLeave,
    holidays: holidays.length,
    pendingReview,
    totalWorkingMinutes: totalMinutes,
    totalWorkingHours: Math.round((totalMinutes / 60) * 10) / 10,
    averageWorkingMinutes:
      present + halfDay > 0 ? Math.round(totalMinutes / (present + halfDay)) : 0,
    attendancePercentage: Math.min(100, percentage),
  };
}

module.exports = {
  classifyClockIn,
  computeWorkingMinutes,
  finalStatus,
  resolveShift,
  resolveAction,
  verdictFor,
  mergeVerification,
  dayContext,
  summarise,
};
