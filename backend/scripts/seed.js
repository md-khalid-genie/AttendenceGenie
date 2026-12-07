#!/usr/bin/env node
'use strict';

/**
 * Seed a usable demo organisation.
 *
 * Idempotent: re-running updates in place rather than duplicating, so it is
 * safe to run after a schema change. Pass --fresh to wipe first.
 *
 *   npm run seed
 *   npm run seed -- --fresh
 */

const path = require('path');
const fs = require('fs/promises');

const { buildSyntheticOffice } = require('./lib/syntheticImage');
const config = require('../src/config/env');
const { connectDB, disconnectDB } = require('../src/config/db');
const {
  User,
  Employee,
  OfficeLocation,
  Shift,
  Holiday,
  BackgroundReference,
  Attendance,
  QrCode,
  OtpVerification,
  LeaveRequest,
  AttendanceCorrection,
  AuditLog,
} = require('../src/models');
const backgroundService = require('../src/services/background.service');
const { signQrToken, generateQrHandle } = require('../src/utils/tokens');
const storage = require('../src/services/storage.service');
const dt = require('../src/utils/datetime');
const attendanceService = require('../src/services/attendance.service');

const FRESH = process.argv.includes('--fresh');
const FORCE = process.argv.includes('--force');

/** Employee IDs this script creates. Anything else was added by a human. */
const SEED_EMPLOYEE_IDS = new Set([
  'GR-1001', 'GR-1002', 'GR-1003', 'GR-1004',
  'GR-1005', 'GR-1006', 'GR-1007', 'GR-1008',
]);

/**
 * `--fresh` deletes every record this app manages. That is fine on a scratch
 * database and destructive once anyone has entered real data, so refuse when
 * the database contains employees, offices or attendance this script did not
 * create. `--force` overrides, deliberately requiring a second decision.
 */
async function assertSafeToWipe() {
  if (!FRESH || FORCE) return;

  const [employees, offices, attendance] = await Promise.all([
    Employee.find().select('employeeId name').lean(),
    OfficeLocation.find().select('name latitude longitude').lean(),
    Attendance.countDocuments({ isManual: { $ne: true } }),
  ]);

  const foreignEmployees = employees.filter((e) => !SEED_EMPLOYEE_IDS.has(e.employeeId));
  const movedOffice = offices.find(
    (o) => Math.abs(o.latitude - 19.0656) > 0.001 || Math.abs(o.longitude - 72.8691) > 0.001
  );

  const reasons = [];
  if (foreignEmployees.length) {
    reasons.push(
      `${foreignEmployees.length} employee(s) this script did not create: ` +
        foreignEmployees.map((e) => `${e.employeeId} (${e.name})`).join(', ')
    );
  }
  if (movedOffice) {
    reasons.push(
      `an office whose coordinates were changed by hand: "${movedOffice.name}" ` +
        `at ${movedOffice.latitude}, ${movedOffice.longitude}`
    );
  }
  if (attendance > 0) {
    reasons.push(`${attendance} attendance record(s) not created by this script`);
  }

  if (!reasons.length) return;

  const line = '─'.repeat(66);
  console.error(
    [
      '',
      line,
      '  REFUSING TO WIPE — this database contains data you entered',
      line,
      ...reasons.map((r) => `  · ${r}`),
      line,
      '  `npm run seed:fresh` deletes all of that and cannot be undone.',
      '',
      '  To seed WITHOUT deleting, drop the --fresh flag:',
      '      npm run seed',
      '',
      '  If you really do want to erase everything:',
      '      node scripts/seed.js --fresh --force',
      line,
      '',
    ].join('\n')
  );
  await disconnectDB().catch(() => {});
  process.exit(1);
}

const log = (msg) => console.log(`  ${msg}`);
const section = (title) => console.log(`\n▸ ${title}`);

async function wipe() {
  section('Clearing existing data (--fresh)');
  const models = [
    ['attendance', Attendance],
    ['QR codes', QrCode],
    ['OTP records', OtpVerification],
    ['leave requests', LeaveRequest],
    ['corrections', AttendanceCorrection],
    ['background references', BackgroundReference],
    ['holidays', Holiday],
    ['employees', Employee],
    ['users', User],
    ['shifts', Shift],
    ['office locations', OfficeLocation],
    ['audit logs', AuditLog],
  ];
  for (const [name, Model] of models) {
    const { deletedCount } = await Model.deleteMany({});
    log(`removed ${deletedCount} ${name}`);
  }

  // Remove seeded blobs too, so --fresh really is fresh.
  for (const dir of ['selfies', 'backgrounds', 'references', 'profiles']) {
    const target = path.join(config.storage.uploadDir, dir);
    const files = await fs.readdir(target).catch(() => []);
    await Promise.all(
      files.map((f) => fs.unlink(path.join(target, f)).catch(() => {}))
    );
  }
}

