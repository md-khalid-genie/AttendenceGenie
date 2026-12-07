import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Building2,
  Camera,
  CheckCircle2,
  Clock,
  Crosshair,
  Fingerprint,
  FlaskConical,
  SkipForward,
  Image as ImageIcon,
  Lock,
  MapPin,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Timer,
  XCircle,
} from 'lucide-react';
import { verifyApi } from '../../services/api';
import {
  useGeolocation,
  distanceMeters,
  GEO_STATUS,
  diagnoseLocationDenial,
} from '../../hooks/useGeolocation';
import { isSecureContextAvailable } from '../../hooks/useCamera';
import CameraCapture from '../../components/verify/CameraCapture';
import StepIndicator from '../../components/verify/StepIndicator';
import LocationTracker from '../../components/verify/LocationTracker';
import EmployeePicker from '../../components/verify/EmployeePicker';
import { Alert, Button, Field, Input, Spinner } from '../../components/ui';
import { formatDateKey, formatDistance, formatScore } from '../../utils/format';

/**
 * The employee-facing attendance flow — the screen a QR scan opens.
 *
 * Mobile-first and deliberately linear: one decision per screen, every
 * permission prompt announced before it happens, and every refusal explained
 * in terms of what to do next. None of these checks are security boundaries on
 * their own; the server re-validates all of them on submit. What this screen
 * owes the employee is honesty about *why* something was refused.
 */

const STEP_DEFS = {
  identify: { key: 'identify', short: 'Identify', label: 'Identify yourself' },
  select: { key: 'identify', short: 'Who', label: 'Select your name' },
  otp: { key: 'otp', short: 'Verify', label: 'Verify your mobile number' },
  selfie: { key: 'selfie', short: 'Selfie', label: 'Take a live selfie' },
  workplace: { key: 'workplace', short: 'Workplace', label: 'Photograph your surroundings' },
  location: { key: 'location', short: 'Location', label: 'Confirm your location' },
  submit: { key: 'submit', short: 'Submit', label: 'Submit your attendance' },
};

/**
 * The rail mirrors `session.steps`, which the server builds from the gates it
 * actually enforces. Deriving it here instead would let the two drift and
 * show the employee a step that never arrives.
 */
const stepsFor = (session) => {
  const keys = session?.steps?.length
    ? session.steps
    : ['identify', 'otp', 'selfie', 'workplace', 'location', 'submit'];

  return keys.map((key) =>
    key === 'identify' && session?.identityMode === 'roster'
      ? STEP_DEFS.select
      : STEP_DEFS[key]
  );
};

