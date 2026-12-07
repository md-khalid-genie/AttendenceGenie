'use strict';

const { z } = require('zod');
const config = require('../config/env');
const {
  QrCode,
  Employee,
  OtpVerification,
  Attendance,
  OfficeLocation,
} = require('../models');
const {
  verifyQrToken,
  signVerificationToken,
  verifyVerificationToken,
  generateOtp,
} = require('../utils/tokens');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const dt = require('../utils/datetime');
const { evaluateGeofence } = require('../utils/geo');
const storage = require('../services/storage.service');
const sms = require('../services/sms.service');
const email = require('../services/email.service');
const audit = require('../services/audit.service');
const backgroundService = require('../services/background.service');
const attendanceService = require('../services/attendance.service');
const sockets = require('../sockets');
const atomics = require('../db/atomics');

/**
 * The employee-facing attendance flow. No dashboard login: identity rests on
 * (a) possession of a live QR token, (b) an OTP delivered to the mobile number
 * already on the employee record, and (c) a short-lived verification token
 * bound to that specific employee + QR + OTP.
 *
 * Every gate is re-checked server-side at submit time. Passing step 3 in the
 * UI is not evidence of anything.
 */

// ── Schemas ──────────────────────────────────────────────────────────────

const identifier = z
  .string()
  .trim()
  .min(3, 'Enter your employee ID or registered mobile number')
  .max(40);

const otpRequestSchema = z.object({
  token: z.string().min(10, 'QR token is missing'),
  identifier,
});

const otpVerifySchema = z.object({
  token: z.string().min(10, 'QR token is missing'),
  identifier,
  otp: z
    .string()
    .trim()
    .regex(/^\d{4,10}$/, 'Enter the numeric code sent to your mobile'),
});

/**
 * Submit arrives as multipart/form-data (two image files plus fields), so
 * every scalar is a string and must be coerced.
 */
const submitSchema = z.object({
  verificationToken: z.string().min(10, 'Verification session is missing'),
  // Optional so a device that refused location can still submit when the
  // geofence is not a required gate. The server decides whether that is
  // acceptable — see config.attendance.requireLocation.
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  accuracyMeters: z.coerce.number().min(0).max(100000).optional(),
  // What the browser told the employee, carried through to the audit trail.
  locationUnavailableReason: z.string().trim().max(200).optional().default(''),
  action: z.enum(['clock_in', 'clock_out', 'auto']).default('auto'),
  deviceFingerprint: z.string().trim().max(128).optional().default(''),
  platform: z.string().trim().max(80).optional().default(''),
  // Requested only by the development UI. Honoured solely when the server's
  // own config permits it — see config.devBypass.
  bypassLocation: z
    .preprocess((v) => v === true || v === 'true' || v === '1', z.boolean())
    .optional()
    .default(false),
  // Explicit, recorded consent for camera + location + photo retention.
  consent: z
    .preprocess((v) => v === true || v === 'true' || v === '1', z.boolean())
    .refine((v) => v === true, 'You must consent to the verification steps to mark attendance'),
});

// ── Shared QR validation ─────────────────────────────────────────────────

/**
 * Validate a scanned QR token against the database. The JWT signature only
 * proves we issued it; these checks decide whether it is usable right now.
 */
async function loadLiveQr(token) {
  const payload = verifyQrToken(token);

  const qr = await QrCode.findById(payload.sub).populate(
    'officeLocation',
    'name address latitude longitude geofenceRadiusMeters timezone isActive'
  );

  if (!qr) {
    throw ApiError.notFound('This QR code is no longer recognised.', { code: 'QR_UNKNOWN' });
  }
  if (qr.revokedAt) {
    throw ApiError.gone(
      'This QR code has been revoked by your administrator. Please scan the current code.',
      { code: 'QR_REVOKED' }
    );
  }
  if (!qr.isActive) {
    throw ApiError.gone('This QR code is currently disabled.', { code: 'QR_DISABLED' });
  }
  // A permanent office code has no expiry; only a session code does.
  if (qr.expiresAt && qr.expiresAt.getTime() <= Date.now()) {
    throw ApiError.gone('This QR code has expired. Ask your administrator for a fresh one.', {
      code: 'QR_EXPIRED',
    });
  }
  if (qr.maxScans > 0 && qr.scanCount >= qr.maxScans) {
    throw ApiError.gone('This QR code has reached its scan limit.', {
      code: 'QR_EXHAUSTED',
    });
  }
  if (!qr.officeLocation || !qr.officeLocation.isActive) {
    throw ApiError.badRequest('The office location for this QR code is inactive.', {
      code: 'OFFICE_INACTIVE',
    });
  }

  return qr;
}

/** Resolve an employee by employee ID or by registered mobile number. */
async function findEmployee(raw) {
  const value = String(raw || '').trim();
  const digits = value.replace(/[\s\-()]/g, '').replace(/^\+/, '');

  const query = /^\d{10,15}$/.test(digits)
    ? { mobile: digits }
    : { employeeId: value.toUpperCase() };

  return Employee.findOne(query).populate(
    'officeLocation',
    'name address latitude longitude geofenceRadiusMeters timezone isActive'
  );
}