async function seedOffice() {
  section('Office location');
  // Mumbai BKC — change these to your own office before going live.
  const doc = await OfficeLocation.findOneAndUpdate(
    { name: `${config.seed.companyName} — Head Office` },
    {
      $set: {
        address: 'Bandra Kurla Complex, Bandra East, Mumbai, Maharashtra 400051',
        latitude: 19.0656,
        longitude: 72.8691,
        geofenceRadiusMeters: config.attendance.defaultGeofenceRadius,
        timezone: 'Asia/Kolkata',
        isActive: true,
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  log(`${doc.name} @ ${doc.latitude}, ${doc.longitude} (±${doc.geofenceRadiusMeters} m)`);
  return doc;
}

async function seedShifts() {
  section('Shifts');
  const general = await Shift.findOneAndUpdate(
    { name: 'General Shift' },
    {
      $set: {
        startTime: '09:30',
        endTime: '18:30',
        graceMinutes: 15,
        workingDays: [1, 2, 3, 4, 5],
        isDefault: true,
        isActive: true,
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );

  const earlyData = {
    startTime: '07:00',
    endTime: '16:00',
    graceMinutes: 10,
    workingDays: [1, 2, 3, 4, 5, 6],
    isDefault: false,
    isActive: true,
  };
  const early = await Shift.findOneAndUpdate(
    { name: 'Early Shift' },
    { $set: earlyData },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );

  log(`${general.name} ${general.startTime}–${general.endTime} (default)`);
  log(`${early.name} ${early.startTime}–${early.endTime}`);
  return { general, early };
}

async function seedAdmins() {
  section('Administrator accounts');

  // `findOne` + `save` rather than an update, so the password-hashing
  // pre-save hook actually runs.
  let superAdmin = await User.findOne({ email: config.seed.adminEmail });
  if (!superAdmin) {
    superAdmin = new User({
      name: 'System Administrator',
      email: config.seed.adminEmail,
      password: config.seed.adminPassword,
      role: 'super_admin',
    });
    await superAdmin.save();
    log(`created super admin  ${superAdmin.email}`);
  } else {
    superAdmin.password = config.seed.adminPassword;
    superAdmin.role = 'super_admin';
    superAdmin.isActive = true;
    await superAdmin.save();
    log(`reset super admin    ${superAdmin.email}`);
  }

  const hrEmail = 'hr@genierealty.co';
  let hrAdmin = await User.findOne({ email: hrEmail });
  if (!hrAdmin) {
    hrAdmin = new User({
      name: 'Priya Nair',
      email: hrEmail,
      password: 'HrAdmin@12345',
      role: 'hr_admin',
    });
    await hrAdmin.save();
    log(`created HR admin     ${hrAdmin.email}`);
  }

  return { superAdmin, hrAdmin };
}

const EMPLOYEES = [
  { employeeId: 'GR-1001', name: 'Arjun Mehta', mobile: '9820011001', department: 'Sales', designation: 'Sales Manager' },
  { employeeId: 'GR-1002', name: 'Sneha Kulkarni', mobile: '9820011002', department: 'Sales', designation: 'Sales Executive' },
  { employeeId: 'GR-1003', name: 'Rahul Verma', mobile: '9820011003', department: 'Operations', designation: 'Operations Lead' },
  { employeeId: 'GR-1004', name: 'Fatima Sheikh', mobile: '9820011004', department: 'Operations', designation: 'Site Coordinator' },
  { employeeId: 'GR-1005', name: 'Vikram Rao', mobile: '9820011005', department: 'Finance', designation: 'Accountant' },
  { employeeId: 'GR-1006', name: 'Ananya Iyer', mobile: '9820011006', department: 'Marketing', designation: 'Marketing Executive' },
  { employeeId: 'GR-1007', name: 'Imran Qureshi', mobile: '9820011007', department: 'Engineering', designation: 'Project Engineer' },
  { employeeId: 'GR-1008', name: 'Divya Menon', mobile: '9820011008', department: 'HR', designation: 'HR Executive' },
];

async function seedEmployees(office, shifts) {
  section('Employees');
  const created = [];

  for (const [index, spec] of EMPLOYEES.entries()) {
    const employee = await Employee.findOneAndUpdate(
      { employeeId: spec.employeeId },
      {
        $set: {
          ...spec,
          email: `${spec.name.split(' ')[0].toLowerCase()}@genierealty.co`,
          officeLocation: office._id,
          // Give one department the early shift so the roster screen has
          // something to show.
          shift: spec.department === 'Operations' ? shifts.early._id : shifts.general._id,
          joiningDate: new Date(Date.now() - (120 + index * 45) * 86400000),
          isActive: true,
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    created.push(employee);
  }
  log(`${created.length} employees across ${new Set(EMPLOYEES.map((e) => e.department)).size} departments`);

  // One of them also gets a dashboard login, to demo the employee portal.
  const first = created[0];
  let login = await User.findOne({ email: 'arjun@genierealty.co' });
  if (!login) {
    login = new User({
      name: first.name,
      email: 'arjun@genierealty.co',
      password: 'Employee@12345',
      role: 'employee',
      employee: first._id,
    });
    await login.save();
  } else {
    login.password = 'Employee@12345';
    login.employee = first._id;
    login.isActive = true;
    await login.save();
  }
  await Employee.findByIdAndUpdate(first._id, { user: login._id });
  log(`employee login       ${login.email} -> ${first.employeeId}`);

  return created;
}

async function seedBackgroundReferences(office, admin) {
  section('Workplace background references');

  const existing = await BackgroundReference.countDocuments({
    officeLocation: office._id,
  });
  if (existing > 0) {
    log(`${existing} reference image(s) already present, leaving them alone`);
    return BackgroundReference.find({ officeLocation: office._id }).lean();
  }

  const angles = [
    { name: 'Reception Area', seed: 7, description: 'Main entrance and reception desk' },
    { name: 'Open Workfloor', seed: 23, description: 'Primary seating area, east wing' },
  ];

  const refs = [];
  for (const angle of angles) {
    const buffer = await buildSyntheticOffice({ seed: angle.seed });
    const stored = await storage.saveImage(
      'references',
      { buffer, mimetype: 'image/jpeg', size: buffer.length, originalname: 'ref.jpg' },
      { maxDimension: 1600 }
    );
    const fingerprint = await backgroundService.fingerprintReference(stored.buffer);

    const doc = await BackgroundReference.create({
      name: angle.name,
      description: angle.description,
      officeLocation: office._id,
      imageUrl: stored.url,
      storageKey: stored.key,
      fingerprint,
      uploadedBy: admin._id,
      isActive: true,
    });
    refs.push(doc);
    log(`${angle.name.padEnd(20)} phash ${fingerprint.phash}`);
  }

  console.log(
    '\n    NOTE: these are generated placeholder images so the similarity engine\n' +
      '    has something real to match. Replace them with actual photos of your\n' +
      '    workplace from Admin -> Workplace References before going live.'
  );

  return refs;
}

/**
 * Every office gets exactly one standing attendance code. It never expires and
 * handles both clock-in and clock-out — this is the code you print and display
 * at reception.
 */
async function seedPermanentQr(office, admin) {
  section('Permanent attendance QR');

  const existing = await QrCode.findOne({
    officeLocation: office._id,
    isPermanent: true,
    revokedAt: null,
  });
  if (existing) {
    log(`${existing.code} already exists for ${office.name}`);
    return existing;
  }

  const code = generateQrHandle();
  const doc = await QrCode.create({
    code,
    token: 'pending',
    sessionLabel: `${office.name} — Attendance`,
    purpose: 'both',
    officeLocation: office._id,
    isPermanent: true,
    validityMinutes: null,
    expiresAt: null,
    singleUsePerEmployee: false,
    maxScans: 0,
    createdBy: admin._id,
  });
  doc.token = signQrToken({ qrId: doc._id, code, purpose: 'both', expiresAt: null });
  await doc.save();

  log(`${code} — never expires, clock in and clock out`);
  log(`${config.frontendUrl}/attend/${doc.token}`.slice(0, 96));
  return doc;
}

async function seedHolidays(office, admin) {
  section('Holidays');
  const year = new Date().getFullYear();
  const list = [
    { name: 'Republic Day', date: `${year}-01-26`, type: 'public' },
    { name: 'Holi', date: `${year}-03-14`, type: 'public' },
    { name: 'Independence Day', date: `${year}-08-15`, type: 'public' },
    { name: 'Gandhi Jayanti', date: `${year}-10-02`, type: 'public' },
    { name: 'Diwali', date: `${year}-11-08`, type: 'public' },
    { name: 'Christmas', date: `${year}-12-25`, type: 'public' },
    { name: 'Founder’s Day', date: `${year}-09-12`, type: 'company' },
  ];

  let count = 0;
  for (const h of list) {
    await Holiday.findOneAndUpdate(
      { date: h.date, officeLocation: null },
      {
        $set: {
          name: h.name,
          type: h.type,
          dateAt: dt.dateKeyToUtcMidnight(h.date),
          officeLocation: null,
          createdBy: admin._id,
        },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
    count += 1;
  }
  log(`${count} holidays for ${year}`);
}

/**
 * Backfill the last few weeks so the dashboards and reports have something to
 * display on first load. These records are explicitly flagged `isManual` with
 * a seed note — they are demo data, not evidence of attendance, and the UI
 * shows them as admin-entered.
 */
async function seedAttendanceHistory(employees, office, admin) {
  section('Historical attendance (demo data)');

  const timezone = office.timezone;
  const todayKey = dt.dateKey(new Date(), timezone);
  const startKey = dt.dateKey(new Date(Date.now() - 27 * 86400000), timezone);
  const days = dt.dateKeyRange(startKey, todayKey);

  const manualLocation = {
    latitude: office.latitude,
    longitude: office.longitude,
    accuracyMeters: 12,
    distanceMeters: 18,
    status: 'verified',
    withinGeofence: true,
    geofenceRadiusMeters: office.geofenceRadiusMeters,
  };

  // Deterministic pseudo-randomness so repeated seeds produce the same story.
  let state = 20261204;
  const rand = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };

  const ops = [];
  let written = 0;

  for (const employee of employees) {
    const shift = await attendanceService.resolveShift(employee);
    const shiftStart = dt.parseHHmm(shift.startTime);

    for (const key of days) {
      const dow = dt.dayOfWeek(key);
      if (!shift.workingDays.includes(dow)) continue;
      if (key === todayKey) continue; // leave today to the live QR flow

      const roll = rand();
      // ~6% absent, ~18% late, rest on time.
      if (roll < 0.06) continue;

      const isLate = roll < 0.24;
      const lateMinutes = isLate ? 20 + Math.floor(rand() * 50) : -5 + Math.floor(rand() * 14);
      const inMinutes = shiftStart + lateMinutes;
      const workedMinutes = 420 + Math.floor(rand() * 150);

      const base = dt.dateKeyToUtcMidnight(key).getTime();
      const clockInAt = new Date(base + inMinutes * 60000);
      const clockOutAt = new Date(clockInAt.getTime() + workedMinutes * 60000);

      const grade = attendanceService.classifyClockIn(clockInAt, shift, 'UTC');
      const status = attendanceService.finalStatus({
        currentStatus: grade.status,
        workingMinutes: workedMinutes,
        hadLate: grade.status === 'late',
      });

      const punch = (time) => ({
        time,
        location: manualLocation,
        source: 'manual',
        device: { userAgent: 'seed-script', ip: '127.0.0.1' },
        background: {
          status: 'verified',
          score: 0.82 + rand() * 0.14,
          threshold: config.background.passThreshold,
          detail: 'Seeded demo record — background check not actually performed.',
          metrics: {},
        },
      });

      ops.push({
        updateOne: {
          filter: { employee: employee._id, date: key },
          update: {
            $setOnInsert: {
              employee: employee._id,
              employeeId: employee.employeeId,
              employeeName: employee.name,
              mobile: employee.mobile,
              department: employee.department,
              officeLocation: office._id,
              shift: shift._id,
              date: key,
              dateAt: dt.dateKeyToUtcMidnight(key),
              clockIn: punch(clockInAt),
              clockOut: punch(clockOutAt),
              status,
              lateByMinutes: grade.lateByMinutes,
              workingMinutes: workedMinutes,
              verificationStatus: 'verified',
              isManual: true,
              createdByAdmin: admin._id,
              notes: 'Seeded demo record',
            },
          },
          upsert: true,
        },
      });
      written += 1;
    }
  }

  if (ops.length) {
    // ordered:false so one duplicate-key collision doesn't abandon the rest.
    const result = await Attendance.bulkWrite(ops, { ordered: false });
    log(`${result.upsertedCount} new records (${written} candidates over ${days.length} days)`);
  }

  // A couple of records flagged for review, so the approval queue isn't empty.
  const flagged = await Attendance.find({ verificationStatus: 'verified' })
    .sort({ dateAt: -1 })
    .limit(3)
    .select('_id employeeName date');
  for (const rec of flagged) {
    await Attendance.updateOne(
      { _id: rec._id },
      {
        $set: {
          verificationStatus: 'pending_review',
          'clockIn.background.status': 'pending_review',
          'clockIn.background.score': 0.58,
          'clockIn.background.detail':
            'Seeded demo record — background similarity below the pass threshold.',
        },
      }
    );
  }
  log(`${flagged.length} records flagged pending review (for the approval queue)`);
}

async function seedLeaveAndCorrections(employees, admin) {
  section('Leave requests and corrections');

  const [emp1, emp2, emp3] = employees;

  const pendingLeave = await LeaveRequest.findOneAndUpdate(
    { employee: emp2._id, status: 'pending' },
    {
      $setOnInsert: {
        employee: emp2._id,
        employeeId: emp2.employeeId,
        employeeName: emp2.name,
        type: 'casual',
        fromDate: new Date(Date.now() + 5 * 86400000),
        toDate: new Date(Date.now() + 6 * 86400000),
        days: 2,
        reason: 'Family function out of town.',
        status: 'pending',
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );

  await LeaveRequest.findOneAndUpdate(
    { employee: emp3._id, type: 'sick' },
    {
      $setOnInsert: {
        employee: emp3._id,
        employeeId: emp3.employeeId,
        employeeName: emp3.name,
        type: 'sick',
        fromDate: new Date(Date.now() - 10 * 86400000),
        toDate: new Date(Date.now() - 10 * 86400000),
        days: 1,
        reason: 'Viral fever, doctor advised rest.',
        status: 'approved',
        reviewedBy: admin._id,
        reviewedAt: new Date(Date.now() - 9 * 86400000),
      },
    },
    { upsert: true, setDefaultsOnInsert: true }
  );

  const missedKey = dt.dateKey(new Date(Date.now() - 3 * 86400000));
  await AttendanceCorrection.findOneAndUpdate(
    { employee: emp1._id, date: missedKey },
    {
      $setOnInsert: {
        employee: emp1._id,
        employeeId: emp1.employeeId,
        employeeName: emp1.name,
        date: missedKey,
        requestedClockOut: new Date(dt.dateKeyToUtcMidnight(missedKey).getTime() + 19 * 60 * 60000),
        reason: 'Left the site directly for a client meeting and could not scan the clock-out QR.',
        status: 'pending',
      },
    },
    { upsert: true, setDefaultsOnInsert: true }
  );

  log('1 pending leave, 1 approved leave, 1 pending correction');
  return pendingLeave;
}

async function main() {
  console.log('\n═══ Genie Attendance — database seed ═══');
  log(`target: ${config.supabase.url}`);

  await connectDB();
  await assertSafeToWipe();
  if (FRESH) await wipe();

  const office = await seedOffice();
  const shifts = await seedShifts();
  const { superAdmin } = await seedAdmins();
  const employees = await seedEmployees(office, shifts);
  await seedBackgroundReferences(office, superAdmin);
  await seedPermanentQr(office, superAdmin);
  await seedHolidays(office, superAdmin);
  await seedAttendanceHistory(employees, office, superAdmin);
  await seedLeaveAndCorrections(employees, superAdmin);

  const line = '─'.repeat(62);
  console.log(
    [
      '',
      line,
      '  Seed complete. Sign in at the frontend with:',
      line,
      `  Super Admin   ${config.seed.adminEmail}  /  ${config.seed.adminPassword}`,
      '  HR Admin      hr@genierealty.co  /  HrAdmin@12345',
      '  Employee      arjun@genierealty.co  /  Employee@12345',
      line,
      '  Test the QR flow with employee ID GR-1001 (mobile 9820011001).',
      '  With SMS_PROVIDER=console the OTP is printed in the API log.',
      line,
      '',
    ].join('\n')
  );

  await disconnectDB();
}

main().catch(async (err) => {
  console.error('\n[seed] failed:', err.message);
  if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
  await disconnectDB().catch(() => {});
  process.exit(1);
});
