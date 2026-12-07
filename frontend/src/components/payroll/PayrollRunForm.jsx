import { useEffect, useState } from 'react';
import { payrollApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { Alert, Button, Field, Input, Modal, Select, Textarea } from '../ui';
import { MONTH_NAMES, PAYMENT_MODE_LABELS, periodLabel } from '../../utils/format';

const thisPeriod = () => {
  const now = new Date();
  return { month: now.getMonth() + 1, year: now.getFullYear() };
};

/**
 * Open a payroll run, or edit the one that is open.
 *
 * The period cannot change once a run exists. A run is identified by its
 * month — payslips carry that month, and the database allows only one live
 * run per period — so moving a run from March to April would quietly relabel
 * every payslip under it.
 */
export default function PayrollRunForm({ open, run, onClose, onSaved }) {
  const toast = useToast();
  const editing = Boolean(run);

  const [form, setForm] = useState(() => {
    const p = thisPeriod();
    return {
      periodMonth: p.month,
      periodYear: p.year,
      label: '',
      payDate: '',
      paymentMode: 'bank_transfer',
      currency: 'INR',
      notes: '',
    };
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (run) {
      setForm({
        periodMonth: run.periodMonth,
        periodYear: run.periodYear,
        label: run.label || '',
        payDate: run.payDate || '',
        paymentMode: run.paymentMode || 'bank_transfer',
        currency: run.currency || 'INR',
        notes: run.notes || '',
      });
    } else {
      const p = thisPeriod();
      // Salary for a month is normally paid in the next one, so the default
      // pay date is the first of the following month rather than today.
      const payDate = new Date(Date.UTC(p.year, p.month, 1)).toISOString().slice(0, 10);
      setForm({
        periodMonth: p.month,
        periodYear: p.year,
        label: '',
        payDate,
        paymentMode: 'bank_transfer',
        currency: 'INR',
        notes: '',
      });
    }
  }, [open, run]);

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((p) => (p[key] ? { ...p, [key]: undefined } : p));
  };

  const submit = async () => {
    setSaving(true);
    try {
      const payload = editing
        ? {
            label: form.label.trim(),
            payDate: form.payDate || undefined,
            paymentMode: form.paymentMode,
            notes: form.notes.trim(),
          }
        : {
            periodMonth: Number(form.periodMonth),
            periodYear: Number(form.periodYear),
            label: form.label.trim(),
            payDate: form.payDate || undefined,
            paymentMode: form.paymentMode,
            currency: form.currency.trim().toUpperCase() || 'INR',
            notes: form.notes.trim(),
          };

      const id = run?._id || run?.id;
      const res = editing
        ? await payrollApi.updateRun(id, payload)
        : await payrollApi.createRun(payload);

      toast.success(
        editing
          ? `Run ${res.data?.runCode || ''} updated.`
          : `Opened payroll for ${periodLabel(Number(form.periodMonth), Number(form.periodYear))}.`
      );
      onSaved(res.data);
      onClose();
    } catch (err) {
      if (err.details && typeof err.details === 'object') setErrors(err.details);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const years = [];
  const current = new Date().getFullYear();
  for (let y = current + 1; y >= current - 4; y -= 1) years.push(y);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={editing ? `Edit run ${run?.runCode || ''}` : 'New payroll run'}
      subtitle={
        editing
          ? 'The period cannot change — payslips under this run carry it.'
          : 'Opens the month. Payslips are generated in the next step, once the run exists.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving}>
            {editing ? 'Save changes' : 'Open run'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Payroll month" required error={errors.periodMonth}>
          {editing ? (
            <Input value={MONTH_NAMES[form.periodMonth - 1]} disabled />
          ) : (
            <Select value={form.periodMonth} onChange={set('periodMonth')}>
              {MONTH_NAMES.map((name, i) => (
                <option key={name} value={i + 1}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <Field label="Year" required error={errors.periodYear}>
          {editing ? (
            <Input value={form.periodYear} disabled />
          ) : (
            <Select value={form.periodYear} onChange={set('periodYear')}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <Field
          label="Pay date"
          error={errors.payDate}
          hint="When the money actually goes out."
        >
          <Input type="date" value={form.payDate} onChange={set('payDate')} />
        </Field>

        <Field label="Payment mode" error={errors.paymentMode}>
          <Select value={form.paymentMode} onChange={set('paymentMode')}>
            {Object.entries(PAYMENT_MODE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label="Label"
          className="sm:col-span-2"
          error={errors.label}
          hint="Optional. Defaults to the month and year."
        >
          <Input
            value={form.label}
            onChange={set('label')}
            placeholder={periodLabel(Number(form.periodMonth), Number(form.periodYear))}
          />
        </Field>

        {!editing && (
          <div className="sm:col-span-2">
            <Alert variant="info" title="One live run per month">
              If this month already has a run that has not been cancelled, opening another is
              refused — two payrolls for one month is how people get paid twice.
            </Alert>
          </div>
        )}

        <Field label="Notes" className="sm:col-span-2" error={errors.notes}>
          <Textarea
            value={form.notes}
            onChange={set('notes')}
            rows={2}
            placeholder="Anything about this month — a bonus cycle, an arrears batch."
          />
        </Field>
      </div>
    </Modal>
  );
}