// ── Step 2: QR landing ───────────────────────────────────────────────────

/** GET /api/public/session/:token — what the welcome screen renders. */
const getSession = asyncHandler(async (req, res) => {
  const qr = await loadLiveQr(req.params.token);

  res.json({
    success: true,
    data: {
      company: config.seed.companyName,
      qr: {
        code: qr.code,
        sessionLabel: qr.sessionLabel,
        purpose: qr.purpose,
        isPermanent: Boolean(qr.isPermanent),
        // Null on both for a permanent code, so the client shows no countdown
        // rather than a misleading 00:00.
        expiresAt: qr.expiresAt || null,
        secondsRemaining: qr.expiresAt
          ? Math.max(0, Math.floor((qr.expiresAt.getTime() - Date.now()) / 1000))
          : null,
      },
      // Coordinates are included so the phone can show a live distance
      // readout before it ever submits anything.
      office: {
        name: qr.officeLocation.name,
        address: qr.officeLocation.address,
        latitude: qr.officeLocation.latitude,
        longitude: qr.officeLocation.longitude,
        geofenceRadiusMeters: qr.officeLocation.geofenceRadiusMeters,
      },
      // Drives the progress indicator in the mobile UI. Roster mode has no
      // OTP step, so the rail is one shorter.
      identityMode: config.attendance.identityMode,
      // Built from the gates actually enabled, so the client's progress rail
      // can never promise a step the server does not want.
      steps: [
        'identify',
        ...(config.attendance.identityMode === 'otp' ? ['otp'] : []),
        'selfie',
        ...(config.attendance.requireWorkplacePhoto ? ['workplace'] : []),
        'location',
        'submit',
      ],
      requirements: {
        camera: true,
        // Location is always *requested*; this says whether it is a condition
        // of submitting or only recorded alongside it.
        location: config.attendance.requireLocation,
        backgroundPhoto: config.attendance.requireWorkplacePhoto,
        otp: config.attendance.identityMode === 'otp',
      },
      /**
       * Whether this server will honour a development bypass. The client uses
       * it only to decide whether to offer the control — the server re-checks
       * its own config on submit, so a crafted request gains nothing.
       */
      devBypass: {
        location: config.devBypass.location,
        maxAccuracyMeters: config.attendance.maxLocationAccuracy,
      },
    },
  });
});

// ── Roster mode: pick-your-name identification ───────────────────────────

/**
 * GET /api/public/session/:token/employees
 *
 * The staff list for the QR's office, for the kiosk-style picker. Returns the
 * minimum needed to choose a name — no mobile number, no email, no shift or
 * joining data. Anyone holding the QR link can read this, which is precisely
 * why it is gated on roster mode being switched on.
 */
const listRosterEmployees = asyncHandler(async (req, res) => {
  const qr = await loadLiveQr(req.params.token);

  if (config.attendance.identityMode !== 'roster') {
    throw ApiError.forbidden(
      'This attendance point requires you to enter your employee ID and confirm a one-time code.',
      { code: 'ROSTER_DISABLED' }
    );
  }

  const employees = await Employee.find({
    officeLocation: qr.officeLocation._id,
    isActive: true,
  })
    .select('employeeId name department designation')
    .sort({ name: 1 })
    .lean();

  res.json({
    success: true,
    data: {
      office: { name: qr.officeLocation.name },
      employees: employees.map((e) => ({
        id: e._id,
        employeeId: e.employeeId,
        name: e.name,
        department: e.department || '',
        designation: e.designation || '',
      })),
    },
  });
});

const identifySchema = z.object({
  token: z.string().min(10, 'QR token is missing'),
  employee: z.string().regex(/^[a-f\d]{24}$/i, 'Select your name from the list'),
});

/**
 * POST /api/public/identify — roster mode only.
 *
 * Issues the same verification token the OTP path produces, so every
 * downstream step and every replay guard works unchanged. It still creates an
 * OtpVerification row (pre-marked verified, with no code ever generated or
 * sent) because `consumedAt` on that row is what makes a submission
 * single-use — reusing it keeps one replay guard instead of two.
 */
