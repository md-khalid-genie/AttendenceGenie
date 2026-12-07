'use strict';

const { z } = require('zod');
const { User, Employee } = require('../models');
const { signAuthToken } = require('../utils/tokens');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128)
    .refine(
      (v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v),
      'Password must contain an uppercase letter, a lowercase letter and a digit'
    ),
});

const createUserSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(128),
  role: z.enum(['super_admin', 'hr_admin', 'employee']),
  employee: z.string().regex(/^[a-f\d]{24}$/i).optional().nullable(),
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email }).select('+password');

  // One generic message for "no such user", "wrong password" and "deactivated"
  // so the endpoint cannot be used to enumerate accounts.
  const fail = async (reason) => {
    await audit.record({
      req,
      action: 'auth.login',
      entity: 'User',
      entityId: user?._id || '',
      outcome: 'failure',
      message: reason,
      meta: { email },
    });
    throw ApiError.unauthorized('Incorrect email or password.', {
      code: 'INVALID_CREDENTIALS',
    });
  };

  if (!user) await fail('no such user');
  if (!user.isActive) await fail('account inactive');

  const ok = await user.comparePassword(password);
  if (!ok) await fail('bad password');

  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false });

  const populated = await User.findById(user._id).populate({
    path: 'employee',
    select: 'employeeId name department designation officeLocation shift profilePhoto',
  });

  await audit.record({
    req,
    actor: user,
    action: 'auth.login',
    entity: 'User',
    entityId: user._id,
    message: 'Signed in',
  });

  res.json({
    success: true,
    data: {
      token: signAuthToken(user),
      user: {
        ...populated.toSafeJSON(),
        employee: populated.employee || null,
      },
    },
  });
});

const me = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).populate({
    path: 'employee',
    populate: [
      { path: 'officeLocation', select: 'name address latitude longitude geofenceRadiusMeters timezone' },
      { path: 'shift', select: 'name startTime endTime graceMinutes workingDays' },
    ],
  });
  res.json({
    success: true,
    data: { ...user.toSafeJSON(), employee: user.employee || null },
  });
});

const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const user = await User.findById(req.user._id).select('+password');

  if (!(await user.comparePassword(currentPassword))) {
    await audit.record({
      req,
      action: 'auth.change_password',
      entity: 'User',
      entityId: user._id,
      outcome: 'failure',
      message: 'Current password did not match',
    });
    throw ApiError.badRequest('Your current password is incorrect.', {
      code: 'WRONG_PASSWORD',
    });
  }

  if (await user.comparePassword(newPassword)) {
    throw ApiError.badRequest('Your new password must be different from the current one.', {
      code: 'PASSWORD_UNCHANGED',
    });
  }

  // The pre-save hook bumps tokensValidFrom, which invalidates every token
  // issued before now — including any an attacker already holds.
  user.password = newPassword;
  await user.save();

  await audit.record({
    req,
    action: 'auth.change_password',
    entity: 'User',
    entityId: user._id,
    message: 'Password changed; existing sessions revoked',
  });

  res.json({
    success: true,
    data: {
      message:
        'Password updated. You have been signed out of all other devices — please sign in again.',
      token: signAuthToken(user),
    },
  });
});

/** Create a dashboard login. Super admin only. */
const createUser = asyncHandler(async (req, res) => {
  const { name, email, password, role, employee } = req.body;

  if (await User.exists({ email })) {
    throw ApiError.conflict('A user with that email already exists.', {
      code: 'EMAIL_TAKEN',
    });
  }

  if (role === 'employee') {
    if (!employee) {
      throw ApiError.badRequest('An employee record must be linked to an employee login.', {
        code: 'EMPLOYEE_REQUIRED',
      });
    }
    const emp = await Employee.findById(employee);
    if (!emp) throw ApiError.notFound('That employee record does not exist.');
    if (emp.user) {
      throw ApiError.conflict('That employee already has a login.', {
        code: 'EMPLOYEE_HAS_LOGIN',
      });
    }
  }

  const user = await User.create({
    name,
    email,
    password,
    role,
    employee: role === 'employee' ? employee : null,
  });

  if (role === 'employee') {
    await Employee.findByIdAndUpdate(employee, { user: user._id });
  }

  await audit.record({
    req,
    action: 'user.create',
    entity: 'User',
    entityId: user._id,
    message: `Created ${role} login for ${email}`,
  });

  res.status(201).json({ success: true, data: user.toSafeJSON() });
});

const listUsers = asyncHandler(async (req, res) => {
  const users = await User.find()
    .populate('employee', 'employeeId name department')
    .sort({ createdAt: -1 })
    .lean();
  res.json({
    success: true,
    data: users.map((u) => ({
      id: u._id,
      name: u.name,
      email: u.email,
      role: u.role,
      isActive: u.isActive,
      lastLoginAt: u.lastLoginAt,
      employee: u.employee || null,
      createdAt: u.createdAt,
    })),
  });
});

const setUserActive = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (String(id) === String(req.user._id)) {
    throw ApiError.badRequest('You cannot deactivate your own account.', {
      code: 'SELF_DEACTIVATION',
    });
  }
  const user = await User.findById(id);
  if (!user) throw ApiError.notFound('User not found.');

  user.isActive = Boolean(req.body.isActive);
  // Revoke live sessions the moment an account is switched off.
  if (!user.isActive) user.tokensValidFrom = new Date();
  await user.save({ validateBeforeSave: false });

  await audit.record({
    req,
    action: 'user.set_active',
    entity: 'User',
    entityId: user._id,
    message: `${user.isActive ? 'Activated' : 'Deactivated'} ${user.email}`,
  });

  res.json({ success: true, data: user.toSafeJSON() });
});

/** Stateless JWTs can't be "deleted"; this records the intent and lets the
 *  client drop the token. Use setUserActive to force-revoke. */
const logout = asyncHandler(async (req, res) => {
  await audit.record({
    req,
    action: 'auth.logout',
    entity: 'User',
    entityId: req.user._id,
    message: 'Signed out',
  });
  res.json({ success: true, data: { message: 'Signed out.' } });
});

module.exports = {
  schemas: { loginSchema, changePasswordSchema, createUserSchema },
  login,
  me,
  changePassword,
  createUser,
  listUsers,
  setUserActive,
  logout,
};
