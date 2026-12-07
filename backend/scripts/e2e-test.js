#!/usr/bin/env node
'use strict';

/**
 * End-to-end proof that the whole attendance pipeline works against a real
 * the database, over real HTTP, with real image processing.
 *
 * It walks the exact path a deployment depends on:
 *
 *   admin signs in -> generates a QR -> the QR's URL resolves to a live
 *   session -> employee is identified -> OTP is issued and verified -> selfie
 *   and workplace photo are uploaded -> background similarity is scored ->
 *   GPS is checked against the geofence -> attendance is written -> the admin
 *   dashboard reflects it.
 *
 * It then attacks each gate — wrong OTP, replayed session, spoofed location,
 * revoked QR, duplicate punch, unauthenticated photo access — and asserts the
 * server refuses. A green run means the security properties hold, not just
 * that the happy path renders.
 *
 *   npm run seed -- --fresh && npm run test:e2e
 */

/**
 * This suite validates the FULL verification pipeline, so it pins the two
 * gates that are configurable before anything reads the config. dotenv does
 * not overwrite variables that already exist in the environment, so setting
 * them here wins over .env — the suite stays meaningful whatever mode the
 * deployment happens to be running in.
 */
process.env.ATTENDANCE_IDENTITY_MODE = 'otp';
process.env.ATTENDANCE_REQUIRE_WORKPLACE_PHOTO = 'true';
process.env.ATTENDANCE_REQUIRE_LOCATION = 'true';

const http = require('http');
const config = require('../src/config/env');
const { newObjectId } = require('../src/db/objectId');
const { connectDB, disconnectDB } = require('../src/config/db');
const app = require('../src/app');
const sockets = require('../src/sockets');
const { QrCode, Employee, Attendance, OfficeLocation } = require('../src/models');
const {
  buildSyntheticOffice,
  buildSyntheticSelfie,
  buildSyntheticElsewhere,
} = require('./lib/syntheticImage');

const PORT = Number(process.env.E2E_PORT || 5099);
const BASE = `http://127.0.0.1:${PORT}/api`;

// ── Tiny assertion harness ───────────────────────────────────────────────

let passed = 0;
let failed = 0;
const failures = [];

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m',
};