const identify = asyncHandler(async (req, res) => {
  if (config.attendance.identityMode !== 'roster') {
    throw ApiError.forbidden(
      'This attendance point requires a one-time code. Enter your employee ID to receive one.',
      { code: 'ROSTER_DISABLED' }
    );
  }

  const qr = await loadLiveQr(req.body.token);

  const employee = await Employee.findById(req.body.employee).populate(
    'officeLocation',
    'name address latitude longitude geofenceRadiusMeters timezone isActive'
  );

  if (!employee || !employee.isActive) {
    throw ApiError.notFound('That employee is no longer active. Please contact HR.', {
      code: 'EMPLOYEE_NOT_FOUND',
    });
  }
  if (String(employee.officeLocation?._id) !== String(qr.officeLocation._id)) {
    throw ApiError.forbidden(
      `This QR code is for ${qr.officeLocation.name}. You are registered at ${
        employee.officeLocation?.name || 'another location'
      }.`,
      { code: 'OFFICE_MISMATCH' }
    );
  }

  const record = await OtpVerification.create({
    mobile: employee.mobile,
    employee: employee._id,
    // No code exists in this mode; the hash is a placeholder that can never
    // match a submitted value, so the OTP verify route stays unusable here.
    otpHash: 'roster-mode-no-otp',
    purpose: 'attendance',
    qrCode: qr._id,
    expiresAt: new Date(Date.now() + config.verification.ttlMinutes * 60 * 1000),
    verified: true,
    verifiedAt: new Date(),
    requestIp: audit.clientIp(req),
  });

  const timezone = employee.officeLocation?.timezone || dt.DEFAULT_TZ;
  const todayKey = dt.dateKey(new Date(), timezone);
  const existing = await Attendance.findOne({ employee: employee._id, date: todayKey })
    .select('clockIn clockOut status')
    .lean();

  let plannedAction = null;
  let actionNote = '';
  try {
    plannedAction = attendanceService.resolveAction({
      qrPurpose: qr.purpose,
      attendance: existing,
      requested: 'auto',
    }).action;
  } catch (err) {
    actionNote = err.message;
  }

  await audit.record({
    req,
    action: 'attendance.identify_roster',
    entity: 'Employee',
    entityId: employee._id,
    message: `${employee.name} (${employee.employeeId}) selected from the roster — no OTP in this mode`,
    meta: { qr: qr.code, plannedAction },
  });

  res.json({
    success: true,
    data: {
      verificationToken: signVerificationToken({
        employeeId: employee._id,
        qrId: qr._id,
        otpId: record._id,
        action: plannedAction || 'auto',
      }),
      expiresInSeconds: config.verification.ttlMinutes * 60,
      plannedAction,
      actionNote,
      employee: {
        id: employee._id,
        employeeId: employee.employeeId,
        name: employee.name,
        department: employee.department,
        designation: employee.designation,
        maskedMobile: employee.maskedMobile,
        profilePhoto: employee.profilePhoto || '',
      },
      office: {
        name: employee.officeLocation.name,
        address: employee.officeLocation.address,
        latitude: employee.officeLocation.latitude,
        longitude: employee.officeLocation.longitude,
        geofenceRadiusMeters: employee.officeLocation.geofenceRadiusMeters,
      },
      today: {
        date: todayKey,
        hasClockIn: Boolean(existing?.clockIn),
        hasClockOut: Boolean(existing?.clockOut),
      },
    },
  });
});

// ── Step 3: identify + OTP ───────────────────────────────────────────────

