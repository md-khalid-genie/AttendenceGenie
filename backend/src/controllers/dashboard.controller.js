'use strict';

const {
  Employee,
  Attendance,
  QrCode,
  LeaveRequest,
  AttendanceCorrection,
  Holiday,
  OfficeLocation,
  OnboardingCandidate,
  OnboardingDocument,
  ExitRequest,
  PayrollRun,
  Payslip,
} = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const dt = require('../utils/datetime');
const attendanceService = require('../services/attendance.service');
const aggregates = require('../db/aggregates');

/** GET /api/dashboard/admin — every KPI the admin overview renders. */
const adminOverview = asyncHandler(async (req, res) => {
  const timezone = dt.DEFAULT_TZ;
  const todayKey = dt.dateKey(new Date(), timezone);
  const bounds = dt.monthBounds(new Date(), timezone);

  const [
    totalEmployees,
    activeEmployees,
    todayRows,
    pendingVerification,
    activeQrCodes,
    pendingLeaves,
    pendingCorrections,
    offices,
    monthTotals,
    onboardingPending,
    onboardingActive,
    exitsPending,
    exitsActive,
    payrollOpen,
    payslipsPending,
  ] = await Promise.all([
    Employee.countDocuments({}),
    Employee.countDocuments({ isActive: true }),
    Attendance.find({ date: todayKey })
      .select(
        'employee employeeId employeeName department status verificationStatus clockIn.time clockOut.time workingMinutes'
      )
      .sort({ 'clockIn.time': -1 })
      .lean(),
    // Mirrors the approval queue in attendance.controller: a failed
    // background check is undecided, not resolved, so it counts here too.
    Attendance.countDocuments({
      verificationStatus: { $in: ['pending_review', 'failed'] },
    }),
    QrCode.countDocuments({
      isActive: true,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    }),
    LeaveRequest.countDocuments({ status: 'pending' }),
    AttendanceCorrection.countDocuments({ status: 'pending' }),
    OfficeLocation.countDocuments({ isActive: true }),
    aggregates.monthTotals({ from: bounds.start, to: bounds.end }),
    // The onboarding badge counts what a reviewer can act on right now rather
    // than the whole pipeline: an unreviewed document is the actionable item,
    // a candidate waiting on paperwork from their own side is not.
    OnboardingDocument.countDocuments({ status: 'pending' }),
    OnboardingCandidate.countDocuments({ employee: null, stage: { $ne: 'completed' } }),
    // Same reasoning on the way out: an exit awaiting a human decision is
    // the actionable item, an approved exit working through clearance is not.
    ExitRequest.countDocuments({ status: 'pending' }),
    ExitRequest.countDocuments({ status: { $in: ['pending', 'approved'] } }),
    // A payroll run that has been opened but not yet paid is work in hand;
    // a paid one is history. Payslips still a draft or on hold are the
    // rows inside it that somebody still has to look at.
    PayrollRun.countDocuments({ status: { $in: ['draft', 'processing', 'review', 'approved'] } }),
    Payslip.countDocuments({ status: { $in: ['draft', 'on_hold'] } }),
  ]);

  const presentToday = todayRows.filter((r) =>
    ['present', 'late', 'half_day'].includes(r.status)
  ).length;
  const lateToday = todayRows.filter((r) => r.status === 'late').length;
  const onLeaveToday = todayRows.filter((r) => r.status === 'on_leave').length;
  const stillInOffice = todayRows.filter((r) => r.clockIn?.time && !r.clockOut?.time).length;

  // "Absent" is a derived figure, not a stored one: active employees who have
  // no record for today and are not on approved leave.
  const absentToday = Math.max(0, activeEmployees - presentToday - onLeaveToday);

  const todayMinutes = todayRows.reduce((s, r) => s + (r.workingMinutes || 0), 0);
  const month = monthTotals;

  // Last 7 days trend for the overview chart.
  const trendFrom = dt.dateKeyRange(
    dt.dateKey(new Date(Date.now() - 6 * 86400000), timezone),
    todayKey
  );
  const trendMap = await aggregates.trendByDate(trendFrom);

  const departmentAgg = await aggregates.byDepartment(todayKey);

  res.json({
    success: true,
    data: {
      date: todayKey,
      kpis: {
        totalEmployees,
        activeEmployees,
        presentToday,
        absentToday,
        lateToday,
        onLeaveToday,
        stillInOffice,
        pendingVerification,
        activeQrCodes,
        pendingLeaves,
        pendingCorrections,
        onboardingPending,
        onboardingActive,
        exitsPending,
        exitsActive,
        payrollOpen,
        payslipsPending,
        offices,
        todayWorkingHours: Math.round((todayMinutes / 60) * 10) / 10,
        monthWorkingHours: Math.round((month.totalWorkingMinutes / 60) * 10) / 10,
        monthLateArrivals: month.late,
        attendanceRateToday:
          activeEmployees > 0
            ? Math.round((presentToday / activeEmployees) * 1000) / 10
            : 0,
      },
      trend: trendFrom.map((key) => {
        const t = trendMap.get(key) || { present: 0, late: 0, halfDay: 0 };
        return {
          date: key,
          dayLabel: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.dayOfWeek(key)],
          present: t.present,
          late: t.late,
          halfDay: t.halfDay,
        };
      }),
      byDepartment: departmentAgg,
      // Most recent punches, for the live activity feed.
      recentActivity: todayRows.slice(0, 12).map((r) => ({
        attendanceId: r._id,
        employee: r.employee,
        employeeId: r.employeeId,
        employeeName: r.employeeName,
        department: r.department,
        status: r.status,
        verificationStatus: r.verificationStatus,
        clockInTime: dt.formatTime(r.clockIn?.time, timezone),
        clockOutTime: dt.formatTime(r.clockOut?.time, timezone),
        workingHoursLabel: dt.formatDuration(r.workingMinutes),
      })),
    },
  });
});