/** Non-identifying device characteristics, recorded for the security audit. */
function deviceFingerprint() {
  const parts = [
    navigator.userAgent,
    navigator.language,
    `${screen.width}x${screen.height}x${screen.colorDepth}`,
    new Date().getTimezoneOffset(),
    navigator.hardwareConcurrency || 0,
  ].join('|');

  // djb2 — short, stable, and not reversible into the inputs.
  let hash = 5381;
  for (let i = 0; i < parts.length; i += 1) {
    hash = ((hash << 5) + hash + parts.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function useCountdown(expiresAt) {
  const [seconds, setSeconds] = useState(() =>
    expiresAt ? Math.max(0, Math.floor((new Date(expiresAt) - Date.now()) / 1000)) : null
  );

  useEffect(() => {
    if (!expiresAt) return undefined;
    const tick = () =>
      setSeconds(Math.max(0, Math.floor((new Date(expiresAt) - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  return seconds;
}

const mmss = (s) =>
  s == null ? '—' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export default function AttendanceVerify() {
  const { token } = useParams();

  // ── Session ──────────────────────────────────────────────────────
  const [session, setSession] = useState(null);
  const [sessionError, setSessionError] = useState(null);
  const [loadingSession, setLoadingSession] = useState(true);

  // ── Flow ─────────────────────────────────────────────────────────
  const [stepKey, setStepKey] = useState('identify');
  const [consent, setConsent] = useState(false);

  const [identifier, setIdentifier] = useState('');
  // Roster mode
  const [roster, setRoster] = useState([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const [otpInfo, setOtpInfo] = useState(null);
  // Stored as a fixed ISO instant rather than derived each render, so the
  // countdown's effect dependency is stable and its interval isn't torn down
  // and rebuilt on every keystroke.
  const [otpExpiresAt, setOtpExpiresAt] = useState(null);
  const [otp, setOtp] = useState('');
  const [verified, setVerified] = useState(null);

  const [selfie, setSelfie] = useState(null);
  const [workplace, setWorkplace] = useState(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uploadPercent, setUploadPercent] = useState(0);
  const [result, setResult] = useState(null);
  // Set only by the development skip control; the server decides whether to
  // honour it.
  const [bypassLocation, setBypassLocation] = useState(false);
  // Why location was refused, worked out only once it actually is.
  const [geoDiagnosis, setGeoDiagnosis] = useState(null);

  const [resendIn, setResendIn] = useState(0);
  const otpInputRef = useRef(null);

  const secure = isSecureContextAvailable();
  const qrSeconds = useCountdown(session?.qr?.expiresAt);
  const otpSeconds = useCountdown(otpExpiresAt);

  // The server owns the accuracy requirement; fall back to its default only
  // until the session has loaded.
  const accuracyLimit = session?.devBypass?.maxAccuracyMeters ?? 100;
  const bypassAvailable = Boolean(session?.devBypass?.location);
  const rosterMode = session?.identityMode === 'roster';
  // Default true until the session loads, so we never skip a required gate
  // on a slow connection.
  const needsWorkplacePhoto = session?.requirements?.backgroundPhoto !== false;
  /**
   * Whether being inside the geofence is a condition of submitting. When it
   * is not, location is still requested and recorded — a refusal simply no
   * longer blocks the employee, and the punch goes for review instead.
   */
  const locationRequired = session?.requirements?.location !== false;

  const geo = useGeolocation({ requiredAccuracyMeters: accuracyLimit });

  const steps = stepsFor(session);
  const stepIndex = steps.findIndex((s) => s.key === stepKey);

  /**
   * Everything the submit screen needs. Computed once so the guard and its
   * fallback can never disagree — showing an empty card because one of these
   * was missing is exactly the bug this replaces.
   */
  const submitReady = Boolean(
    verified &&
      selfie &&
      (!needsWorkplacePhoto || workplace) &&
      (geo.position || !locationRequired)
  );

  /**
   * Start tracking as soon as the location step opens, and stop when it is
   * left. Waiting for a button press here only adds a tap: the employee has
   * already consented to location on the first screen.
   */
  useEffect(() => {
    if (stepKey !== 'location') {
      geo.stopTracking();
      return undefined;
    }
    geo.startTracking();
    return () => geo.stopTracking();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey]);

  // Diagnose a refusal as soon as one happens, so the screen can explain the
  // real cause rather than offering generic permission advice.
  useEffect(() => {
    if (!geo.isDenied && geo.status !== GEO_STATUS.UNAVAILABLE) return;
    let cancelled = false;
    diagnoseLocationDenial().then((d) => {
      if (!cancelled) setGeoDiagnosis(d);
    });
    return () => {
      cancelled = true;
    };
  }, [geo.isDenied, geo.status]);

  // Inside the fence with a trustworthy fix, there is nothing left to decide —
  // move on rather than making them tap Continue.
  useEffect(() => {
    if (stepKey !== 'location' || !geo.isReady || !geo.position) return;
    if (!verified?.office) return;
    const d = distanceMeters(
      geo.position.latitude,
      geo.position.longitude,
      verified.office.latitude,
      verified.office.longitude
    );
    if (d <= verified.office.geofenceRadiusMeters) {
      // Just long enough for the green "you are at your workplace" state to
      // register before the screen changes.
      const t = setTimeout(() => setStepKey('submit'), 600);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [stepKey, geo.isReady, geo.position, verified]);

  // ── Load the QR session ──────────────────────────────────────────
  const loadSession = useCallback(async () => {
    setLoadingSession(true);
    setSessionError(null);
    try {
      const res = await verifyApi.session(token);
      setSession(res.data);
    } catch (err) {
      setSessionError(err);
    } finally {
      setLoadingSession(false);
    }
  }, [token]);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  // In roster mode the staff list is the first thing the employee needs, so
  // fetch it as soon as the session confirms the mode.
  useEffect(() => {
    if (session?.identityMode !== 'roster') return undefined;
    let cancelled = false;
    setRosterLoading(true);
    (async () => {
      try {
        const res = await verifyApi.roster(token);
        if (!cancelled) setRoster(res.data.employees || []);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setRosterLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [session?.identityMode, token]);

  // Resend cooldown ticker
  useEffect(() => {
    if (resendIn <= 0) return undefined;
    const timer = setInterval(() => setResendIn((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(timer);
  }, [resendIn]);

  // Release captured blobs if the employee abandons the page mid-flow.
  useEffect(
    () => () => {
      if (selfie?.previewUrl) URL.revokeObjectURL(selfie.previewUrl);
      if (workplace?.previewUrl) URL.revokeObjectURL(workplace.previewUrl);
    },
    [selfie, workplace]
  );

  // ── Live distance readout ────────────────────────────────────────
  const liveDistance = useMemo(() => {
    if (!geo.position || !verified?.office) return null;
    return distanceMeters(
      geo.position.latitude,
      geo.position.longitude,
      verified.office.latitude,
      verified.office.longitude
    );
  }, [geo.position, verified]);

  const withinFence =
    liveDistance != null &&
    verified?.office &&
    liveDistance <= verified.office.geofenceRadiusMeters + (geo.position?.accuracyMeters || 0);

  // ── Actions ──────────────────────────────────────────────────────

  /** Roster mode: exchange the chosen employee for a verification token. */
  const confirmSelection = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await verifyApi.identify(token, selectedEmployee);
      setVerified(res.data);
      if (!res.data.plannedAction && res.data.actionNote) {
        setError(res.data.actionNote);
        return;
      }
      setStepKey('selfie');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const requestOtp = async ({ resend = false } = {}) => {
    setError('');
    setBusy(true);
    try {
      const res = await verifyApi.requestOtp(token, identifier.trim());
      setOtpInfo(res.data);
      setOtpExpiresAt(
        new Date(Date.now() + (res.data.expiresInSeconds || 300) * 1000).toISOString()
      );
      setOtp('');
      setResendIn(res.data.resendAfterSeconds || 30);
      setStepKey('otp');
      // Focus the code field so the employee can type straight away.
      setTimeout(() => otpInputRef.current?.focus(), 80);
    } catch (err) {
      setError(err.message);
      if (resend) setResendIn(30);
    } finally {
      setBusy(false);
    }
  };

  const submitOtp = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await verifyApi.verifyOtp(token, identifier.trim(), otp.trim());
      setVerified(res.data);
      // The server already knows whether this will be a clock-in or
      // clock-out, and whether it is possible at all.
      if (!res.data.plannedAction && res.data.actionNote) {
        setError(res.data.actionNote);
        return;
      }
      setStepKey('selfie');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const requestLocation = async () => {
    setError('');
    await geo.request({ timeoutMs: 22000 });
  };

  const submitAttendance = async () => {
    setError('');
    setBusy(true);
    setUploadPercent(0);

    try {
      const fd = new FormData();
      fd.append('verificationToken', verified.verificationToken);
      // Omit the coordinates entirely when there is no fix. Sending 0,0 or a
      // guess would be recorded as a real position.
      if (geo.position) {
        fd.append('latitude', String(geo.position.latitude));
        fd.append('longitude', String(geo.position.longitude));
        fd.append('accuracyMeters', String(Math.round(geo.position.accuracyMeters)));
      } else {
        fd.append('locationUnavailableReason', geo.error || 'Location was not shared');
      }
      fd.append('action', 'auto');
      fd.append('consent', 'true');
      fd.append('platform', navigator.platform || '');
      fd.append('deviceFingerprint', deviceFingerprint());
      if (bypassLocation) fd.append('bypassLocation', 'true');
      fd.append('selfie', selfie.blob, 'selfie.jpg');
      if (workplace) fd.append('workplace', workplace.blob, 'workplace.jpg');

      const res = await verifyApi.submit(fd, (e) => {
        if (e.total) setUploadPercent(Math.round((e.loaded / e.total) * 100));
      });
      setResult(res.data);
      setStepKey('done');
    } catch (err) {
      setError(err.message);
      // A consumed session cannot be retried — send them back to the start.
      if (['SESSION_ALREADY_USED', 'VERIFICATION_EXPIRED'].includes(err.code)) {
        setVerified(null);
        setOtpInfo(null);
        setOtpExpiresAt(null);
        setStepKey('identify');
      }
    } finally {
      setBusy(false);
      setUploadPercent(0);
    }
  };

  // ── Shells ───────────────────────────────────────────────────────

  if (loadingSession) {
    return (
      <Shell>
        <div className="verify-card p-10 text-center">
          <Spinner size={28} className="mx-auto" />
          <p className="mt-4 text-sm font-medium text-slateish-600">
            Checking this QR code…
          </p>
        </div>
      </Shell>
    );
  }

  if (sessionError) {
    const expired = ['QR_EXPIRED', 'QR_REVOKED', 'QR_DISABLED', 'QR_EXHAUSTED'].includes(
      sessionError.code
    );
    return (
      <Shell>
        <div className="verify-card p-7 text-center">
          <span
            className={`mx-auto flex h-16 w-16 items-center justify-center rounded-2xl ${
              expired ? 'bg-warning-soft text-warning' : 'bg-danger-soft text-danger'
            }`}
          >
            {expired ? <Timer size={28} /> : <XCircle size={28} />}
          </span>
          <h1 className="mt-5 text-xl font-bold text-navy-900">
            {expired ? 'This QR code is no longer valid' : 'We could not read this QR code'}
          </h1>
          <p className="mt-2 text-[0.88rem] leading-relaxed text-slateish-600">
            {sessionError.message}
          </p>
          <div className="mt-6 rounded-xl bg-slateish-100 p-4 text-left">
            <p className="text-[0.8rem] font-semibold text-navy-900">What to do</p>
            <ul className="mt-2 space-y-1.5 text-[0.8rem] text-slateish-600">
              <li>· Scan the QR code currently displayed at your workplace.</li>
              <li>· Codes expire after a few minutes for security.</li>
              <li>· If it still fails, ask your HR administrator for a fresh code.</li>
            </ul>
          </div>
          <Button
            variant="secondary"
            icon={RefreshCw}
            block
            className="mt-5"
            onClick={loadSession}
          >
            Try this code again
          </Button>
        </div>
      </Shell>
    );
  }

  // ── Success ──────────────────────────────────────────────────────
  if (stepKey === 'done' && result) {
    return <SuccessScreen result={result} company={session.company} />;
  }

  // ── Main flow ────────────────────────────────────────────────────
  return (
    <Shell>
      {/* Brand header with the live QR validity countdown. */}
      <div className="w-full max-w-md px-5 pb-4 pt-7">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-white">
              <QrCode size={19} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-[0.95rem] font-bold text-white">
                {session.company}
              </p>
              <p className="truncate text-[0.7rem] text-navy-300">
                {session.qr.sessionLabel}
              </p>
            </div>
          </div>
          {/* A permanent office code reports no countdown; showing "00:00"
              there would read as expired. */}
          {qrSeconds != null && (
            <div
              className={`shrink-0 rounded-xl px-2.5 py-1.5 text-center ${
                qrSeconds > 120
                  ? 'bg-white/10'
                  : qrSeconds > 30
                  ? 'bg-warning/20'
                  : 'bg-danger/25'
              }`}
            >
              <p className="text-[0.6rem] font-semibold uppercase tracking-wide text-navy-200">
                Expires in
              </p>
              <p className="text-sm font-bold tnum text-white">{mmss(qrSeconds)}</p>
            </div>
          )}
        </div>
      </div>

      <div className="verify-card mx-auto">
        <StepIndicator steps={steps} currentIndex={Math.max(0, stepIndex)} />

        <div className="border-t border-slateish-200 px-5 py-6">
          {/* A page served over plain HTTP cannot use the camera or GPS at
              all. Saying so up front saves the employee from two confusing
              permission failures. */}
          {!secure && (
            <div className="mb-5">
              <Alert variant="danger" title="This page is not secure" icon={Lock}>
                Your browser blocks the camera and location on insecure pages, so
                attendance cannot be marked here. The address must start with{' '}
                <strong>https://</strong>. Please tell your HR administrator — the
                attendance site needs to be served over HTTPS.
              </Alert>
            </div>
          )}

          {qrSeconds === 0 && (
            <div className="mb-5">
              <Alert variant="warning" title="This code has expired" icon={Timer}>
                Scan the current QR code at your workplace to start again.
              </Alert>
            </div>
          )}

          {error && (
            <div className="mb-5">
              <Alert variant="danger" icon={AlertTriangle}>
                {error}
              </Alert>
            </div>
          )}

          {/* ── Step 1: identify ──────────────────────────────── */}
          {stepKey === 'identify' && (
            <div>
              <h2 className="text-lg font-bold text-navy-900">
                Mark attendance at {session.office.name}
              </h2>
              <p className="mt-1 text-[0.85rem] leading-relaxed text-slateish-600">
                {rosterMode
                  ? 'Find your name in the list below, then take a selfie and share your location.'
                  : "Enter your employee ID or the mobile number registered with HR. We'll send a one-time code to confirm it's you."}
              </p>

              <div className="mt-5">
                {rosterMode ? (
                  <Field label="Your name" required>
                    {rosterLoading ? (
                      <div className="flex items-center gap-3 rounded-xl border border-slateish-200 px-3.5 py-3.5">
                        <Spinner size={18} />
                        <span className="text-[0.88rem] text-slateish-500">
                          Loading the staff list…
                        </span>
                      </div>
                    ) : (
                      <EmployeePicker
                        employees={roster}
                        value={selectedEmployee}
                        onChange={setSelectedEmployee}
                        disabled={busy}
                      />
                    )}
                  </Field>
                ) : (
                  <Field label="Employee ID or mobile number" required>
                    <div className="relative">
                      <Fingerprint
                        size={16}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slateish-400"
                      />
                      <Input
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        placeholder="GR-1001 or 9820011001"
                        autoComplete="off"
                        autoCapitalize="characters"
                        enterKeyHint="next"
                        className="pl-9 text-[1.02rem]"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && identifier.trim() && consent) requestOtp();
                        }}
                      />
                    </div>
                  </Field>
                )}
              </div>

              {/* Explicit, recorded consent. The server rejects a submission
                  without it, so this cannot be skipped. */}
              <div className="mt-5 rounded-xl border border-slateish-200 bg-slateish-50 p-4">
                <p className="text-[0.8rem] font-bold text-navy-900">
                  What this process collects
                </p>
                <ul className="mt-2.5 space-y-2">
                  {[
                    // Roster mode sends no code, so promising one would be a lie.
                    ...(rosterMode
                      ? []
                      : [
                          {
                            icon: Smartphone,
                            text: 'A one-time code sent to your registered mobile number',
                          },
                        ]),
                    { icon: Camera, text: 'A live selfie taken now — not a photo from your gallery' },
                    ...(needsWorkplacePhoto
                      ? [{ icon: ImageIcon, text: 'A photo of your workplace surroundings' }]
                      : []),
                    { icon: MapPin, text: 'Your current GPS location, to confirm you are at the office' },
                  ].map(({ icon: Icon, text }) => (
                    <li key={text} className="flex gap-2.5 text-[0.8rem] text-slateish-600">
                      <Icon size={15} className="mt-0.5 shrink-0 text-accent" />
                      {text}
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[0.75rem] leading-relaxed text-slateish-500">
                  No facial recognition is performed. Your photos and location are visible
                  only to you and your HR administrators, and every access is logged.
                </p>

                <label className="mt-3.5 flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-slateish-400 text-accent focus:ring-accent"
                  />
                  <span className="text-[0.8rem] font-medium text-navy-900">
                    I understand and consent to these checks for recording my attendance.
                  </span>
                </label>
              </div>

              <Button
                variant="accent"
                size="lg"
                block
                iconRight={ArrowRight}
                className="mt-5"
                disabled={
                  (rosterMode ? !selectedEmployee : !identifier.trim()) ||
                  !consent ||
                  !secure ||
                  qrSeconds === 0
                }
                loading={busy}
                onClick={() => (rosterMode ? confirmSelection() : requestOtp())}
              >
                {rosterMode ? 'Continue' : 'Send verification code'}
              </Button>

              {!consent && (rosterMode ? selectedEmployee : identifier.trim()) && (
                <p className="mt-2 text-center text-[0.75rem] text-slateish-500">
                  Please tick the consent box to continue.
                </p>
              )}
            </div>
          )}

          {/* ── Step 2: OTP ───────────────────────────────────── */}
          {stepKey === 'otp' && otpInfo && (
            <div>
              <h2 className="text-lg font-bold text-navy-900">Enter your code</h2>
              <p className="mt-1 text-[0.85rem] leading-relaxed text-slateish-600">
                We sent a code to{' '}
                <span className="font-semibold text-navy-900">{otpInfo.maskedMobile}</span>
                {otpInfo.employee?.name ? `, ${otpInfo.employee.name}` : ''}.
              </p>

              {/* Development convenience — the API only sends this back when
                  it is explicitly configured to, never in production. */}
              {otpInfo.devOtp && (
                <div className="mt-4">
                  <Alert variant="info" title="Development mode">
                    Your code is <strong className="tnum">{otpInfo.devOtp}</strong>. It is
                    shown here because the server is not configured to send real SMS.
                  </Alert>
                </div>
              )}

              <div className="mt-5">
                <Field
                  label="6-digit verification code"
                  hint={
                    otpSeconds > 0
                      ? `Expires in ${mmss(otpSeconds)}`
                      : 'This code has expired — request a new one.'
                  }
                  required
                >
                  <Input
                    ref={otpInputRef}
                    value={otp}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setOtp(digits);
                      setError('');
                    }}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    enterKeyHint="done"
                    placeholder="••••••"
                    className="text-center text-2xl font-bold tracking-[0.5em] tnum"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && otp.length >= 4) submitOtp();
                    }}
                  />
                </Field>
              </div>

              <Button
                variant="accent"
                size="lg"
                block
                iconRight={ArrowRight}
                className="mt-4"
                disabled={otp.length < 4 || otpSeconds === 0}
                loading={busy}
                onClick={submitOtp}
              >
                Verify and continue
              </Button>

              <div className="mt-4 flex items-center justify-between gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setStepKey('identify');
                    setError('');
                  }}
                >
                  Change details
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={RefreshCw}
                  disabled={resendIn > 0 || busy}
                  onClick={() => requestOtp({ resend: true })}
                >
                  {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend code'}
                </Button>
              </div>
            </div>
          )}

          {/* ── Step 3: selfie ────────────────────────────────── */}
          {stepKey === 'selfie' && verified && (
            <div>
              <EmployeeChip verified={verified} />
              <div className="mt-5">
                <CameraCapture
                  mode="selfie"
                  title="Take a live selfie"
                  instruction="Hold your phone at eye level in good light and look at the camera. This photo is stored with your attendance record."
                  onConfirm={(shot) => {
                    setSelfie(shot);
                    setStepKey(needsWorkplacePhoto ? 'workplace' : 'location');
                  }}
                />
              </div>
            </div>
          )}

          {/* ── Step 4: workplace ─────────────────────────────── */}
          {stepKey === 'workplace' && verified && (
            <div>
              <EmployeeChip verified={verified} />
              <div className="mt-5">
                <CameraCapture
                  mode="workplace"
                  title="Photograph your surroundings"
                  instruction="Turn your phone around and capture the area you are working in. This is compared with the workplace photos your administrator has approved."
                  onBack={() => {
                    if (selfie?.previewUrl) URL.revokeObjectURL(selfie.previewUrl);
                    setSelfie(null);
                    setStepKey('selfie');
                  }}
                  onConfirm={(shot) => {
                    setWorkplace(shot);
                    setStepKey('location');
                  }}
                />
              </div>
            </div>
          )}

          {/* ── Step 5: location ──────────────────────────────── */}
          {stepKey === 'location' && verified && (
            <div>
              <EmployeeChip verified={verified} />

              <h2 className="mt-5 text-lg font-bold text-navy-900">
                Confirm your location
              </h2>
              <p className="mt-1 text-[0.85rem] leading-relaxed text-slateish-600">
                Attendance can only be marked within{' '}
                {formatDistance(verified.office.geofenceRadiusMeters)} of{' '}
                {verified.office.name}.
              </p>

              {geo.status === GEO_STATUS.IDLE && (
                <>
                  <div className="mt-5 flex flex-col items-center rounded-2xl bg-slateish-50 px-6 py-8 text-center">
                    <span className="relative flex h-16 w-16 items-center justify-center rounded-full bg-accent-soft text-accent">
                      <MapPin size={26} />
                      <span className="absolute inset-0 animate-pulse-ring rounded-full border-2 border-accent" />
                    </span>
                    <p className="mt-4 text-[0.85rem] font-medium text-slateish-700">
                      Your browser will ask to share your location.
                    </p>
                    <p className="mt-1 text-[0.78rem] text-slateish-500">
                      Please choose <strong>Allow</strong> — attendance cannot be recorded
                      without it.
                    </p>
                  </div>
                  <Button
                    variant="accent"
                    size="lg"
                    block
                    icon={Crosshair}
                    className="mt-4"
                    onClick={() => geo.startTracking()}
                  >
                    Share my location
                  </Button>
                </>
              )}

              {geo.isDenied ||
              geo.status === GEO_STATUS.TIMEOUT ||
              geo.status === GEO_STATUS.UNAVAILABLE ? (
                <>
                  <div className="mt-5">
                    <Alert
                      variant="danger"
                      title={
                        geoDiagnosis?.certificateLikely
                          ? 'Your browser is blocking location on this page'
                          : geo.isDenied
                          ? 'Location permission is off'
                          : 'Could not read your location'
                      }
                      icon={ShieldAlert}
                    >
                      {geo.error}
                      {/* This is NOT the geofence. Say so, because "blocked"
                          reads like "you are not at the office". */}
                      <p className="mt-2 text-[0.8rem]">
                        This is a browser permission — it has nothing to do with how far
                        you are from the office.
                      </p>
                    </Alert>
                  </div>

                  {geoDiagnosis?.certificateLikely ? (
                    <div className="mt-3 rounded-xl border border-warning/30 bg-warning-soft p-4">
                      <p className="text-[0.82rem] font-bold text-warning-dark">
                        Why allowing it in settings will not help
                      </p>
                      <p className="mt-1.5 text-[0.8rem] leading-relaxed text-warning-dark/90">
                        This page is served over a certificate your phone does not trust —
                        that is the <strong>✕</strong> beside the address. Browsers refuse
                        location on any page with a certificate warning, whatever the site
                        permissions say.
                      </p>
                      <p className="mt-2.5 text-[0.8rem] font-semibold text-warning-dark">
                        Install the certificate, then reload:
                      </p>
                      <ol className="mt-1.5 space-y-1 text-[0.78rem] leading-relaxed text-warning-dark/90">
                        <li>
                          1. Open{' '}
                          <a
                            href={geoDiagnosis.caUrl}
                            className="font-semibold underline"
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {geoDiagnosis.caUrl}
                          </a>
                        </li>
                        <li>
                          2. <strong>Android:</strong> Settings → Security → Encryption &amp;
                          credentials → Install a certificate → CA certificate
                        </li>
                        <li>
                          3. <strong>iPhone:</strong> install the profile, then Settings →
                          General → About → Certificate Trust Settings and switch it on
                        </li>
                      </ol>
                    </div>
                  ) : geoDiagnosis?.permissionState === 'denied' ? (
                    <div className="mt-3 rounded-xl border border-slateish-200 bg-slateish-50 p-4">
                      <p className="text-[0.82rem] font-bold text-navy-900">
                        Turn location back on for this site
                      </p>
                      <ol className="mt-1.5 space-y-1 text-[0.78rem] leading-relaxed text-slateish-600">
                        <li>1. Tap the icon to the left of the address</li>
                        <li>2. Open Permissions, set Location to Allow</li>
                        <li>3. Reload this page</li>
                      </ol>
                      <p className="mt-2 text-[0.75rem] text-slateish-500">
                        Also check your phone&apos;s own location services are switched on.
                      </p>
                    </div>
                  ) : null}
                  <Button
                    variant="accent"
                    size="lg"
                    block
                    icon={RefreshCw}
                    className="mt-4"
                    onClick={() => geo.startTracking()}
                  >
                    Try again
                  </Button>

                  {locationRequired ? (
                    <p className="mt-3 text-center text-[0.75rem] text-slateish-500">
                      Still stuck? Ask your administrator to record today&apos;s attendance
                      manually, or raise a correction request later.
                    </p>
                  ) : (
                    <>
                      <Button
                        variant="secondary"
                        size="lg"
                        block
                        iconRight={ArrowRight}
                        className="mt-2"
                        onClick={() => setStepKey('submit')}
                      >
                        Continue without location
                      </Button>
                      <p className="mt-3 text-center text-[0.75rem] leading-relaxed text-slateish-500">
                        Your attendance will still be recorded, but because your location
                        could not be confirmed it will be sent to your administrator for
                        review.
                      </p>
                    </>
                  )}
                </>
              ) : (
                <>
                  <LocationTracker
                    position={geo.position}
                    office={verified.office}
                    distance={liveDistance}
                    withinFence={withinFence}
                    tracking={geo.tracking}
                    updatedAt={geo.updatedAt}
                    readingCount={geo.readingCount}
                    accuracyLimit={accuracyLimit}
                  />

                  {withinFence && geo.isReady && (
                    <Button
                      variant="success"
                      size="lg"
                      block
                      iconRight={ArrowRight}
                      className="mt-4"
                      onClick={() => setStepKey('submit')}
                    >
                      Continue
                    </Button>
                  )}

                  {geo.position && !withinFence && (
                    <p className="mt-4 text-center text-[0.78rem] text-slateish-500">
                      Walk towards {verified.office.name} — the distance above updates by
                      itself, and this step continues automatically once you are inside.
                    </p>
                  )}
                </>
              )}

              {/* Development-only escape hatch. Rendered only when the SERVER
                  reports it will honour one; it re-checks its own config on
                  submit, so showing this cannot create a production hole.
                  Hidden when the geofence is already advisory — there is a
                  plain "continue without location" path in that case, and two
                  competing skip controls would only confuse. */}
              {bypassAvailable && locationRequired && !withinFence && (
                <div className="mt-5 rounded-2xl border-2 border-dashed border-warning/50 bg-warning-soft/50 p-4">
                  <div className="flex items-start gap-2.5">
                    <FlaskConical size={16} className="mt-0.5 shrink-0 text-warning-dark" />
                    <div className="min-w-0">
                      <p className="text-[0.8rem] font-bold text-warning-dark">
                        Development mode
                      </p>
                      <p className="mt-1 text-[0.78rem] leading-relaxed text-warning-dark/90">
                        This server allows the location check to be skipped for testing.
                        Attendance recorded this way is marked as a <strong>test record</strong>,
                        always needs administrator review, and is never counted as verified
                        attendance.
                      </p>
                    </div>
                  </div>
                  {/* The bypass skips the *distance* rule, not the reading
                      itself — the record still stores where the phone actually
                      was. Without a fix there is nothing honest to store, so
                      the button waits rather than jumping to a dead end. */}
                  <Button
                    variant="secondary"
                    size="sm"
                    block
                    icon={SkipForward}
                    disabled={!geo.position}
                    className="mt-3 border-warning/40 text-warning-dark hover:bg-warning-soft"
                    onClick={() => {
                      setBypassLocation(true);
                      setStepKey('submit');
                    }}
                  >
                    {geo.position
                      ? 'Skip location check (test only)'
                      : 'Waiting for a GPS reading…'}
                  </Button>
                  {!geo.position && (
                    <p className="mt-2 text-center text-[0.72rem] text-warning-dark/80">
                      The skip still records your real position, so it needs one reading
                      first.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── Step 6: review and submit ─────────────────────── */}
          {/* Never leave the card blank: if something is missing, say which
              and offer the way back to collect it. */}
          {stepKey === 'submit' && !submitReady && (
            <div>
              <h2 className="text-lg font-bold text-navy-900">One step still missing</h2>
              <p className="mt-1 text-[0.85rem] leading-relaxed text-slateish-600">
                Your attendance has not been submitted yet.
              </p>
              <ul className="mt-4 space-y-2">
                {[
                  { ok: Boolean(verified), label: 'You have been identified' },
                  { ok: Boolean(selfie), label: 'Live selfie captured' },
                  ...(needsWorkplacePhoto
                    ? [{ ok: Boolean(workplace), label: 'Workplace photo captured' }]
                    : []),
                  { ok: Boolean(geo.position), label: 'Location reading received' },
                ].map(({ ok, label }) => (
                  <li key={label} className="flex items-center gap-2.5 text-[0.82rem]">
                    {ok ? (
                      <CheckCircle2 size={15} className="shrink-0 text-success" />
                    ) : (
                      <XCircle size={15} className="shrink-0 text-danger" />
                    )}
                    <span className={ok ? 'text-slateish-600' : 'font-semibold text-danger-dark'}>
                      {label}
                    </span>
                  </li>
                ))}
              </ul>
              <Button
                variant="accent"
                size="lg"
                block
                icon={Crosshair}
                className="mt-5"
                onClick={() => setStepKey(!geo.position ? 'location' : 'selfie')}
              >
                {!geo.position ? 'Back to location' : 'Back to camera'}
              </Button>
            </div>
          )}

          {stepKey === 'submit' && submitReady && (
            <div>
              <h2 className="text-lg font-bold text-navy-900">
                Confirm and submit
              </h2>
              <p className="mt-1 text-[0.85rem] leading-relaxed text-slateish-600">
                Nothing is recorded until you tap submit.
              </p>

              <div className="mt-5 rounded-2xl border border-slateish-200 p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-100 font-bold text-navy-700">
                    {verified.employee.name
                      .split(' ')
                      .slice(0, 2)
                      .map((w) => w[0])
                      .join('')}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-bold text-navy-900">
                      {verified.employee.name}
                    </p>
                    <p className="truncate text-[0.78rem] text-slateish-500">
                      {verified.employee.employeeId} · {verified.employee.department}
                    </p>
                  </div>
                  <span className="ml-auto shrink-0 rounded-full bg-accent-soft px-2.5 py-1 text-[0.68rem] font-bold uppercase tracking-wide text-accent-dark">
                    {verified.plannedAction === 'clock_out' ? 'Clock Out' : 'Clock In'}
                  </span>
                </div>

                {/* One photo takes the full width rather than leaving a gap
                    where the workplace shot used to sit. */}
                <div className={`mt-4 grid gap-3 ${workplace ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  <figure>
                    <img
                      src={selfie.previewUrl}
                      alt="Your selfie"
                      className={`w-full rounded-xl object-cover ${
                        workplace ? 'aspect-square' : 'aspect-[4/3]'
                      }`}
                    />
                    <figcaption className="mt-1.5 text-center text-[0.7rem] font-medium text-slateish-500">
                      Selfie
                    </figcaption>
                  </figure>
                  {workplace && (
                    <figure>
                      <img
                        src={workplace.previewUrl}
                        alt="Your workplace"
                        className="aspect-square w-full rounded-xl object-cover"
                      />
                      <figcaption className="mt-1.5 text-center text-[0.7rem] font-medium text-slateish-500">
                        Workplace
                      </figcaption>
                    </figure>
                  )}
                </div>

                <ul className="mt-4 space-y-2 border-t border-slateish-100 pt-3">
                  {[
                    // Roster mode verifies no mobile number, so claiming it
                    // would be false reassurance.
                    ...(rosterMode
                      ? []
                      : [{ icon: BadgeCheck, label: 'Mobile number verified', ok: true }]),
                    { icon: Camera, label: 'Live selfie captured', ok: true },
                    ...(workplace
                      ? [{ icon: ImageIcon, label: 'Workplace photo captured', ok: true }]
                      : []),
                    {
                      icon: MapPin,
                      label: !geo.position
                        ? 'Location not shared — this punch will need review'
                        : bypassLocation
                        ? `Location SKIPPED — ${formatDistance(liveDistance)} from office`
                        : withinFence
                        ? `Location confirmed — ${formatDistance(liveDistance)} from office`
                        : `Outside the permitted area — ${formatDistance(liveDistance)} from office`,
                      ok: Boolean(geo.position) && withinFence && !bypassLocation,
                    },
                  ].map(({ icon: Icon, label, ok }) => (
                    <li key={label} className="flex items-center gap-2.5 text-[0.8rem]">
                      {ok ? (
                        <CheckCircle2 size={15} className="shrink-0 text-success" />
                      ) : (
                        <AlertTriangle size={15} className="shrink-0 text-warning" />
                      )}
                      <Icon size={14} className="shrink-0 text-slateish-400" />
                      <span className={ok ? 'text-slateish-700' : 'font-semibold text-warning-dark'}>
                        {label}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {bypassLocation && (
                <div className="mt-4">
                  <Alert variant="warning" title="This will be a test record" icon={FlaskConical}>
                    The location check was skipped, so this is not evidence of attendance.
                    It will be flagged for your administrator to review.
                  </Alert>
                </div>
              )}

              {busy && uploadPercent > 0 && (
                <div className="mt-4">
                  <div className="h-2 overflow-hidden rounded-full bg-slateish-200">
                    <div
                      className="h-full rounded-full bg-accent transition-all"
                      style={{ width: `${uploadPercent}%` }}
                    />
                  </div>
                  <p className="mt-1.5 text-center text-[0.75rem] tnum text-slateish-500">
                    Uploading {uploadPercent}%
                    {uploadPercent === 100 ? ' — verifying…' : ''}
                  </p>
                </div>
              )}

              <Button
                variant="success"
                size="lg"
                block
                icon={ShieldCheck}
                className="mt-5"
                loading={busy}
                onClick={submitAttendance}
              >
                {busy
                  ? 'Submitting…'
                  : verified.plannedAction === 'clock_out'
                  ? 'Submit clock-out'
                  : 'Submit attendance'}
              </Button>

              <Button
                variant="ghost"
                size="sm"
                block
                className="mt-2"
                disabled={busy}
                onClick={() => setStepKey('location')}
              >
                Back
              </Button>
            </div>
          )}
        </div>
      </div>

      <p className="mx-auto mt-5 max-w-md px-6 pb-8 text-center text-[0.7rem] leading-relaxed text-navy-400">
        Secured by {session.company}. Your attendance photos and location are personal
        data, retained for attendance records and visible only to you and authorised HR
        staff.
      </p>
    </Shell>
  );
}

/* ── Pieces ───────────────────────────────────────────────────────── */

function Shell({ children }) {
  return (
    <div className="verify-shell px-4 py-0">
      <div className="flex w-full max-w-md flex-1 flex-col items-center justify-start">
        {children}
      </div>
    </div>
  );
}

/** Persistent reminder of who the flow has identified, once OTP has passed. */
function EmployeeChip({ verified }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-slateish-50 px-3.5 py-2.5">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-navy-900 text-[0.72rem] font-bold text-white">
        {verified.employee.name
          .split(' ')
          .slice(0, 2)
          .map((w) => w[0])
          .join('')}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[0.85rem] font-bold text-navy-900">
          {verified.employee.name}
        </p>
        <p className="truncate text-[0.72rem] text-slateish-500">
          {verified.employee.employeeId} · {verified.office.name}
        </p>
      </div>
      <span className="shrink-0 rounded-full bg-success-soft px-2 py-0.5 text-[0.62rem] font-bold uppercase tracking-wide text-success-dark">
        {verified.plannedAction === 'clock_out' ? 'Clock Out' : 'Clock In'}
      </span>
    </div>
  );
}

function SuccessScreen({ result, company }) {
  const isClockOut = result.action === 'clock_out';

  return (
    <div className="verify-shell px-4">
      <div className="flex w-full max-w-md flex-1 flex-col justify-center py-8">
        <div className="verify-card overflow-hidden">
          {/* Banner */}
          <div
            className={`px-6 py-8 text-center ${
              result.requiresReview ? 'bg-warning' : 'bg-success'
            }`}
          >
            <span className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-white/20">
              <CheckCircle2 size={40} className="text-white" strokeWidth={2.5} />
            </span>
            <h1 className="mt-4 text-xl font-bold text-white text-balance">
              {result.message}
            </h1>
            <p className="mt-1 text-[0.85rem] text-white/90">
              {isClockOut ? 'Have a good evening.' : 'Have a productive day.'}
            </p>
          </div>

          <div className="px-5 py-5">
            <div className="rounded-2xl bg-slateish-50 p-4">
              <p className="text-center text-lg font-bold text-navy-900">
                {result.employee.name}
              </p>
              <p className="mt-0.5 text-center text-[0.8rem] text-slateish-500">
                {result.employee.employeeId}
                {result.employee.department ? ` · ${result.employee.department}` : ''}
              </p>
            </div>

            <dl className="mt-4 divide-y divide-slateish-100">
              <Row label="Date" value={formatDateKey(result.date, { withDay: true })} />
              <Row
                label="Clock in"
                value={result.clockInTime || '—'}
                icon={Clock}
                strong={!isClockOut}
              />
              {result.clockOutTime && (
                <Row label="Clock out" value={result.clockOutTime} icon={Clock} strong={isClockOut} />
              )}
              {result.workingMinutes > 0 && (
                <Row label="Working hours" value={result.workingHoursLabel} />
              )}
              {result.lateByMinutes > 0 && (
                <Row
                  label="Late by"
                  value={`${result.lateByMinutes} min`}
                  tone="warning"
                />
              )}
              <Row
                label="Location"
                value={
                  result.location.status === 'verified' ? (
                    <span className="inline-flex items-center gap-1.5 text-success-dark">
                      <CheckCircle2 size={13} />
                      Verified
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-warning-dark">
                      <AlertTriangle size={13} />
                      {{
                        bypassed: 'Skipped (test)',
                        unavailable: 'Not shared',
                        outside_geofence: 'Outside the area',
                        imprecise: 'Too imprecise',
                      }[result.location.status] || 'Not confirmed'}
                    </span>
                  )
                }
                icon={MapPin}
              />
              {/* -1 is the server's "not measurable" marker; printing it as
                  a distance would invent a number. */}
              {result.location.distanceMeters >= 0 && (
                <Row
                  label="Distance from office"
                  value={formatDistance(result.location.distanceMeters)}
                />
              )}
              <Row
                label="Workplace check"
                value={
                  result.background.status === 'verified' ? (
                    <span className="inline-flex items-center gap-1.5 text-success-dark">
                      <CheckCircle2 size={13} />
                      Verified
                      {result.background.score != null &&
                        ` (${formatScore(result.background.score)})`}
                    </span>
                  ) : result.background.status === 'skipped' ? (
                    <span className="text-slateish-500">Not enforced</span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-warning-dark">
                      <AlertTriangle size={13} />
                      Needs review
                    </span>
                  )
                }
                icon={Building2}
              />
              <Row
                label="Attendance status"
                value={
                  <span
                    className={
                      result.verificationStatus === 'verified'
                        ? 'text-success-dark'
                        : 'text-warning-dark'
                    }
                  >
                    {result.verificationStatus === 'verified'
                      ? 'Verified'
                      : 'Pending review'}
                  </span>
                }
              />
            </dl>

            {result.isTestRecord && (
              <div className="mt-4">
                <Alert variant="warning" title="Test record" icon={FlaskConical}>
                  {result.testNotice}
                </Alert>
              </div>
            )}

            {result.requiresReview && !result.isTestRecord && (
              <div className="mt-4">
                <Alert variant="warning" title="Sent for confirmation" icon={AlertTriangle}>
                  {result.reviewNotice}
                  {result.background?.label ? ` ${result.background.label}` : ''}
                </Alert>
              </div>
            )}

            <div className="mt-5 rounded-xl bg-navy-50 p-4">
              <p className="text-[0.78rem] leading-relaxed text-navy-800">
                {isClockOut
                  ? 'Your day is complete. You can close this page.'
                  : 'Remember to scan the clock-out QR code when you finish for the day.'}
              </p>
            </div>

            <p className="mt-5 text-center text-[0.7rem] text-slateish-400">
              Recorded by {company} · You can safely close this page.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, icon: Icon, strong, tone }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="flex shrink-0 items-center gap-1.5 text-[0.78rem] font-medium text-slateish-500">
        {Icon && <Icon size={13} className="text-slateish-400" />}
        {label}
      </dt>
      <dd
        className={`min-w-0 text-right text-[0.85rem] font-semibold tnum ${
          tone === 'warning' ? 'text-warning-dark' : 'text-navy-900'
        } ${strong ? 'text-base' : ''}`}
      >
        {value}
      </dd>
    </div>
  );
}