/** POST /api/public/otp/request */
const requestOtp = asyncHandler(async (req, res) => {
  const { token, identifier: id } = req.body;
  const qr = await loadLiveQr(token);

  const employee = await findEmployee(id);

  // Deliberately uniform failure: an unauthenticated caller must not be able
  // to probe which employee IDs or mobile numbers exist.
  if (!employee || !employee.isActive) {
    await audit.record({
      req,
      action: 'attendance.otp_request',
      entity: 'Employee',
      outcome: 'failure',
      message: 'Unknown or inactive employee',
      meta: { identifier: id, qr: qr.code },
    });
    throw ApiError.notFound(
      'We could not find an active employee with those details. Please check and try again, or contact HR.',
      { code: 'EMPLOYEE_NOT_FOUND' }
    );
  }

  // The QR is tied to one office; an employee from another site must not use it.
  if (String(employee.officeLocation?._id) !== String(qr.officeLocation._id)) {
    await audit.record({
      req,
      action: 'attendance.otp_request',
      entity: 'Employee',
      entityId: employee._id,
      outcome: 'failure',
      message: 'Employee office does not match QR office',
      meta: { qr: qr.code, employeeOffice: employee.officeLocation?.name },
    });
    throw ApiError.forbidden(
      `This QR code is for ${qr.officeLocation.name}. You are registered at ${
        employee.officeLocation?.name || 'another location'
      }.`,
      { code: 'OFFICE_MISMATCH' }
    );
  }

  // Resend cooldown, so a frustrated tap doesn't cost five SMS.
  const recent = await OtpVerification.findOne({
    mobile: employee.mobile,
    purpose: 'attendance',
  }).sort({ createdAt: -1 });

  if (recent && !recent.verified) {
    const elapsed = (Date.now() - recent.createdAt.getTime()) / 1000;
    if (elapsed < config.otp.resendCooldownSeconds) {
      throw ApiError.tooMany(
        `Please wait ${Math.ceil(
          config.otp.resendCooldownSeconds - elapsed
        )} seconds before requesting another code.`,
        { code: 'OTP_COOLDOWN' }
      );
    }
  }

  // Retire any outstanding codes for this number so only the newest works.
  await OtpVerification.updateMany(
    { mobile: employee.mobile, purpose: 'attendance', verified: false, consumedAt: null },
    { $set: { expiresAt: new Date(Date.now() - 1000) } }
  );

  const otp = generateOtp();
  const record = await OtpVerification.create({
    mobile: employee.mobile,
    employee: employee._id,
    otpHash: await OtpVerification.hashOtp(otp),
    purpose: 'attendance',
    qrCode: qr._id,
    expiresAt: new Date(Date.now() + config.otp.ttlMinutes * 60 * 1000),
    requestIp: audit.clientIp(req),
  });

  const delivery = await sms.sendOtp({
    mobile: employee.mobile,
    otp,
    employeeName: employee.name,
    ttlMinutes: config.otp.ttlMinutes,
  });

  // Optional second channel. Sent in parallel with SMS rather than as a
  // fallback, because an undelivered SMS is not reported synchronously.
  let emailDelivery = { delivered: false };
  if (config.email.otpViaEmail && employee.email) {
    emailDelivery = await email.sendOtp({
      to: employee.email,
      otp,
      employeeName: employee.name,
      ttlMinutes: config.otp.ttlMinutes,
    });
  }

  const anyDelivered = delivery.delivered || emailDelivery.delivered;

  await audit.record({
    req,
    action: 'attendance.otp_request',
    entity: 'Employee',
    entityId: employee._id,
    outcome: anyDelivered ? 'success' : 'failure',
    message: anyDelivered
      ? `OTP sent via ${[
          delivery.delivered && delivery.provider,
          emailDelivery.delivered && 'email',
        ]
          .filter(Boolean)
          .join(' + ')}`
      : `OTP delivery failed via ${delivery.provider}`,
    meta: { qr: qr.code, otpId: String(record._id), emailed: emailDelivery.delivered },
  });

  // Only a total failure blocks the employee; one channel succeeding is enough.
  if (!anyDelivered) {
    throw new ApiError(
      502,
      'We could not send your verification code right now. Please try again in a moment or contact HR.',
      { code: 'OTP_DELIVERY_FAILED' }
    );
  }

  const data = {
    otpId: record._id,
    maskedMobile: employee.maskedMobile,
    sentToEmail: emailDelivery.delivered,
    expiresInSeconds: config.otp.ttlMinutes * 60,
    resendAfterSeconds: config.otp.resendCooldownSeconds,
    employee: { name: employee.name, employeeId: employee.employeeId },
  };

  // Development convenience only — config forces this off in production.
  if (config.otp.exposeInResponse) {
    data.devOtp = otp;
    data.devNotice =
      'OTP returned in the response because NODE_ENV is not production and OTP_EXPOSE_IN_RESPONSE is enabled.';
  }

  res.json({ success: true, data });
});