function check(label, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ${C.green}PASS${C.reset}  ${label}${detail ? ` ${C.dim}${detail}${C.reset}` : ''}`);
  } else {
    failed += 1;
    failures.push(label);
    console.log(`  ${C.red}FAIL${C.reset}  ${label}${detail ? ` ${C.dim}${detail}${C.reset}` : ''}`);
  }
}

function step(title) {
  console.log(`\n${C.bold}${C.cyan}▸ ${title}${C.reset}`);
}

/** HTTP helper that never throws on a non-2xx — the status IS the assertion. */
async function call(method, path, { body, token, formData } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload;
  if (formData) {
    payload = formData; // fetch sets the multipart boundary itself
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, body: json, headers: res.headers };
}

const fileFrom = (buffer, name) =>
  new File([new Uint8Array(buffer)], name, { type: 'image/jpeg' });

// ── The run ──────────────────────────────────────────────────────────────

async function run() {
  console.log(`\n${C.bold}═══ Genie Attendance — end-to-end test ═══${C.reset}`);
  console.log(`  ${C.dim}api: ${BASE}${C.reset}`);
  console.log(`  ${C.dim}db : ${config.supabase.url}${C.reset}`);

  if (!config.otp.exposeInResponse) {
    console.log(
      `\n${C.yellow}  This test needs the OTP back in the API response.\n` +
        `  Set OTP_EXPOSE_IN_RESPONSE=true and NODE_ENV=development in backend/.env.${C.reset}\n`
    );
    process.exit(1);
  }

  await connectDB();
  const server = http.createServer(app);
  sockets.init(server);
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

  const cleanup = async () => {
    sockets.getIo()?.close();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDB().catch(() => {});
  };

  try {
    // ── 0. Preconditions ───────────────────────────────────────────────
    step('Preconditions');
    const office = await OfficeLocation.findOne({ isActive: true }).lean();
    const employee = await Employee.findOne({ employeeId: 'GR-1001' }).lean();
    check('seeded office location exists', Boolean(office), office?.name);
    check('seeded employee GR-1001 exists', Boolean(employee), employee?.name);
    if (!office || !employee) throw new Error('Run `npm run seed -- --fresh` first.');

    // Today must be clear for this employee, or clock-in legitimately 409s.
    const todayDeleted = await Attendance.deleteMany({
      employee: employee._id,
      date: require('../src/utils/datetime').dateKey(new Date(), office.timezone),
    });
    if (todayDeleted.deletedCount) {
      console.log(`  ${C.dim}cleared ${todayDeleted.deletedCount} existing record for today${C.reset}`);
    }

    const health = await call('GET', '/health');
    check('GET /api/health returns 200', health.status === 200, `storage=${health.body?.data?.storageDriver}`);

    // ── 1. Admin authentication ────────────────────────────────────────
    step('Admin authentication');
    const badLogin = await call('POST', '/auth/login', {
      body: { email: config.seed.adminEmail, password: 'definitely-wrong' },
    });
    check('wrong password is rejected with 401', badLogin.status === 401);
    check(
      'rejection message does not reveal whether the account exists',
      /incorrect email or password/i.test(badLogin.body?.error?.message || ''),
      badLogin.body?.error?.message
    );

    const login = await call('POST', '/auth/login', {
      body: { email: config.seed.adminEmail, password: config.seed.adminPassword },
    });
    check('admin signs in with 200', login.status === 200);
    const adminToken = login.body?.data?.token;
    check('a session token is issued', Boolean(adminToken));

    const noAuth = await call('GET', '/dashboard/admin');
    check('admin dashboard requires a session (401)', noAuth.status === 401);

    // ── 2. QR generation ───────────────────────────────────────────────
    step('QR code generation');
    const qrGen = await call('POST', '/qr/generate', {
      token: adminToken,
      body: {
        officeLocation: String(office._id),
        sessionLabel: 'E2E Morning Session',
        purpose: 'both',
        validityMinutes: 10,
        singleUsePerEmployee: true,
      },
    });
    check('QR generated with 201', qrGen.status === 201, qrGen.body?.data?.code);
    const qr = qrGen.body?.data;
    check('QR carries a scannable attendance URL', /\/attend\//.test(qr?.attendanceUrl || ''));
    check('QR renders a PNG data URL', String(qr?.qrImage || '').startsWith('data:image/png;base64,'));
    check('QR status is active', qr?.status === 'active');

    // The failure this guards against: FRONTEND_URL naming an address the
    // machine no longer holds, so every printed code dies on the phone with
    // ERR_CONNECTION_REFUSED and nothing in the app says why.
    {
      const held = require('../src/utils/network').lanAddresses().map((c) => c.address);
      const host = new URL(qr.attendanceUrl).hostname;
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
      check(
        'the QR points at an address this machine answers on',
        !isIp || held.includes(host) || ['127.0.0.1', '0.0.0.0'].includes(host),
        `${host} (held: ${held.join(', ') || 'none'})`
      );
      check('the QR reports which host it resolved, and why', Boolean(qr.host?.source));
    }

    // The token is the part of the URL the phone actually sends back.
    const qrToken = String(qr.attendanceUrl).split('/attend/')[1];
    check('QR token extracted from the URL', Boolean(qrToken) && qrToken.length > 20);

    // ── 3. Scan: resolve the session ───────────────────────────────────
    step('Step 2 — scanning the QR resolves a live session');
    const session = await call('GET', `/public/session/${qrToken}`);
    check('session resolves with 200', session.status === 200);
    check('session names the office', session.body?.data?.office?.name === office.name);
    check(
      'session reports the remaining validity',
      Number(session.body?.data?.qr?.secondsRemaining) > 0,
      `${session.body?.data?.qr?.secondsRemaining}s left`
    );

    const forgedSession = await call('GET', '/public/session/not-a-real-token');
    check('a forged QR token is rejected', forgedSession.status >= 400, `status ${forgedSession.status}`);

    // ── 4. Identify + OTP ──────────────────────────────────────────────
    step('Step 3 — employee identification and OTP');
    const unknown = await call('POST', '/public/otp/request', {
      body: { token: qrToken, identifier: 'GR-9999' },
    });
    check('an unknown employee ID is rejected with 404', unknown.status === 404);

    const otpReq = await call('POST', '/public/otp/request', {
      body: { token: qrToken, identifier: 'GR-1001' },
    });
    check('OTP issued with 200', otpReq.status === 200);
    check(
      'the mobile number is masked in the response',
      /^\*+\d{4}$/.test(otpReq.body?.data?.maskedMobile || ''),
      otpReq.body?.data?.maskedMobile
    );
    const otp = otpReq.body?.data?.devOtp;
    check('OTP available for the test', Boolean(otp));

    const wrongOtp = await call('POST', '/public/otp/verify', {
      body: { token: qrToken, identifier: 'GR-1001', otp: otp === '000000' ? '111111' : '000000' },
    });
    check('an incorrect OTP is rejected', wrongOtp.status === 400, wrongOtp.body?.error?.code);
    check(
      'the employee is told how many attempts remain',
      wrongOtp.body?.error?.details?.attemptsRemaining != null,
      `${wrongOtp.body?.error?.details?.attemptsRemaining} left`
    );

    const otpVerify = await call('POST', '/public/otp/verify', {
      body: { token: qrToken, identifier: 'GR-1001', otp },
    });
    check('correct OTP verifies with 200', otpVerify.status === 200);
    const verificationToken = otpVerify.body?.data?.verificationToken;
    check('a verification token is issued', Boolean(verificationToken));
    check(
      'employee details are returned for the confirmation screen',
      otpVerify.body?.data?.employee?.name === employee.name,
      otpVerify.body?.data?.employee?.name
    );
    check('the next punch is identified as a clock-in', otpVerify.body?.data?.plannedAction === 'clock_in');

    // ── 5. Images ──────────────────────────────────────────────────────
    step('Steps 4-5 — selfie and workplace background');
    // Seed 7 is the "Reception Area" reference, so this is the same scene the
    // admin approved — the matching case.
    const matchingBackground = await buildSyntheticOffice({ seed: 7 });
    // A structurally unrelated scene. Note that re-seeding buildSyntheticOffice
    // would NOT work here: it only reshuffles posters on the same wall, which
    // still scores ~0.95 and is the correct answer for one room photographed
    // twice. A real negative needs a different place.
    const wrongBackground = await buildSyntheticElsewhere({ seed: 101 });
    const selfie = await buildSyntheticSelfie({ seed: 5 });
    check('matching workplace image generated', matchingBackground.length > 1000);
    check('an unrelated scene generated for the mismatch case', wrongBackground.length > 1000);
    check('selfie image generated', selfie.length > 1000);

    // Exercise the similarity engine directly, so a regression in the metric
    // is attributed to the metric rather than to the HTTP flow.
    const similarity = require('../src/utils/imageSimilarity');
    const refFp = await similarity.fingerprint(matchingBackground);
    const sameFp = await similarity.fingerprint(await buildSyntheticOffice({ seed: 7 }));
    const reshuffledFp = await similarity.fingerprint(await buildSyntheticOffice({ seed: 999 }));
    const elsewhereFp = await similarity.fingerprint(wrongBackground);

    const sameScore = similarity.compare(sameFp, refFp).score;
    const reshuffledScore = similarity.compare(reshuffledFp, refFp).score;
    const elsewhereScore = similarity.compare(elsewhereFp, refFp).score;

    check('an identical frame scores at or near 1.0', sameScore > 0.99, `score ${sameScore}`);
    check(
      'the same room with different wall posters still passes',
      reshuffledScore >= config.background.passThreshold,
      `score ${reshuffledScore} >= ${config.background.passThreshold}`
    );
    check(
      'a different place scores below the pass threshold',
      elsewhereScore < config.background.passThreshold,
      `score ${elsewhereScore} < ${config.background.passThreshold}`
    );
    check(
      'and the engine separates same-room from different-place by a clear margin',
      reshuffledScore - elsewhereScore > 0.15,
      `margin ${(reshuffledScore - elsewhereScore).toFixed(3)}`
    );

    const buildForm = ({ lat, lng, accuracy = 8, background = matchingBackground, vToken = verificationToken, consent = 'true' }) => {
      const fd = new FormData();
      fd.append('verificationToken', vToken);
      fd.append('latitude', String(lat));
      fd.append('longitude', String(lng));
      fd.append('accuracyMeters', String(accuracy));
      fd.append('action', 'auto');
      fd.append('consent', consent);
      fd.append('platform', 'e2e-test');
      fd.append('deviceFingerprint', 'e2e-fixed-fingerprint');
      fd.append('selfie', fileFrom(selfie, 'selfie.jpg'));
      fd.append('workplace', fileFrom(background, 'workplace.jpg'));
      return fd;
    };

    // ── 6. Location gate ───────────────────────────────────────────────
    step('Step 6 — location verification is a hard gate');

    const farAway = await call('POST', '/public/attendance/submit', {
      formData: buildForm({ lat: 28.6139, lng: 77.209 }), // Delhi, ~1150 km away
    });
    check('a submission from far outside the geofence is refused (403)', farAway.status === 403, farAway.body?.error?.code);
    check(
      'the refusal tells the employee how far outside they are',
      /\d+(\.\d+)?\s*m from/i.test(farAway.body?.error?.message || '') ||
        farAway.body?.error?.details?.distanceMeters > 0,
      `${farAway.body?.error?.details?.distanceMeters} m`
    );

    const stillNoRecord = await Attendance.countDocuments({
      employee: employee._id,
      date: require('../src/utils/datetime').dateKey(new Date(), office.timezone),
    });
    check('no attendance was written for the rejected location', stillNoRecord === 0);

    const imprecise = await call('POST', '/public/attendance/submit', {
      formData: buildForm({ lat: office.latitude, lng: office.longitude, accuracy: 5000 }),
    });
    check(
      'a GPS fix too imprecise to trust is refused',
      imprecise.status === 403 && imprecise.body?.error?.code === 'LOCATION_LOW_ACCURACY',
      imprecise.body?.error?.code
    );

    const noConsent = await call('POST', '/public/attendance/submit', {
      formData: buildForm({ lat: office.latitude, lng: office.longitude, consent: 'false' }),
    });
    check('a submission without explicit consent is refused', noConsent.status === 422, `status ${noConsent.status}`);

    // ── 7. The happy path ──────────────────────────────────────────────
    step('Step 7 — successful clock-in');
    // ~40 m from the office centre: inside the 150 m geofence.
    const nearLat = office.latitude + 0.00035;
    const nearLng = office.longitude + 0.00015;

    const submit = await call('POST', '/public/attendance/submit', {
      formData: buildForm({ lat: nearLat, lng: nearLng }),
    });
    check('attendance is accepted with 201', submit.status === 201, submit.body?.error?.message || '');
    const result = submit.body?.data;
    check('the success screen says attendance was marked', /successfully marked/i.test(result?.message || ''));
    check('it was recorded as a clock-in', result?.action === 'clock_in');
    check('the employee name is returned', result?.employee?.name === employee.name);
    check('the employee ID is returned', result?.employee?.employeeId === 'GR-1001');
    check('a clock-in time is returned', /^\d{2}:\d{2}$/.test(result?.clockInTime || ''), result?.clockInTime);
    check('location verification reports verified', result?.location?.status === 'verified');
    check(
      'the recorded distance is plausible',
      result?.location?.distanceMeters > 0 && result?.location?.distanceMeters < 150,
      `${result?.location?.distanceMeters} m`
    );
    check(
      'the matching background scored as verified',
      result?.background?.status === 'verified',
      `score ${result?.background?.score} vs reference "${result?.background?.referenceName}"`
    );
    check('overall verification is verified', result?.verificationStatus === 'verified');
    check('the record does not require manual review', result?.requiresReview === false);

    // ── 8. Persistence ─────────────────────────────────────────────────
    step('Persistence and audit fields');
    const stored = await Attendance.findById(result.attendanceId).lean();
    check('the attendance document exists in the database', Boolean(stored));
    check('the selfie was stored', Boolean(stored?.clockIn?.selfieStorageKey), stored?.clockIn?.selfieStorageKey);
    check('the workplace photo was stored', Boolean(stored?.clockIn?.background?.storageKey));
    check('GPS coordinates were persisted', Number.isFinite(stored?.clockIn?.location?.latitude));
    check('the QR code reference was persisted', String(stored?.clockIn?.qrCode) === String(qr.id));
    check('the device/browser info was persisted for auditing', Boolean(stored?.clockIn?.device?.userAgent) || stored?.clockIn?.device?.platform === 'e2e-test');
    check('the punch is marked as coming from the QR flow', stored?.clockIn?.source === 'qr');

    const qrAfter = await QrCode.findById(qr.id).lean();
    check('the QR scan was counted', qrAfter?.scanCount === 1, `scanCount=${qrAfter?.scanCount}`);
    check('the QR records who used it', qrAfter?.usages?.length === 1);

    // ── 9. Replay and duplicate protection ─────────────────────────────
    step('Replay and duplicate protection');
    const replay = await call('POST', '/public/attendance/submit', {
      formData: buildForm({ lat: nearLat, lng: nearLng }),
    });
    check(
      'replaying the same verification token is refused (409)',
      replay.status === 409,
      replay.body?.error?.code
    );

    const dayCount = await Attendance.countDocuments({
      employee: employee._id,
      date: stored.date,
    });
    check('exactly one attendance record exists for the day', dayCount === 1, `count=${dayCount}`);

    // A second scan of the same 'both'-purpose QR must NOT create a second
    // clock-in. It is routed to clock-out instead — single-use is enforced
    // per action, not per QR. We stop at verify rather than submitting, so
    // the clock-out step later in this run still has a day to close.
    const otpReq2 = await call('POST', '/public/otp/request', {
      body: { token: qrToken, identifier: 'GR-1001' },
    });
    if (otpReq2.status === 200) {
      const v2 = await call('POST', '/public/otp/verify', {
        body: { token: qrToken, identifier: 'GR-1001', otp: otpReq2.body.data.devOtp },
      });
      check(
        'a second scan is routed to clock-out, never a duplicate clock-in',
        v2.body?.data?.plannedAction === 'clock_out',
        v2.body?.data?.plannedAction || v2.body?.error?.code
      );
    } else {
      check('OTP resend is rate limited as designed', otpReq2.status === 429, otpReq2.body?.error?.code);
    }

    // A clock-in-only QR offered to someone who has already clocked in must
    // be refused before the camera even opens.
    const qrInOnly = await call('POST', '/qr/generate', {
      token: adminToken,
      body: {
        officeLocation: String(office._id),
        sessionLabel: 'E2E Duplicate Clock-in',
        purpose: 'clock_in',
        validityMinutes: 10,
      },
    });
    const qrTokenInOnly = String(qrInOnly.body.data.attendanceUrl).split('/attend/')[1];
    const otpDup = await call('POST', '/public/otp/request', {
      body: { token: qrTokenInOnly, identifier: 'GR-1001' },
    });
    if (otpDup.status === 200) {
      const vDup = await call('POST', '/public/otp/verify', {
        body: { token: qrTokenInOnly, identifier: 'GR-1001', otp: otpDup.body.data.devOtp },
      });
      check(
        'a duplicate clock-in is refused and explained up front',
        /already clocked in/i.test(vDup.body?.data?.actionNote || ''),
        vDup.body?.data?.actionNote
      );

      const dupSubmit = await call('POST', '/public/attendance/submit', {
        formData: buildForm({
          lat: nearLat,
          lng: nearLng,
          vToken: vDup.body.data.verificationToken,
        }),
      });
      check(
        'and the server refuses it at submit too (409)',
        dupSubmit.status === 409,
        dupSubmit.body?.error?.code
      );
    } else {
      check('OTP resend is rate limited as designed', otpDup.status === 429, otpDup.body?.error?.code);
    }

    // ── 10. Mismatched background routes to review ─────────────────────
    step('A mismatched background routes to manual review, not rejection');
    const other = await Employee.findOne({ employeeId: 'GR-1002' }).lean();
    await Attendance.deleteMany({
      employee: other._id,
      date: require('../src/utils/datetime').dateKey(new Date(), office.timezone),
    });

    const qrGen2 = await call('POST', '/qr/generate', {
      token: adminToken,
      body: {
        officeLocation: String(office._id),
        sessionLabel: 'E2E Mismatch Session',
        purpose: 'clock_in',
        validityMinutes: 10,
        singleUsePerEmployee: true,
      },
    });
    const qrToken2 = String(qrGen2.body.data.attendanceUrl).split('/attend/')[1];

    const otpB = await call('POST', '/public/otp/request', {
      body: { token: qrToken2, identifier: 'GR-1002' },
    });
    const verifyB = await call('POST', '/public/otp/verify', {
      body: { token: qrToken2, identifier: 'GR-1002', otp: otpB.body.data.devOtp },
    });

    const fdMismatch = new FormData();
    fdMismatch.append('verificationToken', verifyB.body.data.verificationToken);
    fdMismatch.append('latitude', String(nearLat));
    fdMismatch.append('longitude', String(nearLng));
    fdMismatch.append('accuracyMeters', '9');
    fdMismatch.append('consent', 'true');
    fdMismatch.append('action', 'auto');
    fdMismatch.append('selfie', fileFrom(selfie, 'selfie.jpg'));
    fdMismatch.append('workplace', fileFrom(wrongBackground, 'elsewhere.jpg'));

    const mismatch = await call('POST', '/public/attendance/submit', { formData: fdMismatch });
    check(
      'a mismatched background still records attendance (not silently lost)',
      mismatch.status === 201,
      mismatch.body?.error?.message || ''
    );
    check(
      'the background check did not pass',
      mismatch.body?.data?.background?.status !== 'verified',
      `status=${mismatch.body?.data?.background?.status} score=${mismatch.body?.data?.background?.score}`
    );
    check(
      'the mismatch is flagged for an administrator rather than auto-approved',
      ['pending_review', 'failed'].includes(mismatch.body?.data?.verificationStatus),
      mismatch.body?.data?.verificationStatus
    );

    // ── 11. Revoked QR ─────────────────────────────────────────────────
    step('A revoked QR stops working immediately');
    const qrGen3 = await call('POST', '/qr/generate', {
      token: adminToken,
      body: { officeLocation: String(office._id), validityMinutes: 10, purpose: 'both' },
    });
    const qrToken3 = String(qrGen3.body.data.attendanceUrl).split('/attend/')[1];
    const liveBefore = await call('GET', `/public/session/${qrToken3}`);
    check('the new QR resolves before revocation', liveBefore.status === 200);

    const revoked = await call('DELETE', `/qr/${qrGen3.body.data.id}`, { token: adminToken });
    check('admin can revoke a QR', revoked.status === 200);

    const liveAfter = await call('GET', `/public/session/${qrToken3}`);
    check(
      'the revoked QR no longer resolves, even though its JWT is still unexpired',
      liveAfter.status === 410,
      liveAfter.body?.error?.code
    );

    // ── 11b. The office's permanent attendance code ────────────────────
    step("The office's single permanent QR code");

    const primary1 = await call('GET', `/qr/primary?officeLocation=${office._id}`, {
      token: adminToken,
    });
    check('the permanent code resolves with 200', primary1.status === 200, primary1.body?.data?.code);
    check('it is marked permanent', primary1.body?.data?.isPermanent === true);
    check('it never expires', primary1.body?.data?.expiresAt === null);
    check('its status reads "permanent"', primary1.body?.data?.status === 'permanent');
    check('it covers both clock-in and clock-out', primary1.body?.data?.purpose === 'both');
    check(
      'it is not single-use, so the same code works every day',
      primary1.body?.data?.singleUsePerEmployee === false
    );
    check('it has no scan ceiling', primary1.body?.data?.maxScans === 0);

    const primary2 = await call('GET', `/qr/primary?officeLocation=${office._id}`, {
      token: adminToken,
    });
    check(
      'asking again returns the SAME code rather than minting another',
      primary2.body?.data?.code === primary1.body?.data?.code,
      primary2.body?.data?.code
    );

    const liveCount = await QrCode.countDocuments({
      officeLocation: office._id,
      isPermanent: true,
      revokedAt: null,
    });
    check('exactly one live permanent code exists for the office', liveCount === 1, `count=${liveCount}`);

    // The database, not the application, is what guarantees that.
    let indexRejected = false;
    try {
      await QrCode.create({
        code: 'QR-DUPETEST',
        token: 'x',
        sessionLabel: 'duplicate attempt',
        purpose: 'both',
        officeLocation: office._id,
        isPermanent: true,
        expiresAt: null,
        // Neither driver dereferences this, and the unique index rejects the
        // insert long before anything would.
        createdBy: newObjectId(),
      });
    } catch (err) {
      indexRejected = err.code === 11000;
    }
    check(
      'the database refuses a second live permanent code for the same office',
      indexRejected,
      'unique partial index'
    );

    const permToken = String(primary1.body.data.attendanceUrl).split('/attend/')[1];
    const permSession = await call('GET', `/public/session/${permToken}`);
    check('scanning the permanent code resolves a session', permSession.status === 200);
    check(
      'the session reports no countdown instead of a misleading 00:00',
      permSession.body?.data?.qr?.secondsRemaining === null &&
        permSession.body?.data?.qr?.isPermanent === true
    );

    // An employee who has not punched today can use it for a real clock-in.
    const permEmp = await Employee.findOne({ employeeId: 'GR-1004' }).lean();
    await Attendance.deleteMany({
      employee: permEmp._id,
      date: require('../src/utils/datetime').dateKey(new Date(), office.timezone),
    });
    const permOtp = await call('POST', '/public/otp/request', {
      body: { token: permToken, identifier: 'GR-1004' },
    });
    const permVerify = await call('POST', '/public/otp/verify', {
      body: { token: permToken, identifier: 'GR-1004', otp: permOtp.body.data.devOtp },
    });
    const permFd = new FormData();
    permFd.append('verificationToken', permVerify.body.data.verificationToken);
    permFd.append('latitude', String(nearLat));
    permFd.append('longitude', String(nearLng));
    permFd.append('accuracyMeters', '8');
    permFd.append('consent', 'true');
    permFd.append('action', 'auto');
    permFd.append('selfie', fileFrom(selfie, 'selfie.jpg'));
    permFd.append('workplace', fileFrom(matchingBackground, 'workplace.jpg'));
    const permSubmit = await call('POST', '/public/attendance/submit', { formData: permFd });
    check(
      'attendance can be marked with the permanent code',
      permSubmit.status === 201,
      permSubmit.body?.error?.message || permSubmit.body?.data?.action
    );

    // Rotation is the only way to retire a leaked permanent code.
    const rotated = await call('POST', '/qr/primary/rotate', {
      token: adminToken,
      body: { officeLocation: String(office._id) },
    });
    check('an admin can rotate the permanent code', rotated.status === 201);
    check(
      'rotation issues a different code',
      rotated.body?.data?.code !== primary1.body?.data?.code,
      `${primary1.body?.data?.code} -> ${rotated.body?.data?.code}`
    );
    check('the replacement is also permanent', rotated.body?.data?.expiresAt === null);

    const oldAfterRotate = await call('GET', `/public/session/${permToken}`);
    check(
      'the rotated-out code stops working immediately',
      oldAfterRotate.status === 410,
      oldAfterRotate.body?.error?.code
    );

    const stillOne = await QrCode.countDocuments({
      officeLocation: office._id,
      isPermanent: true,
      revokedAt: null,
    });
    check('still exactly one live permanent code after rotation', stillOne === 1, `count=${stillOne}`);

    // ── 12. Photo access control ───────────────────────────────────────
    step('Attendance photos are not publicly readable');
    const selfieKey = stored.clockIn.selfieStorageKey;
    const anon = await fetch(`http://127.0.0.1:${PORT}/api/files/${selfieKey}`);
    check('fetching a selfie without a session is refused (401)', anon.status === 401, `status ${anon.status}`);

    const asAdmin = await fetch(`http://127.0.0.1:${PORT}/api/files/${selfieKey}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    check('an admin can read the selfie', asAdmin.status === 200, asAdmin.headers.get('content-type'));
    check(
      'the image is served with private caching',
      /private/.test(asAdmin.headers.get('cache-control') || ''),
      asAdmin.headers.get('cache-control')
    );

    const traversal = await fetch(`http://127.0.0.1:${PORT}/api/files/selfies/..%2F..%2F.env`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    check('a path-traversal attempt is refused', traversal.status >= 400, `status ${traversal.status}`);

    // An employee must not be able to read a colleague's selfie.
    const empLogin = await call('POST', '/auth/login', {
      body: { email: 'arjun@genierealty.co', password: 'Employee@12345' },
    });
    const empToken = empLogin.body?.data?.token;
    check('the seeded employee can sign in', empLogin.status === 200);

    const mismatchStored = await Attendance.findById(mismatch.body.data.attendanceId).lean();
    const othersSelfie = mismatchStored?.clockIn?.selfieStorageKey;
    const crossRead = await fetch(`http://127.0.0.1:${PORT}/api/files/${othersSelfie}`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    check(
      "an employee cannot read a colleague's attendance selfie",
      crossRead.status === 404 || crossRead.status === 403,
      `status ${crossRead.status}`
    );

    const ownRead = await fetch(`http://127.0.0.1:${PORT}/api/files/${selfieKey}`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    check('an employee can read their own attendance selfie', ownRead.status === 200, `status ${ownRead.status}`);

    // ── 13. Role separation ────────────────────────────────────────────
    step('Role separation');
    const empOnAdmin = await call('GET', '/dashboard/admin', { token: empToken });
    check('an employee cannot open the admin dashboard (403)', empOnAdmin.status === 403);

    const empGenerateQr = await call('POST', '/qr/generate', {
      token: empToken,
      body: { officeLocation: String(office._id), validityMinutes: 10 },
    });
    check('an employee cannot generate QR codes (403)', empGenerateQr.status === 403);

    const empSeesOthers = await call('GET', `/attendance?employee=${other._id}`, { token: empToken });
    check(
      "an employee cannot list a colleague's attendance (403)",
      empSeesOthers.status === 403,
      empSeesOthers.body?.error?.code
    );

    // ── 14. Dashboards reflect the new punch ───────────────────────────
    step('Dashboards reflect the new attendance');
    const dash = await call('GET', '/dashboard/admin', { token: adminToken });
    check('admin dashboard loads with 200', dash.status === 200);
    check(
      'present-today count includes the new clock-in',
      dash.body?.data?.kpis?.presentToday >= 1,
      `presentToday=${dash.body?.data?.kpis?.presentToday}`
    );
    check(
      'the pending-verification queue picked up the flagged punch',
      dash.body?.data?.kpis?.pendingVerification >= 1,
      `pending=${dash.body?.data?.kpis?.pendingVerification}`
    );
    check(
      'the activity feed lists the employee',
      (dash.body?.data?.recentActivity || []).some((r) => r.employeeId === 'GR-1001')
    );
    check('the 7-day trend is populated', (dash.body?.data?.trend || []).length === 7);

    const empDash = await call('GET', '/dashboard/employee', { token: empToken });
    check('employee dashboard loads with 200', empDash.status === 200);
    check('it shows today as clocked in', empDash.body?.data?.today?.hasClockIn === true);
    check('it offers clock-out as the next action', empDash.body?.data?.today?.nextAction === 'clock_out');
    check(
      'monthly statistics are computed',
      Number(empDash.body?.data?.month?.presentDays) > 0,
      `present=${empDash.body?.data?.month?.presentDays}, ` +
        `rate=${empDash.body?.data?.month?.attendancePercentage}%`
    );

    // ── 15. Admin review of the flagged punch ──────────────────────────
    step('Admin approval of a flagged punch');
    const queue = await call('GET', '/attendance/pending', { token: adminToken });
    check('the approval queue loads', queue.status === 200, `${queue.body?.meta?.total} pending`);
    check('the queue includes the mismatched punch', (queue.body?.data || []).some((r) => r.id === mismatch.body.data.attendanceId));

    const approve = await call('POST', `/attendance/${mismatch.body.data.attendanceId}/review`, {
      token: adminToken,
      body: { decision: 'approve', note: 'Verified with the site supervisor by phone.' },
    });
    check('an admin can approve a flagged punch', approve.status === 200);
    check('the record becomes verified', approve.body?.data?.verificationStatus === 'verified');

    // ── 16. Clock-out ──────────────────────────────────────────────────
    step('Clock-out completes the day');
    const qrOut = await call('POST', '/qr/generate', {
      token: adminToken,
      body: {
        officeLocation: String(office._id),
        sessionLabel: 'E2E Evening Session',
        purpose: 'clock_out',
        validityMinutes: 10,
      },
    });
    const qrTokenOut = String(qrOut.body.data.attendanceUrl).split('/attend/')[1];

    const otpOut = await call('POST', '/public/otp/request', {
      body: { token: qrTokenOut, identifier: '9820011001' }, // by mobile this time
    });
    check('an employee can also identify by mobile number', otpOut.status === 200);

    const verifyOut = await call('POST', '/public/otp/verify', {
      body: { token: qrTokenOut, identifier: '9820011001', otp: otpOut.body.data.devOtp },
    });
    check('the clock-out QR plans a clock-out', verifyOut.body?.data?.plannedAction === 'clock_out');

    const fdOut = new FormData();
    fdOut.append('verificationToken', verifyOut.body.data.verificationToken);
    fdOut.append('latitude', String(nearLat));
    fdOut.append('longitude', String(nearLng));
    fdOut.append('accuracyMeters', '7');
    fdOut.append('consent', 'true');
    fdOut.append('action', 'auto');
    fdOut.append('selfie', fileFrom(selfie, 'selfie.jpg'));
    fdOut.append('workplace', fileFrom(matchingBackground, 'workplace.jpg'));

    const outRes = await call('POST', '/public/attendance/submit', { formData: fdOut });
    check('clock-out is accepted', outRes.status === 201, outRes.body?.error?.message || '');
    check('it was recorded as a clock-out', outRes.body?.data?.action === 'clock_out');
    check(
      'working hours were computed',
      outRes.body?.data?.workingMinutes >= 0 && Boolean(outRes.body?.data?.workingHoursLabel),
      outRes.body?.data?.workingHoursLabel
    );

    const finalDoc = await Attendance.findById(result.attendanceId).lean();
    check('the same day record now holds both punches', Boolean(finalDoc?.clockIn && finalDoc?.clockOut));
    check(
      'still exactly one record for the day',
      (await Attendance.countDocuments({ employee: employee._id, date: finalDoc.date })) === 1
    );

    const thirdPunch = await call('POST', '/public/otp/request', {
      body: { token: qrTokenOut, identifier: '9820011001' },
    });
    if (thirdPunch.status === 200) {
      const v3 = await call('POST', '/public/otp/verify', {
        body: { token: qrTokenOut, identifier: '9820011001', otp: thirdPunch.body.data.devOtp },
      });
      check(
        'a third punch is refused because the day is complete',
        Boolean(v3.body?.data?.actionNote) || v3.status >= 400,
        v3.body?.data?.actionNote || v3.body?.error?.code
      );
    }

    // ── 17. Reports ────────────────────────────────────────────────────
    step('Reports');
    const report = await call('GET', '/attendance/report', { token: adminToken });
    check('the attendance report loads', report.status === 200);
    check('it has one row per employee with attendance', (report.body?.data?.rows || []).length > 0, `${report.body?.data?.rows?.length} rows`);
    check('it totals working hours', Number(report.body?.data?.totals?.totalWorkingHours) > 0, `${report.body?.data?.totals?.totalWorkingHours} h`);

    const csv = await fetch(`${BASE}/attendance/report.csv`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const csvText = await csv.text();
    check('the CSV export downloads', csv.status === 200, csv.headers.get('content-type'));
    check('the CSV has a header row and data', csvText.split('\n').length > 1 && csvText.includes('Employee ID'));

    // ── 18. Detail views that resolve a reference inside a sub-document ─
    // These two are the only places the app reads a reference held *inside*
    // an embedded document. Mongoose could populate straight through it;
    // PostgREST cannot embed through a jsonb column, so both now go via
    // src/db/hydrate.js. Checked here because a silent failure would leave
    // a bare id where the UI expects a name.
    step('Detail views resolve embedded references');
    const attDetail = await call(
      'GET',
      `/attendance/${mismatch.body.data.attendanceId}`,
      { token: adminToken }
    );
    check('a single attendance record loads', attDetail.status === 200);
    const inRef = attDetail.body?.data?.clockIn?.background?.reference;
    check(
      'the matched background reference is resolved, not left as an id',
      Boolean(inRef) && typeof inRef === 'object' && typeof inRef.name === 'string',
      typeof inRef === 'object' ? inRef?.name : `got ${typeof inRef}`
    );
    check(
      'it carries only the requested fields',
      typeof inRef === 'object' && inRef !== null
        ? Object.keys(inRef).sort().join(',') === '_id,imageUrl,name'
        : false,
      typeof inRef === 'object' && inRef !== null ? Object.keys(inRef).join(',') : ''
    );
    // The storage key is internal and deliberately never serialised; what the
    // response carries beside the reference is the servable selfie URL.
    check(
      'the selfie URL beside it survives hydration',
      Boolean(attDetail.body?.data?.clockIn?.selfieUrl),
      attDetail.body?.data?.clockIn?.selfieUrl
    );

    const qrDetail = await call('GET', `/qr/${qrGen.body.data.id}`, { token: adminToken });
    check('a single QR code loads', qrDetail.status === 200);
    const usages = qrDetail.body?.data?.usages || [];
    check('the QR code reports its usages', usages.length > 0, `${usages.length} usage(s)`);
    check(
      'each usage resolves to the employee who scanned it',
      usages.length > 0 &&
        usages.every(
          (u) => u.employee && typeof u.employee === 'object' && typeof u.employee.name === 'string'
        ),
      usages.map((u) => u.employee?.employeeId || '?').join(', ')
    );

    // ── 19. Audit trail ────────────────────────────────────────────────
    step('Audit trail');
    const audit = await call('GET', '/audit?limit=100', { token: adminToken });
    check('audit log loads', audit.status === 200, `${audit.body?.meta?.total} entries`);
    const actions = new Set((audit.body?.data || []).map((a) => a.action));
    check('the clock-in was audited', actions.has('attendance.clock_in'), [...actions].slice(0, 6).join(', '));
    check('the QR generation was audited', actions.has('qr.generate'));
    check('the failed sign-in was audited', (audit.body?.data || []).some((a) => a.action === 'auth.login' && a.outcome === 'failure'));
  } catch (err) {
    failed += 1;
    failures.push(`unexpected error: ${err.message}`);
    console.error(`\n${C.red}  Unexpected error:${C.reset}`, err.message);
    console.error(C.dim + (err.stack || '').split('\n').slice(1, 5).join('\n') + C.reset);
  } finally {
    await cleanup();
  }

  // ── Summary ────────────────────────────────────────────────────────
  const line = '─'.repeat(62);
  console.log(`\n${line}`);
  if (failed === 0) {
    console.log(
      `${C.green}${C.bold}  ALL ${passed} CHECKS PASSED${C.reset}\n` +
        `  The full pipeline works: QR generation -> scan -> OTP -> selfie ->\n` +
        `  background match -> geofence -> attendance -> dashboard, and every\n` +
        `  gate refuses what it should.`
    );
  } else {
    console.log(
      `${C.red}${C.bold}  ${failed} CHECK${failed === 1 ? '' : 'S'} FAILED${C.reset}  ` +
        `${C.dim}(${passed} passed)${C.reset}`
    );
    for (const f of failures) console.log(`    ${C.red}·${C.reset} ${f}`);
  }
  console.log(`${line}\n`);

  process.exit(failed === 0 ? 0 : 1);
}

run();