/** GET /api/dashboard/employee — the signed-in employee's own overview. */
const employeeOverview = asyncHandler(async (req, res) => {
  const employeeRef = req.user.employee;
  if (!employeeRef) {
    throw ApiError.forbidden(
      'Your login is not linked to an employee record. Please contact HR.',
      { code: 'NO_EMPLOYEE_RECORD' }
    );
  }

  const employee = await Employee.findById(employeeRef._id || employeeRef)
    .populate('officeLocation', 'name address timezone geofenceRadiusMeters')
    .populate('shift', 'name startTime endTime graceMinutes workingDays')
    .lean();
  if (!employee) throw ApiError.notFound('Employee record not found.');

  const timezone = employee.officeLocation?.timezone || dt.DEFAULT_TZ;
  const todayKey = dt.dateKey(new Date(), timezone);
  const bounds = dt.monthBounds(new Date(), timezone);
  const shift = await attendanceService.resolveShift(employee);

  const [todayDoc, stats, recent, leaves, corrections, holidays] = await Promise.all([
    Attendance.findOne({ employee: employee._id, date: todayKey }).lean(),
    attendanceService.summarise({
      employeeId: employee._id,
      employee,
      fromKey: bounds.start,
      toKey: bounds.end,
      shift,
    }),
    Attendance.find({ employee: employee._id })
      .select('date status verificationStatus workingMinutes clockIn.time clockOut.time lateByMinutes')
      .sort({ dateAt: -1 })
      .limit(10)
      .lean(),
    LeaveRequest.find({ employee: employee._id })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),
    AttendanceCorrection.find({ employee: employee._id })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),
    Holiday.find({
      date: { $gte: todayKey },
      $or: [{ officeLocation: employee.officeLocation?._id }, { officeLocation: null }],
    })
      .sort({ date: 1 })
      .limit(5)
      .lean(),
  ]);

  let liveMinutes = todayDoc?.workingMinutes || 0;
  if (todayDoc?.clockIn && !todayDoc?.clockOut) {
    liveMinutes = attendanceService.computeWorkingMinutes(todayDoc.clockIn.time, new Date());
  }

  res.json({
    success: true,
    data: {
      employee: {
        id: employee._id,
        employeeId: employee.employeeId,
        name: employee.name,
        department: employee.department,
        designation: employee.designation,
        profilePhoto: employee.profilePhoto || '',
        joiningDate: employee.joiningDate,
        office: employee.officeLocation || null,
        shift: shift
          ? {
              // Include the id so the client can match this against the shift
              // list by identity. Matching on `name` would be ambiguous the
              // moment two shifts share one.
              id: shift._id,
              name: shift.name,
              startTime: shift.startTime,
              endTime: shift.endTime,
              graceMinutes: shift.graceMinutes,
              workingDays: shift.workingDays,
            }
          : null,
      },
      today: {
        date: todayKey,
        hasClockIn: Boolean(todayDoc?.clockIn),
        hasClockOut: Boolean(todayDoc?.clockOut),
        clockInTime: dt.formatTime(todayDoc?.clockIn?.time, timezone),
        clockOutTime: dt.formatTime(todayDoc?.clockOut?.time, timezone),
        workingMinutes: liveMinutes,
        workingHoursLabel: dt.formatDuration(liveMinutes),
        status: todayDoc?.status || null,
        verificationStatus: todayDoc?.verificationStatus || null,
        nextAction: !todayDoc?.clockIn
          ? 'clock_in'
          : !todayDoc?.clockOut
          ? 'clock_out'
          : 'complete',
      },
      month: stats,
      recentAttendance: recent.map((r) => ({
        id: r._id,
        date: r.date,
        status: r.status,
        verificationStatus: r.verificationStatus,
        clockInTime: dt.formatTime(r.clockIn?.time, timezone),
        clockOutTime: dt.formatTime(r.clockOut?.time, timezone),
        workingHoursLabel: dt.formatDuration(r.workingMinutes),
        lateByMinutes: r.lateByMinutes,
      })),
      leaveRequests: leaves.map((l) => ({
        id: l._id,
        type: l.type,
        fromDate: l.fromDate,
        toDate: l.toDate,
        days: l.days,
        status: l.status,
        reason: l.reason,
      })),
      corrections: corrections.map((c) => ({
        id: c._id,
        date: c.date,
        status: c.status,
        reason: c.reason,
      })),
      upcomingHolidays: holidays.map((h) => ({
        id: h._id,
        name: h.name,
        date: h.date,
        type: h.type,
      })),
    },
  });
});

module.exports = { adminOverview, employeeOverview };