/** POST /api/public/otp/verify */
const verifyOtp = asyncHandler(async (req, res) => {
  const { token, identifier: id, otp } = req.body;
  const qr = await loadLiveQr(token);

  const employee = await findEmployee(id);
  if (!employee || !employee.isActive) {
    throw ApiError.notFound('We could not find an active employee with those details.', {
      code: 'EMPLOYEE_NOT_FOUND',
    });
  }

  const record = await OtpVerification.findOne({
    employee: employee._id,
    purpose: 'attendance',
    qrCode: qr._id,
    verified: false,
  })
    .select('+otpHash')
    .sort({ createdAt: -1 });

  if (!record) {
    throw ApiError.badRequest(
      'No pending verification code was found. Please request a new code.',
      { code: 'OTP_NOT_FOUND' }
    );
  }

  if (record.isExpired()) {
    throw ApiError.gone('That code has expired. Please request a new one.', {
      code: 'OTP_EXPIRED',
    });
  }

  if (record.attempts >= config.otp.maxAttempts) {
    // Burn the record so retrying with the right code still can't work.
    record.expiresAt = new Date(Date.now() - 1000);
    await record.save();
    await audit.record({
      req,
      action: 'attendance.otp_verify',
      entity: 'Employee',
      entityId: employee._id,
      outcome: 'failure',
      message: 'OTP attempt limit exceeded',
    });
    throw ApiError.tooMany(
      'Too many incorrect attempts. That code has been cancelled — please request a new one.',
      { code: 'OTP_ATTEMPTS_EXCEEDED' }
    );
  }

  const matches = await record.compareOtp(otp);
  if (!matches) {
    record.attempts += 1;
    await record.save();
    const left = Math.max(0, config.otp.maxAttempts - record.attempts);
    await audit.record({
      req,
      action: 'attendance.otp_verify',
      entity: 'Employee',
      entityId: employee._id,
      outcome: 'failure',
      message: `Incorrect OTP (${record.attempts}/${config.otp.maxAttempts})`,
    });
    throw ApiError.badRequest(
      `That code is incorrect. ${left} attempt${left === 1 ? '' : 's'} remaining.`,
      { code: 'OTP_INCORRECT', details: { attemptsRemaining: left } }
    );
  }

  record.verified = true;
  record.verifiedAt = new Date();
  await record.save();

  // Tell the client which punch this will be, so the UI can say "Clock In"
  // or "Clock Out" before the employee takes a photo.
  const timezone = employee.officeLocation?.timezone || dt.DEFAULT_TZ;
  const todayKey = dt.dateKey(new Date(), timezone);
  const existing = await Attendance.findOne({ employee: employee._id, date: todayKey })
    .select('clockIn clockOut status')
    .lean();

  let plannedAction = null;
  let actionNote = '';
  try {
    plannedAction = attendanceService.resolveAction({
      qrPurpose: qr.purpose,
      attendance: existing,
      requested: 'auto',
    }).action;
  } catch (err) {
    // Not fatal here — report it so the UI can explain before the camera opens.
    actionNote = err.message;
  }

  await audit.record({
    req,
    action: 'attendance.otp_verify',
    entity: 'Employee',
    entityId: employee._id,
    message: 'OTP verified',
    meta: { qr: qr.code, plannedAction },
  });

  res.json({
    success: true,
    data: {
      verificationToken: signVerificationToken({
        employeeId: employee._id,
        qrId: qr._id,
        otpId: record._id,
        action: plannedAction || 'auto',
      }),
      expiresInSeconds: config.verification.ttlMinutes * 60,
      plannedAction,
      actionNote,
      employee: {
        id: employee._id,
        employeeId: employee.employeeId,
        name: employee.name,
        department: employee.department,
        designation: employee.designation,
        maskedMobile: employee.maskedMobile,
        profilePhoto: employee.profilePhoto || '',
      },
      office: {
        name: employee.officeLocation.name,
        address: employee.officeLocation.address,
        latitude: employee.officeLocation.latitude,
        longitude: employee.officeLocation.longitude,
        geofenceRadiusMeters: employee.officeLocation.geofenceRadiusMeters,
      },
      today: {
        date: todayKey,
        hasClockIn: Boolean(existing?.clockIn),
        hasClockOut: Boolean(existing?.clockOut),
      },
    },
  });
});

// ── Step 7: submit ───────────────────────────────────────────────────────

