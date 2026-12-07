import { useEffect, useMemo, useState } from 'react';
import { employeeApi, payrollApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { Alert, Button, Field, Input, Modal, Select, Textarea, Toggle } from '../ui';
import { PAY_FREQUENCY_LABELS, formatMoney } from '../../utils/format';

/** The six components that make up monthly gross, in the order they read. */
const EARNINGS = [
  ['basic', 'Basic', 'Usually 40-50% of gross.'],
  ['hra', 'House rent allowance', ''],
  ['conveyance', 'Conveyance', ''],
  ['medical', 'Medical', ''],
  ['specialAllowance', 'Special allowance', 'The balancing figure.'],
  ['otherAllowance', 'Other allowance', ''],
];

/** Taken from the employee every month. */
const DEDUCTIONS = [
  ['pfEmployee', 'Provident fund', ''],
  ['esiEmployee', 'ESI', ''],
  ['professionalTax', 'Professional tax', ''],
  ['incomeTax', 'Income tax (TDS)', ''],
  ['otherDeduction', 'Other deduction', ''],
];

/** Paid by the company on top. Part of CTC, never taken from the employee. */
const EMPLOYER = [
  ['pfEmployer', 'Provident fund (employer)', ''],
  ['esiEmployer', 'ESI (employer)', ''],
];

const BLANK = {
  employee: '',
  effectiveFrom: '',
  currency: 'INR',
  payFrequency: 'monthly',
  notes: '',
  makeActive: true,
  ...Object.fromEntries([...EARNINGS, ...DEDUCTIONS, ...EMPLOYER].map(([k]) => [k, ''])),
};

const n = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * Create a salary structure, or revise one.
 *
 * The employee cannot change once a structure exists, for the same reason an
 * exit stays with the person it was opened for: a structure that moved from
 * one person to another would silently carry the first person's figures onto
 * the second — and payslips point back here.
 *
 * Totals are previewed live but never sent. The server stores components and
 * Postgres derives gross, deductions, net and CTC, so what this panel shows
 * is a forecast of what the database will compute, not a second opinion.
 */
export default function SalaryStructureForm({ open, structure, onClose, onSaved }) {
  const toast = useToast();
  const editing = Boolean(structure);

  const [form, setForm] = useState(BLANK);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [staff, setStaff] = useState([]);
  const [loadingStaff, setLoadingStaff] = useState(false);

  useEffect(() => {
    if (!open || editing) return undefined;
    let cancelled = false;
    setLoadingStaff(true);
    employeeApi
      .list({ limit: 200, isActive: true })
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res.data) ? res.data : res.data?.items || [];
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
    if (structure) {
      setForm({
        ...BLANK,
        employee: structure.employee?._id || structure.employee?.id || '',
        effectiveFrom: structure.effectiveFrom || '',
        currency: structure.currency || 'INR',
        payFrequency: structure.payFrequency || 'monthly',
        notes: structure.notes || '',
        makeActive: structure.status === 'active',
        ...Object.fromEntries(
          [...EARNINGS, ...DEDUCTIONS, ...EMPLOYER].map(([k]) => [k, structure[k] ?? ''])
        ),
      });
    } else {
      setForm({ ...BLANK, effectiveFrom: new Date().toISOString().slice(0, 8) + '01' });
    }
  }, [open, structure]);

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((p) => (p[key] ? { ...p, [key]: undefined } : p));
  };

  const totals = useMemo(() => {
    const gross = EARNINGS.reduce((sum, [k]) => sum + n(form[k]), 0);
    const deductions = DEDUCTIONS.reduce((sum, [k]) => sum + n(form[k]), 0);
    const employer = EMPLOYER.reduce((sum, [k]) => sum + n(form[k]), 0);
    return {
      gross,
      deductions,
      employer,
      net: gross - deductions,
      ctcMonthly: gross + employer,
      ctcAnnual: (gross + employer) * 12,
    };
  }, [form]);

  const validate = () => {
    const next = {};
    if (!editing && !form.employee) next.employee = 'Choose whose salary this is';
    if (!form.effectiveFrom) next.effectiveFrom = 'Say when this salary takes effect';
    if (totals.gross <= 0) next.basic = 'A salary needs at least one earning component';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const components = Object.fromEntries(
        [...EARNINGS, ...DEDUCTIONS, ...EMPLOYER].map(([k]) => [k, n(form[k])])
      );
      const payload = {
        effectiveFrom: form.effectiveFrom,
        currency: form.currency.trim().toUpperCase() || 'INR',
        payFrequency: form.payFrequency,
        notes: form.notes.trim(),
        ...components,
        ...(editing ? {} : { employee: form.employee, status: form.makeActive ? 'active' : 'draft' }),
      };

      const id = structure?._id || structure?.id;
      const res = editing
        ? await payrollApi.updateStructure(id, payload)
        : await payrollApi.createStructure(payload);

      const who =
        res.data?.employee?.name ||
        staff.find((s) => (s._id || s.id) === form.employee)?.name ||
        'the employee';
      toast.success(
        editing
          ? `Salary structure updated for ${who}.`
          : `Salary structure created for ${who}${form.makeActive ? ' and made live' : ' as a draft'}.`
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

  const lockedEmployee = editing
    ? `${structure?.employee?.name || 'Unknown'} · ${structure?.employee?.employeeId || '—'}`
    : '';

  const amountField = ([key, label, hint]) => (
    <Field key={key} label={label} hint={hint || undefined} error={errors[key]}>
      <Input
        type="number"
        min={0}
        step="0.01"
        inputMode="decimal"
        placeholder="0"
        value={form[key]}
        onChange={set(key)}
      />
    </Field>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={editing ? `Edit ${structure?.structureCode || 'structure'}` : 'New salary structure'}
      subtitle={
        editing
          ? 'Changes are recorded in the audit log. Payslips already issued are unaffected.'
          : 'Monthly amounts. Gross, net and CTC are derived — you do not enter them.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving}>
            {editing ? 'Save changes' : 'Create structure'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field
            label="Employee"
            required={!editing}
            error={errors.employee}
            className="sm:col-span-3"
            hint={
              editing
                ? 'A structure stays with the person it was created for.'
                : 'Only active employees can be given a salary structure.'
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

          <Field
            label="Effective from"
            required
            error={errors.effectiveFrom}
            hint="The first payroll month this applies to."
          >
            <Input type="date" value={form.effectiveFrom} onChange={set('effectiveFrom')} />
          </Field>

          <Field label="Pay frequency" error={errors.payFrequency}>
            <Select value={form.payFrequency} onChange={set('payFrequency')}>
              {Object.entries(PAY_FREQUENCY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Currency" error={errors.currency}>
            <Input value={form.currency} onChange={set('currency')} maxLength={8} />
          </Field>
        </div>

        <section>
          <h4 className="mb-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            Earnings — monthly
          </h4>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{EARNINGS.map(amountField)}</div>
        </section>

        <section>
          <h4 className="mb-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            Deductions — taken from the employee
          </h4>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{DEDUCTIONS.map(amountField)}</div>
        </section>

        <section>
          <h4 className="mb-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            Employer contributions — cost to company, not deducted
          </h4>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{EMPLOYER.map(amountField)}</div>
        </section>

        <div className="rounded-2xl bg-slateish-50 p-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ['Gross monthly', totals.gross],
              ['Deductions', totals.deductions],
              ['Net monthly', totals.net],
              ['CTC annual', totals.ctcAnnual],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
                  {label}
                </p>
                <p className="mt-1 text-lg font-bold tnum text-navy-900">
                  {formatMoney(value, form.currency || 'INR')}
                </p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-slateish-500">
            A preview. The database derives these from the components above when you save, so what
            is stored can never disagree with its own lines.
          </p>
        </div>

        {totals.net < 0 && (
          <Alert variant="danger" title="Deductions exceed earnings">
            This structure would pay {formatMoney(totals.net, form.currency || 'INR')} a month.
            Check the deduction figures.
          </Alert>
        )}

        {!editing && (
          <Toggle
            checked={form.makeActive}
            onChange={(v) => setForm((f) => ({ ...f, makeActive: v }))}
            label="Make this the live structure"
          />
        )}
        {!editing && form.makeActive && (
          <p className="-mt-2 text-xs text-slateish-500">
            Any structure this employee already has in force will be superseded and closed off the
            day before this one starts.
          </p>
        )}

        <Field label="Notes" error={errors.notes} hint="Visible to admins only.">
          <Textarea
            value={form.notes}
            onChange={set('notes')}
            rows={2}
            placeholder="Anything the next reviewer should know — a revision reason, an approval reference."
          />
        </Field>
      </div>
    </Modal>
  );
}
