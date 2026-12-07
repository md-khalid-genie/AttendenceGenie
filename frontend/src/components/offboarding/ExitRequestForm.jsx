import { useEffect, useMemo, useState } from 'react';
import { employeeApi, offboardingApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { Alert, Button, Field, Input, Modal, Select, Textarea, Toggle } from '../ui';
import { EXIT_TYPE_LABELS } from '../../utils/format';

const BLANK = {
  employee: '',
  exitType: 'resignation',
  reason: '',
  resignationDate: '',
  lastWorkingDate: '',
  noticePeriodDays: 30,
  noticeWaived: false,
  notes: '',
};

/**
 * Open an exit, or edit one already running.
 *
 * The employee is the identity of an exit and cannot be changed once it is
 * open — an exit that moved from one person to another would silently carry
 * the first person's clearances and settlement figures onto the second. On
 * edit the field is shown but locked, because seeing whose exit you are
 * editing matters more than being able to change it.
 */
export default function ExitRequestForm({ open, exitRequest, onClose, onSaved }) {
  const toast = useToast();
  const editing = Boolean(exitRequest);

  const [form, setForm] = useState(BLANK);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [staff, setStaff] = useState([]);
  const [loadingStaff, setLoadingStaff] = useState(false);

  useEffect(() => {
    if (!open || editing) return;
    let cancelled = false;
    setLoadingStaff(true);
    employeeApi
      .list({ limit: 200, isActive: true })
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res.data) ? res.data : res.data?.items || [];
        // Somebody already deactivated has nothing left to offboard.
        setStaff(rows.filter((e) => e.isActive !== false));
      })
      .catch(() => {
        if (!cancelled) setStaff([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingStaff(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, editing]);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (exitRequest) {
      setForm({
        employee: exitRequest.employee?._id || exitRequest.employee?.id || '',
        exitType: exitRequest.exitType || 'resignation',
        reason: exitRequest.reason || '',
        resignationDate: exitRequest.resignationDate || '',
        lastWorkingDate: exitRequest.lastWorkingDate || '',
        noticePeriodDays: exitRequest.noticePeriodDays ?? 30,
        noticeWaived: Boolean(exitRequest.noticeWaived),
        notes: exitRequest.notes || '',
      });
    } else {
      setForm(BLANK);
    }
  }, [open, exitRequest]);

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((p) => (p[key] ? { ...p, [key]: undefined } : p));
  };

  /**
   * Served notice, in days, from the two dates. Shown rather than stored: the
   * agreed notice period and the notice actually served are different facts,
   * and the gap between them is what the settlement may recover.
   */
  const servedDays = useMemo(() => {
    if (!form.resignationDate || !form.lastWorkingDate) return null;
    const a = Date.parse(`${form.resignationDate}T00:00:00Z`);
    const b = Date.parse(`${form.lastWorkingDate}T00:00:00Z`);
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    return Math.round((b - a) / 86400000);
  }, [form.resignationDate, form.lastWorkingDate]);

  const shortfall =
    servedDays !== null && Number(form.noticePeriodDays) > servedDays
      ? Number(form.noticePeriodDays) - servedDays
      : 0;

  const validate = () => {
    const next = {};
    if (!editing && !form.employee) next.employee = 'Choose the employee who is leaving';
    if (form.resignationDate && form.lastWorkingDate && servedDays !== null && servedDays < 0) {
      next.lastWorkingDate = 'The last working day cannot be before the resignation date';
    }
    const days = Number(form.noticePeriodDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      next.noticePeriodDays = 'Notice must be between 0 and 365 days';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const payload = {
        exitType: form.exitType,
        reason: form.reason.trim(),
        noticePeriodDays: Number(form.noticePeriodDays),
        noticeWaived: form.noticeWaived,
        notes: form.notes.trim(),
        // The API treats an absent key as "leave alone" and an empty string
        // as "clear it", so send the keys explicitly either way.
        resignationDate: form.resignationDate || undefined,
        lastWorkingDate: form.lastWorkingDate || undefined,
        ...(editing ? {} : { employee: form.employee }),
      };

      const id = exitRequest?._id || exitRequest?.id;
      const res = editing
        ? await offboardingApi.update(id, payload)
        : await offboardingApi.create(payload);

      const who =
        res.data?.employee?.name ||
        staff.find((s) => (s._id || s.id) === form.employee)?.name ||
        'The employee';
      toast.success(editing ? `Exit updated for ${who}.` : `Exit opened for ${who}.`);
      onSaved(res.data);
      onClose();
    } catch (err) {
      // Field-level messages from the API land on the right inputs.
      if (err.details && typeof err.details === 'object') setErrors(err.details);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const lockedEmployee = editing
    ? `${exitRequest?.employee?.name || 'Unknown'} · ${exitRequest?.employee?.employeeId || '—'}`
    : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={editing ? `Edit exit ${exitRequest?.exitCode || ''}` : 'New exit request'}
      subtitle={
        editing
          ? 'Changes are recorded in the audit log.'
          : 'Clearance departments, letters and the settlement sheet are created automatically.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving}>
            {editing ? 'Save changes' : 'Open exit'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label="Employee"
          required={!editing}
          error={errors.employee}
          className="sm:col-span-2"
          hint={
            editing
              ? 'An exit stays with the person it was opened for.'
              : 'Only active employees can be offboarded.'
          }
        >
          {editing ? (
            <Input value={lockedEmployee} disabled />
          ) : (
            <Select value={form.employee} onChange={set('employee')} error={errors.employee}>
              <option value="">
                {loadingStaff ? 'Loading employees…' : 'Select an employee'}
              </option>
              {staff.map((e) => (
                <option key={e._id || e.id} value={e._id || e.id}>
                  {e.name} · {e.employeeId}
                  {e.department ? ` · ${e.department}` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <Field label="Exit type" error={errors.exitType}>
          <Select value={form.exitType} onChange={set('exitType')}>
            {Object.entries(EXIT_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label="Notice period (days)"
          error={errors.noticePeriodDays}
          hint="As per their contract."
        >
          <Input
            type="number"
            min={0}
            max={365}
            value={form.noticePeriodDays}
            onChange={set('noticePeriodDays')}
          />
        </Field>

        <Field label="Resignation date" error={errors.resignationDate}>
          <Input
            type="date"
            value={form.resignationDate}
            max={form.lastWorkingDate || undefined}
            onChange={set('resignationDate')}
          />
        </Field>

        <Field
          label="Last working day"
          error={errors.lastWorkingDate}
          hint="Required before the exit can be approved."
        >
          <Input
            type="date"
            value={form.lastWorkingDate}
            min={form.resignationDate || undefined}
            onChange={set('lastWorkingDate')}
          />
        </Field>

        {shortfall > 0 && (
          <div className="sm:col-span-2">
            <Alert variant="warning" title={`${shortfall} day(s) of notice unserved`}>
              {servedDays} of {form.noticePeriodDays} days are served between these dates.
              {form.noticeWaived
                ? ' Notice is waived, so nothing will be recovered.'
                : ' Unless notice is waived, this is normally recovered in the full & final settlement.'}
            </Alert>
          </div>
        )}

        <div className="sm:col-span-2">
          <Toggle
            checked={form.noticeWaived}
            onChange={(v) => setForm((f) => ({ ...f, noticeWaived: v }))}
            label="Notice period waived"
          />
        </div>

        <Field label="Reason" className="sm:col-span-2" error={errors.reason}>
          <Textarea
            value={form.reason}
            onChange={set('reason')}
            rows={3}
            placeholder="Stated reason for leaving."
          />
        </Field>

        <Field
          label="Internal notes"
          className="sm:col-span-2"
          error={errors.notes}
          hint="Visible to admins only."
        >
          <Textarea
            value={form.notes}
            onChange={set('notes')}
            rows={2}
            placeholder="Anything the next reviewer should know."
          />
        </Field>
      </div>
    </Modal>
  );
}