/** POST /api/public/attendance/submit — multipart: selfie, workplace */
const submit = asyncHandler(async (req, res) => {
  const body = req.body;
  const payload = verifyVerificationToken(body.verificationToken);

  const selfieFile = req.files?.selfie?.[0];
  const workplaceFile = req.files?.workplace?.[0];

  if (!selfieFile) {
    throw ApiError.badRequest('A live selfie is required to mark attendance.', {
      code: 'SELFIE_REQUIRED',
    });
  }
  // Only demanded when the gate is switched on. A client that sends one
  // anyway while it is off is simply ignored, rather than half-processed.
  if (config.attendance.requireWorkplacePhoto && !workplaceFile) {
    throw ApiError.badRequest(
      'A photo of your workplace surroundings is required to mark attendance.',
      { code: 'WORKPLACE_PHOTO_REQUIRED' }
    );
  }

  // Re-load everything. Nothing from the client is trusted at this point.
  const [employee, qr, otpRecord] = await Promise.all([
    Employee.findById(payload.sub).populate(
      'officeLocation',
      'name address latitude longitude geofenceRadiusMeters timezone isActive'
    ),
    QrCode.findById(payload.qr),
    OtpVerification.findById(payload.otp),
  ]);

  if (!employee || !employee.isActive) {
    throw ApiError.forbidden('This employee record is no longer active.', {
      code: 'EMPLOYEE_INACTIVE',
    });
  }
  if (!otpRecord || !otpRecord.verified) {
    throw ApiError.unauthorized('Your mobile number has not been verified.', {
      code: 'OTP_NOT_VERIFIED',
    });
  }
  if (otpRecord.consumedAt) {
    throw ApiError.conflict(
      'This verification session has already been used. Please scan the QR code again.',
      { code: 'SESSION_ALREADY_USED' }
    );
  }
  const qrExpired = Boolean(qr?.expiresAt && qr.expiresAt.getTime() <= Date.now());
  if (!qr || qr.revokedAt || !qr.isActive || qrExpired) {
    throw ApiError.gone(
      'The QR code for this session is no longer valid. Please scan the current code.',
      { code: 'QR_INVALID_AT_SUBMIT' }
    );
  }

  const office = employee.officeLocation;
  if (!office || !office.isActive) {
    throw ApiError.badRequest('Your office location is inactive. Please contact HR.', {
      code: 'OFFICE_INACTIVE',
    });
  }

  const timezone = office.timezone || dt.DEFAULT_TZ;
  const now = new Date();
  const todayKey = dt.dateKey(now, timezone);

  // ── Gate 1: location. Hard or soft, depending on configuration. ──
  const hasFix =
    Number.isFinite(Number(body.latitude)) && Number.isFinite(Number(body.longitude));

  const geo = hasFix
    ? evaluateGeofence(
        {
          latitude: body.latitude,
          longitude: body.longitude,
          accuracyMeters: body.accuracyMeters ?? null,
        },
        office,
        { maxAccuracyMeters: config.attendance.maxLocationAccuracy }
      )
    : {
        ok: false,
        reason: 'NO_FIX',
        distanceMeters: -1,
        withinGeofence: false,
        radiusMeters: office.geofenceRadiusMeters,
      };

  // With the geofence demoted to advisory, a refusal or a distant fix is
  // recorded rather than rejected. The punch still cannot claim to be
  // verified — see `locationStatus` below.
  const locationIsAdvisory = !config.attendance.requireLocation;

  const locationStatus = !hasFix
    ? 'unavailable'
    : geo.reason === 'LOW_ACCURACY'
    ? 'imprecise'
    : geo.withinGeofence
    ? 'verified'
    : 'outside_geofence';

  /**
   * The bypass is decided by the SERVER's config, never by the client's
   * request alone. In production config.devBypass.location is hard-wired
   * false, so this collapses to `false` and the gate below runs normally.
   */
  const bypassingLocation = body.bypassLocation && config.devBypass.location;

  if (!geo.ok && !bypassingLocation && !locationIsAdvisory) {
    await audit.record({
      req,
      action: 'attendance.submit',
      entity: 'Employee',
      entityId: employee._id,
      outcome: 'failure',
      message: `Location check failed: ${geo.reason}`,
      meta: {
        qr: qr.code,
        distanceMeters: geo.distanceMeters,
        radiusMeters: geo.radiusMeters,
        accuracyMeters: body.accuracyMeters ?? null,
      },
    });

    const messages = {
      INVALID_COORDINATES:
        'We could not read a valid GPS position from your device. Enable location services and try again.',
      LOW_ACCURACY: `Your GPS signal is too weak to confirm your location (accuracy ±${Math.round(
        body.accuracyMeters || 0
      )} m, we need ±${config.attendance.maxLocationAccuracy} m or better). Move near a window or outdoors and try again.`,
      OUTSIDE_GEOFENCE: `You appear to be ${geo.distanceMeters} m from ${office.name}, outside the permitted ${geo.radiusMeters} m radius. Attendance can only be marked at your workplace.`,
    };

    throw ApiError.forbidden(messages[geo.reason] || 'Location verification failed.', {
      code: `LOCATION_${geo.reason}`,
      details: {
        distanceMeters: geo.distanceMeters,
        allowedRadiusMeters: geo.radiusMeters,
        officeName: office.name,
      },
    });
  }

  // ── Which punch is this? Resolved before we spend time on images. ──
  const existing = await Attendance.findOne({ employee: employee._id, date: todayKey });
  const { action } = attendanceService.resolveAction({
    qrPurpose: qr.purpose,
    attendance: existing,
    requested: body.action,
  });

  if (qr.singleUsePerEmployee && qr.hasBeenUsedBy(employee._id, action)) {
    throw ApiError.conflict(
      'You have already used this QR code for that action. Ask your administrator for a new code.',
      { code: 'QR_ALREADY_USED_BY_EMPLOYEE' }
    );
  }

  // ── Gate 2: store the selfie. ──
  const selfie = await storage.saveImage('selfies', selfieFile, { maxDimension: 1280 });

  // ── Gate 3: workplace background similarity. A soft gate, and optional. ──
  let workplace = null;
  let bg;
  if (config.attendance.requireWorkplacePhoto && workplaceFile) {
    workplace = await storage.saveImage('backgrounds', workplaceFile, {
      maxDimension: 1280,
    });
    bg = await backgroundService.verifyBackground(workplace.buffer, office._id);
  } else {
    // 'skipped' is an accepted background status and maps to a 'verified'
    // verdict, so a disabled gate does not silently park every punch in the
    // review queue.
    bg = {
      status: 'skipped',
      score: null,
      threshold: null,
      reference: null,
      detail: 'Workplace photo is not required at this attendance point.',
      metrics: {},
    };
  }

  const shift = await attendanceService.resolveShift(employee);
  const device = {
    userAgent: req.headers['user-agent'] || '',
    ip: audit.clientIp(req),
    platform: body.platform || '',
    fingerprint: body.deviceFingerprint || '',
  };

  const punch = {
    time: now,
    selfieUrl: selfie.url,
    selfieStorageKey: selfie.key,
    location: {
      status: locationStatus,
      // Null rather than a placeholder when there was no fix: a fabricated
      // 0,0 would read as a genuine position.
      latitude: hasFix ? body.latitude : null,
      longitude: hasFix ? body.longitude : null,
      accuracyMeters: body.accuracyMeters ?? null,
      // Record what was actually measured. When the gate was bypassed or
      // advisory the distance may be huge and withinGeofence false — writing
      // `true` here would turn a weak record into false evidence.
      distanceMeters: geo.distanceMeters,
      withinGeofence: geo.withinGeofence,
      geofenceRadiusMeters: geo.radiusMeters,
      unavailableReason: hasFix ? '' : body.locationUnavailableReason || '',
      capturedAt: now,
    },
    background: {
      status: bg.status,
      score: bg.score,
      threshold: bg.threshold,
      reference: bg.reference?._id || null,
      imageUrl: workplace?.url || '',
      storageKey: workplace?.key || '',
      detail: bg.detail,
      metrics: bg.metrics || {},
    },
    qrCode: qr._id,
    qrCodeHandle: qr.code,
    otpVerification: otpRecord._id,
    device,
    source: 'qr',
  };

  // A bypassed punch can never be 'verified' — a gate was not satisfied, so a
  // human has to look at it regardless of how the background check scored.
  /**
   * A punch is only 'verified' when every enabled check actually passed.
   * With the geofence advisory, a missing or distant fix still produces a
   * record — but one a human has to look at, never a clean pass.
   */
  const locationWeakened = locationStatus !== 'verified';

  const verdict =
    bypassingLocation || locationWeakened
      ? 'pending_review'
      : attendanceService.verdictFor(bg.status);

  if (locationWeakened && !bypassingLocation) {
    const why = {
      unavailable: `No location reading was available${
        body.locationUnavailableReason ? ` (${body.locationUnavailableReason})` : ''
      }, so presence at ${office.name} could not be confirmed.`,
      outside_geofence: `Recorded ${geo.distanceMeters} m from ${office.name}, outside the ${geo.radiusMeters} m geofence.`,
      imprecise: `The GPS fix was too imprecise (±${Math.round(
        body.accuracyMeters || 0
      )} m) to confirm presence at ${office.name}.`,
    }[locationStatus];

    punch.background = {
      ...punch.background,
      detail: `${punch.background.detail} ${why}`.trim(),
    };
  }

  if (bypassingLocation) {
    punch.background = {
      ...punch.background,
      detail:
        `${punch.background.detail} ` +
        `LOCATION CHECK BYPASSED (development mode): recorded ${geo.distanceMeters} m ` +
        `from ${office.name}, outside the ${geo.radiusMeters} m geofence.`.trim(),
    };
  }

  // ── Consume the OTP atomically. This is the replay guard: two concurrent
  // submissions race here and exactly one wins. ──
  const consumed = await atomics.consumeOtpSession(otpRecord._id);
  if (!consumed) {
    throw ApiError.conflict(
      'This verification session has already been used. Please scan the QR code again.',
      { code: 'SESSION_ALREADY_USED' }
    );
  }

  let attendance;
  try {
    if (action === 'clock_in') {
      const grade = attendanceService.classifyClockIn(now, shift, timezone);
      const { isWeeklyOff, holiday } = await attendanceService.dayContext(
        todayKey,
        shift,
        office._id
      );

      // One statement, so a concurrent request cannot produce a second row
      // for the same day. Returns null when the day already has a clock-in.
      attendance = await atomics.clockIn({
        employee,
        office,
        shift,
        dateKey: todayKey,
        dateAt: dt.dateKeyToUtcMidnight(todayKey),
        punch,
        status: grade.status,
        verificationStatus: verdict,
        lateByMinutes: grade.lateByMinutes,
        isTestRecord: bypassingLocation,
        notes: [
          bypassingLocation
            ? 'TEST RECORD — location check bypassed in development mode'
            : '',
          isWeeklyOff ? 'Clocked in on a weekly off' : '',
          holiday ? `Clocked in on holiday: ${holiday.name}` : '',
        ]
          .filter(Boolean)
          .join('; '),
      });

      if (!attendance) {
        throw ApiError.conflict(
          'You have already clocked in today. Use a clock-out QR code to end your day.',
          { code: 'ALREADY_CLOCKED_IN' }
        );
      }
    } else {
      // clock_out: only ever updates an existing row that has a clock-in and
      // no clock-out, so a double submit updates nothing the second time.
      const before = await Attendance.findOne({
        employee: employee._id,
        date: todayKey,
        clockIn: { $ne: null },
        clockOut: null,
      });
      if (!before) {
        throw ApiError.conflict('Your clock-out for today is already recorded.', {
          code: 'ALREADY_CLOCKED_OUT',
        });
      }

      const workingMinutes = attendanceService.computeWorkingMinutes(
        before.clockIn.time,
        now
      );

      attendance = await atomics.clockOut({
        attendanceId: before._id,
        punch,
        workingMinutes,
        status: attendanceService.finalStatus({
          currentStatus: before.status,
          workingMinutes,
          hadLate: before.status === 'late' || before.lateByMinutes > 0,
        }),
        verificationStatus: attendanceService.mergeVerification(
          before.verificationStatus,
          verdict
        ),
        // Once any punch in the day was bypassed, the day stays flagged.
        isTestRecord: before.isTestRecord || bypassingLocation,
      });

      if (!attendance) {
        throw ApiError.conflict('Your clock-out for today is already recorded.', {
          code: 'ALREADY_CLOCKED_OUT',
        });
      }
    }
  } catch (err) {
    // The OTP was consumed but the write failed. Release it so the employee
    // can retry without a fresh SMS.
    await atomics.releaseOtpSession(otpRecord._id).catch(() => {});
    throw err;
  }

  // Record the QR usage for the admin audit view and single-use enforcement.
  await atomics.recordQrUsage(qr._id, {
    employee: employee._id,
    attendance: attendance._id,
    action,
    at: now,
    ip: device.ip,
  });

  await audit.record({
    req,
    action: `attendance.${action}`,
    entity: 'Attendance',
    entityId: attendance._id,
    // A bypassed punch is logged as a failure of the verification process,
    // not a success, so it stands out when the audit log is reviewed.
    outcome: bypassingLocation ? 'failure' : 'success',
    message: `${employee.name} (${employee.employeeId}) ${
      action === 'clock_in' ? 'clocked in' : 'clocked out'
    } — ${verdict}${
      bypassingLocation ? ' — LOCATION CHECK BYPASSED (development mode)' : ''
    }`,
    meta: {
      qr: qr.code,
      distanceMeters: geo.distanceMeters,
      withinGeofence: geo.withinGeofence,
      locationBypassed: bypassingLocation,
      backgroundStatus: bg.status,
      backgroundScore: bg.score,
      device,
    },
  });

  sockets.broadcastAttendance(
    action === 'clock_in' ? 'attendance:clock_in' : 'attendance:clock_out',
    attendance
  );

  // Alert an administrator when a punch needs a human decision. Deliberately
  // not awaited: the employee should not wait on an SMTP round trip, and a
  // mail failure must not undo a recorded attendance.
  if (attendance.verificationStatus !== 'verified') {
    email
      .sendAttendanceReviewAlert({ attendance, reason: bg.detail })
      .catch((err) => console.error('[email] review alert failed:', err.message));
  }

  const punchRecord = action === 'clock_in' ? attendance.clockIn : attendance.clockOut;

  res.status(201).json({
    success: true,
    data: {
      message:
        action === 'clock_in'
          ? 'Attendance Successfully Marked!'
          : 'Clock-out Successfully Recorded!',
      action,
      attendanceId: attendance._id,
      employee: {
        name: employee.name,
        employeeId: employee.employeeId,
        department: employee.department,
        designation: employee.designation,
      },
      date: attendance.date,
      clockInTime: dt.formatTime(attendance.clockIn?.time, timezone),
      clockOutTime: dt.formatTime(attendance.clockOut?.time, timezone),
      recordedAt: punchRecord.time,
      workingMinutes: attendance.workingMinutes,
      workingHoursLabel: dt.formatDuration(attendance.workingMinutes),
      status: attendance.status,
      lateByMinutes: attendance.lateByMinutes,
      verificationStatus: attendance.verificationStatus,
      location: {
        status: bypassingLocation ? 'bypassed' : locationStatus,
        officeName: office.name,
        distanceMeters: geo.distanceMeters,
        allowedRadiusMeters: geo.radiusMeters,
        withinGeofence: geo.withinGeofence,
        label: bypassingLocation
          ? `Bypassed — ${geo.distanceMeters} m from ${office.name}, outside the ${geo.radiusMeters} m limit`
          : {
              verified: `Verified — ${geo.distanceMeters} m from ${office.name}`,
              outside_geofence: `Outside the permitted area — ${geo.distanceMeters} m from ${office.name}`,
              imprecise: `Too imprecise to confirm — ±${Math.round(
                body.accuracyMeters || 0
              )} m`,
              unavailable: 'Not shared — presence could not be confirmed',
            }[locationStatus],
      },
      isTestRecord: Boolean(attendance.isTestRecord),
      testNotice: attendance.isTestRecord
        ? 'This is a TEST record. The location check was skipped in development mode, so it is not evidence of attendance and must be reviewed by an administrator.'
        : '',
      background: {
        status: bg.status,
        score: bg.score,
        label: bg.detail,
        referenceName: bg.reference?.name || null,
      },
      // Tell the employee plainly when a human still has to look at this.
      requiresReview: attendance.verificationStatus === 'pending_review',
      reviewNotice:
        attendance.verificationStatus === 'pending_review'
          ? 'Your attendance has been recorded and sent to your administrator for confirmation.'
          : '',
    },
  });
});

module.exports = {
  schemas: { otpRequestSchema, otpVerifySchema, submitSchema, identifySchema },
  getSession,
  listRosterEmployees,
  identify,
  requestOtp,
  verifyOtp,
  submit,
};
