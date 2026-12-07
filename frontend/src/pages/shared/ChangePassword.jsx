import { useMemo, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { authApi, setToken } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { Alert, Button, Card, Field, Input, PageHeader } from '../../components/ui';

/** Mirrors `changePasswordSchema` in the API's auth controller, rule for rule. */
const RULES = [
  { key: 'length', label: 'At least 8 characters', test: (v) => v.length >= 8 },
  { key: 'upper', label: 'One uppercase letter (A–Z)', test: (v) => /[A-Z]/.test(v) },
  { key: 'lower', label: 'One lowercase letter (a–z)', test: (v) => /[a-z]/.test(v) },
  { key: 'digit', label: 'One digit (0–9)', test: (v) => /\d/.test(v) },
];

const MAX_LENGTH = 128;

export default function ChangePassword() {
  const toast = useToast();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [reveal, setReveal] = useState({ current: false, next: false, confirm: false });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  const checks = useMemo(
    () => RULES.map((rule) => ({ ...rule, passed: rule.test(newPassword) })),
    [newPassword]
  );

  const strongEnough = checks.every((c) => c.passed) && newPassword.length <= MAX_LENGTH;
  const matches = confirmPassword.length > 0 && newPassword === confirmPassword;
  const mismatch = confirmPassword.length > 0 && !matches;
  const sameAsCurrent = newPassword.length > 0 && newPassword === currentPassword;
  const canSubmit =
    Boolean(currentPassword) && strongEnough && matches && !sameAsCurrent && !submitting;

  const toggle = (key) => () => setReveal((r) => ({ ...r, [key]: !r[key] }));

  const onSubmit = async (event) => {
    event.preventDefault();
    if (!canSubmit) return;

    setError('');
    setFieldErrors({});
    setSubmitting(true);
    try {
      const res = await authApi.changePassword(currentPassword, newPassword);
      // Saving the password revokes every token issued before now, including
      // the one this tab is holding — store the fresh one or the next request
      // bounces the user to sign-in.
      if (res.data?.token) setToken(res.data.token);
      toast.success(res.data?.message || 'Your password has been updated.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setReveal({ current: false, next: false, confirm: false });
    } catch (err) {
      if (err.details && typeof err.details === 'object') setFieldErrors(err.details);
      setError(err.message);
      toast.fromError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Change Password"
        subtitle="Choose a password you do not use anywhere else."
      />

      <div className="grid gap-5 lg:grid-cols-5">
        <Card className="p-5 sm:p-6 lg:col-span-3">
          <form onSubmit={onSubmit} className="space-y-5">
            {error && <Alert variant="danger">{error}</Alert>}

            <Field label="Current password" required error={fieldErrors.currentPassword}>
              <PasswordInput
                value={currentPassword}
                onChange={setCurrentPassword}
                reveal={reveal.current}
                onToggle={toggle('current')}
                autoComplete="current-password"
                error={fieldErrors.currentPassword}
                placeholder="Your password today"
              />
            </Field>

            <Field
              label="New password"
              required
              error={
                fieldErrors.newPassword ||
                (sameAsCurrent ? 'Your new password must be different from the current one.' : '')
              }
            >
              <PasswordInput
                value={newPassword}
                onChange={setNewPassword}
                reveal={reveal.next}
                onToggle={toggle('next')}
                autoComplete="new-password"
                maxLength={MAX_LENGTH}
                error={fieldErrors.newPassword || sameAsCurrent}
                placeholder="At least 8 characters"
              />
            </Field>

            <ul className="space-y-1.5" aria-label="Password requirements">
              {checks.map((check) => (
                <li
                  key={check.key}
                  className={`flex items-center gap-2 text-[0.82rem] font-medium transition-colors ${
                    check.passed ? 'text-success-dark' : 'text-slateish-500'
                  }`}
                >
                  <span
                    className={`flex shrink-0 items-center justify-center rounded-full ${
                      check.passed
                        ? 'bg-success text-white'
                        : 'bg-slateish-200 text-transparent'
                    }`}
                    style={{ width: '1.125rem', height: '1.125rem' }}
                  >
                    <Check size={11} strokeWidth={3} />
                  </span>
                  {check.label}
                </li>
              ))}
            </ul>

            <Field
              label="Confirm new password"
              required
              error={mismatch ? 'The two passwords do not match.' : ''}
            >
              <PasswordInput
                value={confirmPassword}
                onChange={setConfirmPassword}
                reveal={reveal.confirm}
                onToggle={toggle('confirm')}
                autoComplete="new-password"
                maxLength={MAX_LENGTH}
                error={mismatch}
                placeholder="Type it once more"
              />
              {matches && (
                <p className="mt-1.5 flex items-center gap-1.5 text-[0.75rem] font-medium text-success-dark">
                  <Check size={13} strokeWidth={3} />
                  Both entries match.
                </p>
              )}
            </Field>

            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="submit" icon={KeyRound} loading={submitting} disabled={!canSubmit}>
                Update password
              </Button>
              {(currentPassword || newPassword || confirmPassword) && (
                <Button
                  variant="ghost"
                  icon={X}
                  disabled={submitting}
                  onClick={() => {
                    setCurrentPassword('');
                    setNewPassword('');
                    setConfirmPassword('');
                    setError('');
                    setFieldErrors({});
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          </form>
        </Card>

        <div className="space-y-5 lg:col-span-2">
          <Card className="p-5">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-navy-50 text-navy-700">
              <ShieldCheck size={21} />
            </span>
            <h3 className="mt-3.5 text-base font-bold text-navy-900">
              Other devices are signed out
            </h3>
            <p className="mt-1.5 text-[0.85rem] leading-relaxed text-slateish-500">
              Changing your password immediately invalidates every other session — any phone,
              tablet or browser still signed in as you will have to sign in again with the new
              password. This tab stays signed in.
            </p>
          </Card>

          <Card className="p-5">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slateish-100 text-slateish-600">
              <Lock size={21} />
            </span>
            <h3 className="mt-3.5 text-base font-bold text-navy-900">Keep it to yourself</h3>
            <p className="mt-1.5 text-[0.85rem] leading-relaxed text-slateish-500">
              Your portal password is never needed to mark attendance — that is done by scanning
              the QR code at your workplace and confirming a one-time code. Nobody, including your
              administrator, should ever ask you for this password.
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}

function PasswordInput({ value, onChange, reveal, onToggle, error, ...rest }) {
  return (
    <div className="relative">
      <Lock
        size={16}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slateish-400"
      />
      <Input
        type={reveal ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        error={error}
        className="pl-9 pr-10"
        required
        {...rest}
      />
      <button
        type="button"
        onClick={onToggle}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slateish-400 transition hover:bg-slateish-100 hover:text-slateish-700"
        aria-label={reveal ? 'Hide password' : 'Show password'}
      >
        {reveal ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}
