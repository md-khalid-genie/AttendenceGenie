import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { QrCode, Mail, Lock, Eye, EyeOff, ShieldCheck, MapPin, Camera } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { Alert, Button, Field, Input, Spinner } from '../../components/ui';

export default function Login() {
  const { signIn, isAuthenticated, loading, homePath, sessionNotice, clearSessionNotice } =
    useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    // Clear a stale "session expired" banner once the user starts typing.
    if (sessionNotice && (email || password)) clearSessionNotice();
  }, [email, password, sessionNotice, clearSessionNotice]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-navy-900">
        <Spinner size={28} className="text-white" />
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to={location.state?.from || homePath} replace />;
  }

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const user = await signIn(email.trim(), password);
      toast.success(`Welcome back, ${user.name.split(' ')[0]}.`);
      const target =
        location.state?.from ||
        (['super_admin', 'hr_admin'].includes(user.role) ? '/admin' : '/employee');
      navigate(target, { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      {/* Brand panel. Hidden on mobile, where the form is all that matters. */}
      <div className="relative hidden flex-1 flex-col justify-between overflow-hidden bg-navy-900 p-12 lg:flex">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 1px 1px, white 1px, transparent 0)',
            backgroundSize: '28px 28px',
          }}
        />
        <div className="relative flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-accent text-white">
            <QrCode size={22} />
          </span>
          <div>
            <p className="text-lg font-bold text-white">Genie Attendance</p>
            <p className="text-[0.75rem] font-medium uppercase tracking-wider text-navy-300">
              Smart Attendance Management
            </p>
          </div>
        </div>

        <div className="relative max-w-md">
          <h1 className="text-3xl font-bold leading-tight text-white text-balance">
            Attendance you can actually trust.
          </h1>
          <p className="mt-4 text-[0.95rem] leading-relaxed text-navy-200">
            Every clock-in is verified at the workplace — a one-time code to the
            employee&apos;s registered mobile, a live selfie, a workplace photo matched
            against approved references, and a GPS fix inside your geofence.
          </p>

          <ul className="mt-8 space-y-3">
            {[
              { icon: ShieldCheck, text: 'OTP-verified identity, no shared passwords' },
              { icon: Camera, text: 'Live capture only — no uploads from the gallery' },
              { icon: MapPin, text: 'Geofenced to your registered office locations' },
            ].map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-[0.9rem] text-navy-100">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/10 text-accent">
                  <Icon size={15} />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-[0.75rem] text-navy-400">
          Attendance photos and locations are personal data. Access is restricted by role
          and every view is logged.
        </p>
      </div>

      {/* Form panel */}
      <div className="flex flex-1 items-center justify-center bg-slateish-100 px-5 py-10 sm:px-8">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-navy-900 text-white">
              <QrCode size={20} />
            </span>
            <div>
              <p className="font-bold text-navy-900">Genie Attendance</p>
              <p className="text-[0.7rem] font-medium uppercase tracking-wider text-slateish-500">
                Smart Attendance
              </p>
            </div>
          </div>

          <h2 className="text-2xl font-bold text-navy-900">Sign in</h2>
          <p className="mt-1.5 text-sm text-slateish-500">
            For administrators and employees with a portal account.
          </p>

          {sessionNotice && (
            <div className="mt-5">
              <Alert variant="warning" onDismiss={clearSessionNotice}>
                {sessionNotice}
              </Alert>
            </div>
          )}

          {error && (
            <div className="mt-5">
              <Alert variant="danger">{error}</Alert>
            </div>
          )}

          <form onSubmit={onSubmit} className="mt-6 space-y-4">
            <Field label="Work email" required>
              <div className="relative">
                <Mail
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slateish-400"
                />
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  autoComplete="username"
                  required
                  className="pl-9"
                />
              </div>
            </Field>

            <Field label="Password" required>
              <div className="relative">
                <Lock
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slateish-400"
                />
                <Input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  required
                  className="pl-9 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slateish-400 transition hover:bg-slateish-100 hover:text-slateish-700"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </Field>

            <Button type="submit" variant="primary" size="lg" block loading={submitting}>
              {submitting ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>

          <div className="mt-8 rounded-xl border border-slateish-200 bg-white p-4">
            <p className="text-[0.8rem] font-semibold text-navy-900">
              Marking attendance?
            </p>
            <p className="mt-1 text-[0.8rem] leading-relaxed text-slateish-500">
              You don&apos;t sign in here. Scan the QR code displayed at your workplace
              with your phone&apos;s camera — it opens the verification page directly.
            </p>
          </div>

          <p className="mt-6 text-center text-[0.75rem] text-slateish-400">
            Trouble signing in? Contact your HR administrator.
          </p>
        </div>
      </div>
    </div>
  );
}
