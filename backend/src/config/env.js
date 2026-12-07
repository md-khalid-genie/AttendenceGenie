'use strict';

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const bool = (v, def = false) => {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
};
const num = (v, def) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
};
const list = (v, def = []) =>
  v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : def;

const NODE_ENV = process.env.NODE_ENV || 'development';
const isProd = NODE_ENV === 'production';

/**
 * Secrets must be explicit in production. In development we fall back to a
 * fixed dev value so `npm run dev` works on a fresh clone, but we refuse to
 * boot a production server on guessable secrets.
 */
function secret(name, devFallback) {
  const v = process.env[name];
  if (v && v.length >= 16 && !v.startsWith('change_me')) return v;
  if (isProd) {
    throw new Error(
      `[config] ${name} is missing or insecure. Set a long random value in .env — ` +
        `generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
    );
  }
  return devFallback;
}

const config = {
  env: NODE_ENV,
  isProd,
  port: num(process.env.PORT, 5000),

  jwt: {
    secret: secret('JWT_SECRET', 'dev-only-jwt-secret-do-not-use-in-production'),
    expiresIn: process.env.JWT_EXPIRES_IN || '12h',
  },
  verification: {
    secret: secret('VERIFICATION_JWT_SECRET', 'dev-only-verification-secret-change-me'),
    ttlMinutes: num(process.env.VERIFICATION_TOKEN_TTL_MINUTES, 10),
  },
  qr: {
    secret: secret('QR_JWT_SECRET', 'dev-only-qr-secret-change-me'),
    defaultValidityMinutes: num(process.env.DEFAULT_QR_VALIDITY_MINUTES, 10),
  },

  frontendUrl: (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, ''),
  corsOrigins: list(process.env.CORS_ORIGINS, [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]),

  attendance: {
    /**
     * How an employee proves who they are at the start of the flow.
     *
     *   otp    - they type their ID or mobile and confirm a one-time code sent
     *            to the number HR holds. Possession of that handset is the
     *            proof. This is the default.
     *   roster - they pick their name from a list, like a shared kiosk
     *            terminal. There is NO identity proof: anyone holding the QR
     *            link can submit as anyone. The selfie becomes the only
     *            identity evidence, reviewable after the fact, and the staff
     *            list is readable by anyone who scans the code.
     *
     * Roster mode is a deliberate trade for speed on a shared device. Do not
     * enable it on a code that leaves the premises.
     */
    identityMode:
      (process.env.ATTENDANCE_IDENTITY_MODE || 'otp').toLowerCase() === 'roster'
        ? 'roster'
        : 'otp',
    /**
     * Whether the employee must also photograph their surroundings, which is
     * then compared with the approved workplace reference images.
     *
     * Switching this off removes the weakest of the three checks — a photo of
     * a photo already defeated it — and leaves the geofence as the gate that
     * proves presence, with the selfie as the evidence trail. It also means
     * `background.status` is recorded as 'skipped' rather than scored.
     */
    requireWorkplacePhoto: bool(process.env.ATTENDANCE_REQUIRE_WORKPLACE_PHOTO, true),
    /**
     * Whether being inside the geofence is a *condition* of marking
     * attendance, or merely something recorded about it.
     *
     * true  - outside the fence, or with no fix, nothing is written at all.
     * false - permission is still requested and whatever comes back is
     *         stored, but a refusal or a distant fix no longer blocks the
     *         submission; the punch is flagged for review instead.
     *
     * Switching this off removes the last check that proves the employee was
     * physically present. What remains is the selfie, as after-the-fact
     * evidence. Appropriate for a fixed kiosk whose position is guaranteed by
     * the hardware not moving; not for a code carried on personal phones.
     */
    requireLocation: bool(process.env.ATTENDANCE_REQUIRE_LOCATION, true),
    defaultGeofenceRadius: num(process.env.DEFAULT_GEOFENCE_RADIUS_METERS, 150),
    maxLocationAccuracy: num(process.env.MAX_LOCATION_ACCURACY_METERS, 100),
    fullDayMinutes: num(process.env.FULL_DAY_MINUTES, 480),
    halfDayMinutes: num(process.env.HALF_DAY_MINUTES, 240),
  },

  /**
   * Development-only escape hatch so the flow can be exercised away from the
   * registered office. Two independent conditions must hold, and the
   * production one cannot be overridden from the env file — the same shape as
   * otp.exposeInResponse. Any attendance recorded this way is flagged as a
   * test record and routed to manual review; it is never counted as verified.
   */
  devBypass: {
    location: !isProd && bool(process.env.ALLOW_TEST_BYPASS, false),
  },

  background: {
    passThreshold: num(process.env.BACKGROUND_PASS_THRESHOLD, 0.72),
    reviewThreshold: num(process.env.BACKGROUND_REVIEW_THRESHOLD, 0.5),
    required: bool(process.env.BACKGROUND_REQUIRED, true),
  },

  otp: {
    length: num(process.env.OTP_LENGTH, 6),
    ttlMinutes: num(process.env.OTP_TTL_MINUTES, 5),
    maxAttempts: num(process.env.OTP_MAX_ATTEMPTS, 5),
    resendCooldownSeconds: num(process.env.OTP_RESEND_COOLDOWN_SECONDS, 30),
    // Never expose the OTP over HTTP in production, whatever the env file says.
    exposeInResponse: !isProd && bool(process.env.OTP_EXPOSE_IN_RESPONSE, true),
  },

  sms: {
    provider: (process.env.SMS_PROVIDER || 'console').toLowerCase(),
    twilio: {
      accountSid: process.env.TWILIO_ACCOUNT_SID || '',
      authToken: process.env.TWILIO_AUTH_TOKEN || '',
      from: process.env.TWILIO_FROM_NUMBER || '',
    },
    msg91: {
      authKey: process.env.MSG91_AUTH_KEY || '',
      templateId: process.env.MSG91_TEMPLATE_ID || '',
      senderId: process.env.MSG91_SENDER_ID || '',
    },
  },

  email: {
    provider: (process.env.EMAIL_PROVIDER || 'console').toLowerCase(),
    fromName: process.env.EMAIL_FROM_NAME || 'Genie Attendance',
    host: process.env.EMAIL_HOST || 'smtp.gmail.com',
    port: num(process.env.EMAIL_PORT, 587),
    user: process.env.EMAIL_USER || '',
    password: process.env.EMAIL_PASSWORD || '',
    adminEmail: process.env.ADMIN_EMAIL || '',
    otpViaEmail: bool(process.env.OTP_VIA_EMAIL, false),
  },

  /**
   * Supabase PostgreSQL is the only database. The DB_DRIVER switch that used
   * to select between this and MongoDB is gone along with the Mongoose
   * models; a stale `DB_DRIVER=mongo` in .env is now simply ignored rather
   * than selecting a driver that no longer exists.
   */
  supabase: {
    url: process.env.SUPABASE_URL || '',
    anonKey: process.env.SUPABASE_ANON_KEY || '',
    // Bypasses Row Level Security. Server-side only, never in the frontend.
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  },

  storage: {
    driver: (process.env.STORAGE_DRIVER || 'local').toLowerCase(),
    uploadDir: path.resolve(__dirname, '../../', process.env.UPLOAD_DIR || 'uploads'),
    maxUploadBytes: num(process.env.MAX_UPLOAD_SIZE_MB, 8) * 1024 * 1024,
    cloudinary: {
      cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
      apiKey: process.env.CLOUDINARY_API_KEY || '',
      apiSecret: process.env.CLOUDINARY_API_SECRET || '',
      folder: process.env.CLOUDINARY_FOLDER || 'genie-attendance',
    },
  },

  seed: {
    adminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@genierealty.co',
    adminPassword: process.env.SEED_ADMIN_PASSWORD || 'Admin@12345',
    companyName: process.env.SEED_COMPANY_NAME || 'Genie Realty',
  },
};

module.exports = config;
