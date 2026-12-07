'use strict';

/**
 * The operations whose correctness depends on being a single statement.
 *
 * Each of these closes a race the system was deliberately built to close: a
 * replayed verification session, or two concurrent submissions producing two
 * attendance rows for one day. MongoDB closed them with `findOneAndUpdate`
 * plus a unique index; Postgres closes them with a plpgsql function in
 * supabase/migrations/002_functions.sql — `insert ... on conflict do update
 * ... where <column> is null`, which is atomic in a single statement.
 *
 * What none of these must ever become is a read-then-write pair in
 * JavaScript. That would pass every test and then fail under exactly the
 * concurrency it exists to handle.
 */

const { newObjectId: newId } = require('./objectId');

async function rpc(fn, args) {
  const { supabase, unwrap } = require('./supabase/client');
  return unwrap(await supabase().rpc(fn, args), fn);
}

/**
 * An Attendance document from the row a procedure returned.
 *
 * No rows means the guard refused the write — a day that already has a punch,
 * or one already closed — which is how every caller detects a duplicate.
 */
function toAttendance(rows) {
  if (!rows || !rows.length) return null;
  const { makeDocument } = require('./supabase/document');
  return makeDocument('Attendance', rows[0]);
}

/** Claim a verification session. True for exactly one caller, ever. */
async function consumeOtpSession(otpId) {
  return Boolean(await rpc('consume_otp_session', { p_id: String(otpId) }));
}

/** Hand a session back when the write that followed it failed. */
async function releaseOtpSession(otpId) {
  await rpc('release_otp_session', { p_id: String(otpId) });
}

/**
 * Record a clock-in. Returns the attendance record, or null when the day
 * already has one — which is how the caller detects a duplicate punch.
 */
async function clockIn({ employee, office, shift, dateKey, dateAt, punch, status,
                         verificationStatus, lateByMinutes, isTestRecord, notes }) {
  const rows = await rpc('attendance_clock_in', {
    p: {
      id: newId(),
      employee_id: String(employee._id),
      employee_code: employee.employeeId,
      employee_name: employee.name,
      mobile: employee.mobile || '',
      department: employee.department || '',
      office_location_id: String(office._id),
      shift_id: shift ? String(shift._id) : '',
      date: dateKey,
      date_at: dateAt.toISOString(),
      clock_in: punch,
      status,
      verification_status: verificationStatus,
      late_by_minutes: lateByMinutes,
      is_test_record: Boolean(isTestRecord),
      notes: notes || '',
    },
  });
  return toAttendance(rows);
}

/**
 * Record a clock-out against an open day. Returns null when the day is
 * already closed, so a double submit changes nothing.
 */
async function clockOut({ attendanceId, punch, workingMinutes, status,
                          verificationStatus, isTestRecord }) {
  const rows = await rpc('attendance_clock_out', {
    p: {
      id: String(attendanceId),
      clock_out: punch,
      working_minutes: workingMinutes,
      status,
      verification_status: verificationStatus,
      is_test_record: Boolean(isTestRecord),
    },
  });
  return toAttendance(rows);
}

/** Count a scan and append who used the code. */
async function recordQrUsage(qrId, usage) {
  await rpc('record_qr_usage', {
    p_id: String(qrId),
    usage: {
      employee: String(usage.employee),
      attendance: String(usage.attendance),
      action: usage.action,
      at: usage.at instanceof Date ? usage.at.toISOString() : usage.at,
      ip: usage.ip || '',
    },
  });
}

/**
 * Mark approved leave days as on-leave, never overwriting a real punch.
 * Returns how many days were newly created.
 */
async function markLeaveDays(rows) {
  if (!rows.length) return 0;

  return Number(
    await rpc('mark_leave_days', {
      rows: rows.map((r) => ({
        id: newId(),
        employee_id: String(r.employee),
        employee_code: r.employeeId,
        employee_name: r.employeeName,
        mobile: r.mobile || '',
        department: r.department || '',
        office_location_id: String(r.officeLocation),
        shift_id: r.shift ? String(r.shift) : '',
        date: r.date,
        date_at: r.dateAt.toISOString(),
      })),
    })
  );
}

/**
 * Admin manual entry. Unlike clockIn this deliberately has no guard: an admin
 * editing a day is meant to overwrite it. Only the keys actually supplied are
 * written, so setting a status alone does not blank an existing punch.
 */
async function manualUpsert({ employee, office, shift, dateKey, dateAt, update }) {
  const { toColumn } = require('./supabase/schema');
  const upd = {};
  for (const [k, v] of Object.entries(update)) {
    upd[toColumn('Attendance', k)] = v instanceof Date ? v.toISOString() : v;
  }

  const rows = await rpc('attendance_manual_upsert', {
    ins: {
      id: newId(),
      employee_id: String(employee._id),
      employee_code: employee.employeeId,
      employee_name: employee.name,
      mobile: employee.mobile || '',
      department: employee.department || '',
      office_location_id: String(office._id),
      shift_id: shift ? String(shift._id) : '',
      date: dateKey,
      date_at: dateAt.toISOString(),
    },
    upd,
  });
  return toAttendance(rows);
}

module.exports = {
  consumeOtpSession,
  releaseOtpSession,
  clockIn,
  clockOut,
  recordQrUsage,
  markLeaveDays,
  manualUpsert,
};
