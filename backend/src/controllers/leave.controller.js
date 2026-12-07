'use strict';

const { z } = require('zod');
const { LeaveRequest, Employee, Attendance } = require('../models');
const { fields } = require('../middleware/validate');
const dt = require('../utils/datetime');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');
const email = require('../services/email.service');
const atomics = require('../db/atomics');

const MAX_LEAVE_DAYS = 366;

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

const createSchema = z.object({
  type: z.enum(LeaveRequest.LEAVE_TYPES, {
    errorMap: () => ({ message: 'Choose the kind of leave you are applying for' }),
  }),
  fromDate: z.coerce.date({
    errorMap: () => ({ message: 'Choose the first day of your leave' }),
  }),
  toDate: z.coerce.date({
    errorMap: () => ({ message: 'Choose the last day of your leave' }),
  }),
  reason: z
    .string()
    .trim()
    .min(5, 'Please give a short reason so your manager can decide')
    .max(1000, 'Please keep the reason under 1000 characters'),
});

const reviewSchema = z.object({
  status: z.enum(['approved', 'rejected'], {
    errorMap: () => ({ message: 'Choose whether to approve or reject this request' }),
  }),
  reviewNote: z.string().trim().max(500, 'Please keep the note under 500 characters').optional(),
});

const listSchema = z.object({
  status: z.enum(LeaveRequest.LEAVE_STATUSES).optional(),
  employee: objectId('Choose a valid employee').optional(),
  from: fields.dateKey.optional(),
  to: fields.dateKey.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

/** The employee record behind the signed-in user, or a message explaining why not. */
function requireOwnEmployee(req) {
  const employee = req.user.employee;
  if (!employee) {
    throw ApiError.badRequest(
      'Your login is not linked to an employee record, so leave cannot be requested from it. Ask your administrator to link it.',
      { code: 'NO_EMPLOYEE_RECORD' }
    );
  }
  return employee;
}

const create = asyncHandler(async (req, res) => {
  const employee = requireOwnEmployee(req);
  const { type, fromDate, toDate, reason } = req.body;

  if (toDate < fromDate) {
    throw ApiError.badRequest(
      'The last day of your leave cannot be before the first day.',
      { code: 'INVALID_DATE_RANGE' }
    );
  }

  const fromKey = dt.dateKey(fromDate, 'UTC');
  const toKey = dt.dateKey(toDate, 'UTC');
  const dayKeys = dt.dateKeyRange(fromKey, toKey, MAX_LEAVE_DAYS + 1);
  if (dayKeys.length > MAX_LEAVE_DAYS) {
    throw ApiError.badRequest(
      'A single leave request can cover at most one year. Please split it into shorter requests.',
      { code: 'RANGE_TOO_LONG' }
    );
  }

  // A day already covered by a pending or approved request must not be claimed
  // twice, otherwise the approved-leave calendar contradicts itself.
  const clash = await LeaveRequest.findOne({
    employee: employee._id,
    status: { $in: ['pending', 'approved'] },
    fromDate: { $lte: toDate },
    toDate: { $gte: fromDate },
  })
    .select('fromDate toDate status')
    .lean();

  if (clash) {
    throw ApiError.conflict(
      `You already have a ${clash.status} leave request covering ${dt.dateKey(
        clash.fromDate,
        'UTC'
      )} to ${dt.dateKey(clash.toDate, 'UTC')}. Cancel or change that request first.`,
      { code: 'OVERLAPPING_LEAVE' }
    );
  }

  const leave = await LeaveRequest.create({
    employee: employee._id,
    employeeId: employee.employeeId,
    employeeName: employee.name,
    type,
    fromDate,
    toDate,
    days: dayKeys.length,
    reason,
  });

  await audit.record({
    req,
    action: 'leave.create',
    entity: 'LeaveRequest',
    entityId: leave._id,
    message: `${employee.name} requested ${leave.days} day${
      leave.days === 1 ? '' : 's'
    } of ${type} leave from ${fromKey} to ${toKey}`,
  });

  // Not awaited — the employee should not wait on SMTP, and a mail failure
  // must not undo a request that is already saved.
  email
    .sendLeaveRequestAlert({ leave })
    .catch((err) => console.error('[email] leave alert failed:', err.message));

  res.status(201).json({ success: true, data: leave });
});

const listMine = asyncHandler(async (req, res) => {
  const employee = requireOwnEmployee(req);

  const data = await LeaveRequest.find({ employee: employee._id })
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
  // Match any request that overlaps the window, not only those starting in it.
  if (to) filter.fromDate = { $lte: dt.dateKeyToUtcMidnight(to) };
  if (from) filter.toDate = { $gte: dt.dateKeyToUtcMidnight(from) };

  const [data, total] = await Promise.all([
    LeaveRequest.find(filter)
      .populate('employee', 'employeeId name department')
      .populate('reviewedBy', 'name')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    LeaveRequest.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data,
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  });
});

/**
 * Mark every day of an approved leave as 'on_leave' so reports and the monthly
 * calendar agree with the approval.
 */
async function markLeaveDays(leave, employee) {
  const dayKeys = dt.dateKeyRange(
    dt.dateKey(leave.fromDate, 'UTC'),
    dt.dateKey(leave.toDate, 'UTC'),
    MAX_LEAVE_DAYS
  );

  // Leave never overwrites a recorded punch: an employee who actually came in
  // on a day later covered by leave keeps their real attendance.
  const created = await atomics.markLeaveDays(
    dayKeys.map((key) => ({
      employee: employee._id,
      employeeId: employee.employeeId,
      employeeName: employee.name,
      mobile: employee.mobile || '',
      department: employee.department || '',
      officeLocation: employee.officeLocation,
      shift: employee.shift || null,
      date: key,
      dateAt: dt.dateKeyToUtcMidnight(key),
    }))
  );

  return { days: dayKeys.length, created };
}

const review = asyncHandler(async (req, res) => {
  const { status, reviewNote } = req.body;

  const leave = await LeaveRequest.findById(req.params.id);
  if (!leave) throw ApiError.notFound('That leave request does not exist.');

  if (leave.status !== 'pending') {
    throw ApiError.conflict(
      `This request has already been ${leave.status} and cannot be reviewed again.`,
      { code: 'LEAVE_ALREADY_REVIEWED' }
    );
  }

  // Loaded before the decision is saved: approving leave for an employee whose
  // record has gone would leave an approval that can never be applied.
  let employee = null;
  if (status === 'approved') {
    employee = await Employee.findById(leave.employee)
      .select('employeeId name mobile department officeLocation shift')
      .lean();
    if (!employee) {
      throw ApiError.notFound(
        'The employee record for this request no longer exists, so it cannot be approved.'
      );
    }
  }

  leave.status = status;
  leave.reviewedBy = req.user._id;
  leave.reviewedAt = new Date();
  leave.reviewNote = reviewNote || '';
  await leave.save();

  let marked = null;
  if (status === 'approved') marked = await markLeaveDays(leave, employee);

  await audit.record({
    req,
    action: status === 'approved' ? 'leave.approve' : 'leave.reject',
    entity: 'LeaveRequest',
    entityId: leave._id,
    message: `${status === 'approved' ? 'Approved' : 'Rejected'} ${leave.days} day${
      leave.days === 1 ? '' : 's'
    } of ${leave.type} leave for ${leave.employeeName} (${leave.employeeId})`,
    meta: {
      from: dt.dateKey(leave.fromDate, 'UTC'),
      to: dt.dateKey(leave.toDate, 'UTC'),
      ...(marked ? { leaveDaysMarked: marked.created, daysInRange: marked.days } : {}),
    },
  });

  // Tell the employee the outcome, if we have an address for them.
  if (employee?.email) {
    email
      .sendLeaveDecision({ to: employee.email, leave, decidedBy: req.user.name })
      .catch((err) => console.error('[email] leave decision failed:', err.message));
  }

  res.json({ success: true, data: leave });
});

const cancel = asyncHandler(async (req, res) => {
  const employee = requireOwnEmployee(req);

  const leave = await LeaveRequest.findById(req.params.id);
  if (!leave) throw ApiError.notFound('That leave request does not exist.');

  if (String(leave.employee) !== String(employee._id)) {
    throw ApiError.forbidden('You can only cancel your own leave requests.', {
      code: 'NOT_YOUR_LEAVE',
    });
  }

  if (leave.status !== 'pending') {
    throw ApiError.conflict(
      `This request has already been ${leave.status}, so it can no longer be cancelled. Speak to your administrator if it needs to change.`,
      { code: 'LEAVE_NOT_PENDING' }
    );
  }

  leave.status = 'cancelled';
  await leave.save();

  await audit.record({
    req,
    action: 'leave.cancel',
    entity: 'LeaveRequest',
    entityId: leave._id,
    message: `${employee.name} cancelled their ${leave.type} leave request`,
  });

  res.json({ success: true, data: leave });
});

module.exports = {
  schemas: { createSchema, reviewSchema, listSchema },
  create,
  listMine,
  list,
  review,
  cancel,
};
