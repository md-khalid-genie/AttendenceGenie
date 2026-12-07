import { useCallback, useEffect, useState } from 'react';
import { Lock, Plus, ShieldAlert, UserCog } from 'lucide-react';
import { authApi, employeeApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  SkeletonRows,
  Toggle,
} from '../../components/ui';
import { ROLE_LABELS, formatDateTime, timeAgo } from '../../utils/format';

const ROLE_BADGE = { super_admin: 'danger', hr_admin: 'info', employee: 'neutral' };

export default function UserManagement() {
  const { isSuperAdmin, user: currentUser } = useAuth();
  const toast = useToast();

  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'hr_admin',
    employee: '',
  });
  const [formErrors, setFormErrors] = useState({});
  const [formAlert, setFormAlert] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    if (!isSuperAdmin) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await authApi.listUsers();
        if (!cancelled) setUsers(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setUsers([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, reloadKey]);

  // Only needed once the role switches to employee, but loading it up front
  // keeps the modal from stalling mid-form.
  useEffect(() => {
    if (!isSuperAdmin || !createOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await employeeApi.list({ isActive: true, limit: 200, page: 1 });
        if (!cancelled) setEmployees(res.data);
      } catch {
        // The employee select will show as empty; the form still validates.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, createOpen]);

  const create = useCallback(async () => {
    setSaving(true);
    setFormErrors({});
    setFormAlert('');
    try {
      await authApi.createUser({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        role: form.role,
        employee: form.role === 'employee' ? form.employee : null,
      });
      toast.success(`Login created for ${form.email.trim()}.`);
      setCreateOpen(false);
      setForm({ name: '', email: '', password: '', role: 'hr_admin', employee: '' });
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err.details && typeof err.details === 'object') setFormErrors(err.details);
      else setFormAlert(err.message);
    } finally {
      setSaving(false);
    }
  }, [form, toast]);

  const toggleActive = useCallback(
    async (row, next) => {
      setBusyId(row.id);
      try {
        await authApi.setUserActive(row.id, next);
        toast.success(
          next
            ? `${row.email} can sign in again.`
            : `${row.email} is deactivated and their sessions have ended.`
        );
        setReloadKey((k) => k + 1);
      } catch (err) {
        toast.fromError(err);
      } finally {
        setBusyId(null);
      }
    },
    [toast]
  );

  if (!isSuperAdmin) {
    return (
      <>
        <PageHeader title="User Accounts" />
        <Alert variant="warning" title="Only a super admin can manage logins" icon={Lock}>
          Creating or deactivating a dashboard login is restricted to super admins, so that an
          HR admin cannot mint another administrator account. Ask a super admin if you need a
          login added or switched off.
        </Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="User Accounts"
        subtitle="Who can sign in to this dashboard, and what they are allowed to do."
        actions={
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => {
              setFormErrors({});
              setFormAlert('');
              setCreateOpen(true);
            }}
          >
            Create login
          </Button>
        }
      />

      <div className="mb-5">
        <Alert variant="info" icon={ShieldAlert}>
          Deactivating a user immediately ends their active sessions — every token already
          issued to them stops working, not just future sign-ins.
        </Alert>
      </div>

      <div className="table-wrap">
        {loading ? (
          <SkeletonRows rows={6} cols={5} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : users.length === 0 ? (
          <EmptyState
            icon={UserCog}
            title="No logins yet"
            message="Create a login for each administrator who needs this dashboard."
          />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Linked employee</th>
                <th>Last login</th>
                <th>Active</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const isSelf = String(u.id) === String(currentUser?.id);
                return (
                <tr key={u.id}>
                  <td>
                    <div className="flex items-center gap-3">
                      <Avatar name={u.name} size={34} />
                      <span className="min-w-0 truncate text-[0.85rem] font-semibold text-navy-900">
                        {u.name}
                        {isSelf && (
                          <span className="ml-2 text-[0.72rem] font-medium text-slateish-400">
                            (you)
                          </span>
                        )}
                      </span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap">{u.email}</td>
                  <td>
                    <Badge variant={ROLE_BADGE[u.role] || 'neutral'}>
                      {ROLE_LABELS[u.role] || u.role}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap">
                    {u.employee ? (
                      <>
                        <p className="text-[0.84rem] font-semibold text-navy-900">
                          {u.employee.name}
                        </p>
                        <p className="font-mono text-[0.74rem] text-slateish-500">
                          {u.employee.employeeId}
                        </p>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="whitespace-nowrap">
                    {u.lastLoginAt ? (
                      <>
                        <p className="text-[0.8rem] text-slateish-600">
                          {timeAgo(u.lastLoginAt)}
                        </p>
                        <p className="text-[0.72rem] tnum text-slateish-400">
                          {formatDateTime(u.lastLoginAt)}
                        </p>
                      </>
                    ) : (
                      <span className="text-slateish-400">Never signed in</span>
                    )}
                  </td>
                  <td>
                    <Toggle
                      checked={u.isActive}
                      disabled={busyId === u.id || isSelf}
                      onChange={(next) => toggleActive(u, next)}
                    />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create a login"
        subtitle="The person will sign in with this email and password."
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" loading={saving} onClick={create}>
              Create login
            </Button>
          </>
        }
      >
        {formAlert && (
          <div className="mb-4">
            <Alert variant="danger">{formAlert}</Alert>
          </div>
        )}

        <div className="space-y-4">
          <Field label="Full name" required error={formErrors.name}>
            <Input
              value={form.name}
              error={formErrors.name}
              maxLength={120}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </Field>
          <Field label="Email" required error={formErrors.email}>
            <Input
              type="email"
              value={form.email}
              error={formErrors.email}
              autoComplete="off"
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
            />
          </Field>
          <Field
            label="Password"
            required
            error={formErrors.password}
            hint="At least 8 characters. Share it securely and ask them to change it on first sign-in."
          >
            <Input
              type="password"
              value={form.password}
              error={formErrors.password}
              autoComplete="new-password"
              onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
            />
          </Field>
          <Field label="Role" required error={formErrors.role}>
            <Select
              value={form.role}
              error={formErrors.role}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  role: e.target.value,
                  employee: e.target.value === 'employee' ? f.employee : '',
                }))
              }
            >
              <option value="hr_admin">{ROLE_LABELS.hr_admin}</option>
              <option value="super_admin">{ROLE_LABELS.super_admin}</option>
              <option value="employee">{ROLE_LABELS.employee}</option>
            </Select>
          </Field>

          {form.role === 'employee' && (
            <Field
              label="Linked employee"
              required
              error={formErrors.employee}
              hint="An employee login must point at an employee record, otherwise it has no attendance to show."
            >
              <Select
                value={form.employee}
                error={formErrors.employee}
                onChange={(e) => setForm((f) => ({ ...f, employee: e.target.value }))}
              >
                <option value="">Choose an employee</option>
                {employees.map((e) => (
                  <option key={e._id} value={e._id}>
                    {e.name} ({e.employeeId})
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
      </Modal>
    </>
  );
}
