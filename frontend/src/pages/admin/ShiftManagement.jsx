import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, Pencil, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import { employeeApi, shiftApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingBlock,
  Modal,
  PageHeader,
  SearchInput,
  Toggle,
} from '../../components/ui';
import { DAY_SHORT, formatWorkingDays } from '../../utils/format';

const EMPTY_SHIFT = {
  name: '',
  startTime: '09:30',
  endTime: '18:30',
  graceMinutes: 15,
  workingDays: [1, 2, 3, 4, 5],
  isDefault: false,
};

export default function ShiftManagement() {
  const toast = useToast();

  const [shifts, setShifts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_SHIFT);
  const [formErrors, setFormErrors] = useState({});
  const [formAlert, setFormAlert] = useState('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteBlocked, setDeleteBlocked] = useState('');
  const [busyId, setBusyId] = useState(null);

  const [assignTarget, setAssignTarget] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await shiftApi.list();
        if (!cancelled) setShifts(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setShifts([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const openCreate = () => {
    setEditing('new');
    setForm(EMPTY_SHIFT);
    setFormErrors({});
    setFormAlert('');
  };

  const openEdit = (shift) => {
    setEditing(shift);
    setForm({
      name: shift.name,
      startTime: shift.startTime,
      endTime: shift.endTime,
      graceMinutes: shift.graceMinutes,
      workingDays: [...(shift.workingDays || [])],
      isDefault: Boolean(shift.isDefault),
    });
    setFormErrors({});
    setFormAlert('');
  };

  const toggleDay = (day) => {
    setForm((f) => ({
      ...f,
      workingDays: f.workingDays.includes(day)
        ? f.workingDays.filter((d) => d !== day)
        : [...f.workingDays, day].sort((a, b) => a - b),
    }));
    setFormErrors((e) => ({ ...e, workingDays: undefined }));
  };

  const save = useCallback(async () => {
    setSaving(true);
    setFormErrors({});
    setFormAlert('');
    const payload = {
      name: form.name.trim(),
      startTime: form.startTime,
      endTime: form.endTime,
      graceMinutes: Number(form.graceMinutes),
      workingDays: form.workingDays,
      isDefault: form.isDefault,
    };
    try {
      if (editing === 'new') {
        await shiftApi.create(payload);
        toast.success(`${payload.name} created.`);
      } else {
        await shiftApi.update(editing._id, payload);
        toast.success(`${payload.name} updated.`);
      }
      setEditing(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err.details && typeof err.details === 'object') setFormErrors(err.details);
      else setFormAlert(err.message);
    } finally {
      setSaving(false);
    }
  }, [form, editing, toast]);

  const toggleActive = useCallback(
    async (shift, next) => {
      setBusyId(shift._id);
      try {
        await shiftApi.setActive(shift._id, next);
        toast.success(`${shift.name} ${next ? 'activated' : 'deactivated'}.`);
        setReloadKey((k) => k + 1);
      } catch (err) {
        toast.fromError(err);
      } finally {
        setBusyId(null);
      }
    },
    [toast]
  );

  const remove = useCallback(async () => {
    setDeleting(true);
    setDeleteBlocked('');
    try {
      await shiftApi.remove(deleteTarget._id);
      toast.success(`${deleteTarget.name} removed.`);
      setDeleteTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      // The server refuses when employees are assigned or it is the default.
      if (err.status === 409) setDeleteBlocked(err.message);
      else toast.fromError(err);
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, toast]);

  return (
    <>
      <PageHeader
        title="Shifts & Roster"
        subtitle="Shift hours decide what counts as late, and which days are working days."
        actions={
          <Button variant="primary" icon={Plus} onClick={openCreate}>
            New shift
          </Button>
        }
      />

      {loading ? (
        <LoadingBlock label="Loading shifts…" />
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      ) : shifts.length === 0 ? (
        <Card>
          <EmptyState
            icon={Clock}
            title="No shifts yet"
            message="Create a shift so arrivals can be graded as on time or late. Mark one as the default for employees with no shift of their own."
            action={
              <Button variant="primary" icon={Plus} onClick={openCreate}>
                Create the first shift
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {shifts.map((s) => (
            <Card key={s._id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[0.98rem] font-bold text-navy-900">
                      {s.name}
                    </h3>
                    {s.isDefault && <Badge variant="info">Default</Badge>}
                    {!s.isActive && <Badge variant="neutral">Inactive</Badge>}
                  </div>
                  <p className="mt-1 text-xl font-bold tnum text-navy-900">
                    {s.startTime} – {s.endTime}
                  </p>
                </div>
                <Toggle
                  checked={s.isActive}
                  disabled={busyId === s._id}
                  onChange={(next) => toggleActive(s, next)}
                />
              </div>

              <dl className="mt-4 space-y-2 text-[0.82rem]">
                <div className="flex justify-between gap-3">
                  <dt className="text-slateish-500">Grace period</dt>
                  <dd className="font-semibold tnum text-navy-900">
                    {s.graceMinutes} minutes
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slateish-500">Working days</dt>
                  <dd className="font-semibold text-navy-900">
                    {formatWorkingDays(s.workingDays)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slateish-500">Employees</dt>
                  <dd className="font-semibold tnum text-navy-900">{s.employeeCount}</dd>
                </div>
              </dl>

              <div className="mt-auto flex flex-wrap gap-2 pt-4">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={Pencil}
                  onClick={() => openEdit(s)}
                >
                  Edit
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={UserPlus}
                  onClick={() => setAssignTarget(s)}
                >
                  Assign employees
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={Trash2}
                  onClick={() => {
                    setDeleteTarget(s);
                    setDeleteBlocked('');
                  }}
                  aria-label={`Delete ${s.name}`}
                />
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'New shift' : `Edit ${editing?.name || 'shift'}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" loading={saving} onClick={save}>
              {editing === 'new' ? 'Create shift' : 'Save changes'}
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
          <Field label="Shift name" required error={formErrors.name}>
            <Input
              value={form.name}
              error={formErrors.name}
              maxLength={80}
              placeholder="General Shift"
              onChange={(e) => {
                setForm((f) => ({ ...f, name: e.target.value }));
                setFormErrors((x) => ({ ...x, name: undefined }));
              }}
            />
          </Field>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Start time" required error={formErrors.startTime}>
              <Input
                type="time"
                value={form.startTime}
                error={formErrors.startTime}
                onChange={(e) => setForm((f) => ({ ...f, startTime: e.target.value }))}
              />
            </Field>
            <Field label="End time" required error={formErrors.endTime}>
              <Input
                type="time"
                value={form.endTime}
                error={formErrors.endTime}
                onChange={(e) => setForm((f) => ({ ...f, endTime: e.target.value }))}
              />
            </Field>
          </div>

          <Field
            label="Grace period (minutes)"
            error={formErrors.graceMinutes}
            hint="Arriving within the grace period still counts as on time."
          >
            <Input
              type="number"
              min={0}
              max={240}
              value={form.graceMinutes}
              error={formErrors.graceMinutes}
              onChange={(e) => setForm((f) => ({ ...f, graceMinutes: e.target.value }))}
            />
          </Field>

          <Field label="Working days" required error={formErrors.workingDays}>
            <div className="flex flex-wrap gap-2">
              {DAY_SHORT.map((label, day) => {
                const checked = form.workingDays.includes(day);
                return (
                  <label
                    key={label}
                    className={`cursor-pointer rounded-xl px-3 py-2 text-[0.8rem] font-semibold transition ${
                      checked
                        ? 'bg-navy-900 text-white shadow-sm'
                        : 'border border-slateish-300 bg-white text-navy-900 hover:bg-slateish-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={checked}
                      onChange={() => toggleDay(day)}
                    />
                    {label}
                  </label>
                );
              })}
            </div>
          </Field>

          <div className="rounded-xl border border-slateish-200 bg-slateish-50 p-3.5">
            <Toggle
              checked={form.isDefault}
              onChange={(v) => setForm((f) => ({ ...f, isDefault: v }))}
              label="Make this the default shift"
            />
            <p className="mt-2 text-[0.75rem] leading-relaxed text-slateish-500">
              The default shift grades arrivals for every employee who has no shift of their
              own. It cannot be switched off or deleted while it holds that role.
            </p>
          </div>
        </div>
      </Modal>

      <AssignModal
        shift={assignTarget}
        onClose={() => setAssignTarget(null)}
        onAssigned={() => {
          setAssignTarget(null);
          setReloadKey((k) => k + 1);
        }}
      />

      <Modal
        open={Boolean(deleteTarget) && Boolean(deleteBlocked)}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteBlocked('');
        }}
        title="This shift cannot be deleted"
        footer={
          <Button
            variant="secondary"
            onClick={() => {
              setDeleteTarget(null);
              setDeleteBlocked('');
            }}
          >
            Close
          </Button>
        }
      >
        <Alert variant="warning">{deleteBlocked}</Alert>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget) && !deleteBlocked}
        onClose={() => setDeleteTarget(null)}
        onConfirm={remove}
        loading={deleting}
        title="Delete this shift?"
        confirmLabel="Delete shift"
        message={
          deleteTarget
            ? `${deleteTarget.name} will be removed. Shifts with employees assigned, and the default shift, cannot be deleted — move people to another shift first.`
            : ''
        }
      />
    </>
  );
}

function AssignModal({ shift, onClose, onAssigned }) {
  const toast = useToast();

  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [employees, setEmployees] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    if (!shift) {
      setSelected([]);
      setSearchText('');
      setSearch('');
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const params = { isActive: true, limit: 200, page: 1 };
        if (search) params.search = search;
        const res = await employeeApi.list(params);
        if (!cancelled) setEmployees(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setEmployees([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shift, search]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const assign = async () => {
    setSaving(true);
    try {
      const res = await shiftApi.assign(shift._id, selected);
      toast.success(res.data.message);
      onAssigned();
    } catch (err) {
      toast.fromError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(shift)}
      onClose={onClose}
      size="lg"
      title="Assign employees"
      subtitle={shift ? `Move the selected people onto ${shift.name}.` : ''}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={selected.length === 0}
            onClick={assign}
          >
            Assign {selected.length > 0 ? `${selected.length} ` : ''}employee
            {selected.length === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <SearchInput
        value={searchText}
        onChange={setSearchText}
        placeholder="Search by name, employee ID or department"
      />

      <div className="mt-4">
        {loading ? (
          <LoadingBlock label="Loading employees…" />
        ) : error ? (
          <ErrorState message={error} />
        ) : employees.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No active employees match"
            message="Clear the search to see everyone."
          />
        ) : (
          <ul className="max-h-[22rem] divide-y divide-slateish-100 overflow-y-auto rounded-xl border border-slateish-200">
            {employees.map((e) => {
              const checked = selectedSet.has(e._id);
              const alreadyOnShift = (e.shift?._id || e.shift) === shift?._id;
              return (
                <li key={e._id}>
                  <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 transition hover:bg-slateish-50">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelected((list) =>
                          checked ? list.filter((x) => x !== e._id) : [...list, e._id]
                        )
                      }
                      className="h-4 w-4 shrink-0 rounded border-slateish-300 text-accent
                                 focus:ring-accent"
                    />
                    <Avatar name={e.name} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.85rem] font-semibold text-navy-900">
                        {e.name}
                      </span>
                      <span className="block truncate text-[0.74rem] text-slateish-500">
                        {e.employeeId}
                        {e.department ? ` · ${e.department}` : ''}
                      </span>
                    </span>
                    {alreadyOnShift ? (
                      <Badge variant="success">On this shift</Badge>
                    ) : (
                      e.shift?.name && <Badge variant="neutral">{e.shift.name}</Badge>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
