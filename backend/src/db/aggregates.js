'use strict';

/**
 * The five aggregations the dashboards and reports need.
 *
 * These exist as functions rather than `Model.aggregate(...)` calls because a
 * Mongo pipeline and a SQL query have no common form. Each question is asked
 * once here and answered by a stored procedure in
 * supabase/migrations/002_functions.sql, which is where the actual grouping
 * lives — it belongs next to the data, not in JavaScript.
 *
 * Every function returns the exact shape the controllers already consumed
 * under MongoDB, so nothing downstream changed in the migration.
 */

async function rpc(fn, args) {
  const { supabase, unwrap } = require('./supabase/client');
  return unwrap(await supabase().rpc(fn, args), fn) || [];
}

/** Totals for the month strip on the admin overview. */
async function monthTotals({ from, to }) {
  const rows = await rpc('attendance_report', { p_from: from, p_to: to });
  return rows.reduce(
    (acc, r) => ({
      totalWorkingMinutes: acc.totalWorkingMinutes + Number(r.total_working_minutes || 0),
      records: acc.records + Number(r.recorded_days || 0),
      late: acc.late + Number(r.late_arrivals || 0),
    }),
    { totalWorkingMinutes: 0, records: 0, late: 0 }
  );
}

/** Per-day counts for the seven-day trend chart. Keyed by date. */
async function trendByDate(dates) {
  const rows = await rpc('attendance_trend', { p_dates: dates });
  return new Map(
    rows.map((r) => [
      r.date,
      { present: Number(r.present), late: Number(r.late), halfDay: Number(r.half_day) },
    ])
  );
}

/** Today's attendance split by department, highest first. */
async function byDepartment(dateKey) {
  const rows = await rpc('attendance_by_department', { p_date: dateKey });
  return rows.map((r) => ({
    department: r.department,
    present: Number(r.present),
    total: Number(r.total),
  }));
}

/** The per-employee report behind Reports and the CSV export. */
async function attendanceReport({ from, to, officeLocation = null, department = null }) {
  const rows = await rpc('attendance_report', {
    p_from: from,
    p_to: to,
    p_office: officeLocation,
    p_department: department,
  });
  return rows.map((r) => ({
    _id: r.employee_id,
    employeeId: r.employee_code,
    employeeName: r.employee_name,
    department: r.department,
    presentDays: Number(r.present_days),
    halfDays: Number(r.half_days),
    lateArrivals: Number(r.late_arrivals),
    leaveDays: Number(r.leave_days),
    absentDays: Number(r.absent_days),
    pendingReview: Number(r.pending_review),
    totalWorkingMinutes: Number(r.total_working_minutes),
    recordedDays: Number(r.recorded_days),
  }));
}

/**
 * Active employee counts grouped by department, office or shift.
 * Returns a Map so callers can look up by key without scanning.
 */
async function employeeCounts(group) {
  const rows = await rpc('employee_counts', { p_group: group });
  return new Map(rows.map((r) => [r.key, Number(r.count)]));
}

module.exports = {
  monthTotals,
  trendByDate,
  byDepartment,
  attendanceReport,
  employeeCounts,
};
