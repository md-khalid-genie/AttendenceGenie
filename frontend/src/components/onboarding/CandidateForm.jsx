import { useEffect, useState } from 'react';
import { onboardingApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { Button, Field, Input, Modal, Select, Textarea } from '../ui';
import { CANDIDATE_SOURCE_LABELS, ONBOARDING_STATUS_LABELS } from '../../utils/format';

const BLANK = {
  name: '',
  email: '',
  mobile: '',
  department: 'General',
  designation: '',
  officeLocation: '',
  source: 'direct',
  joiningDate: '',
  orientationDate: '',
  notes: '',
};

/**
 * Add a candidate, or edit one already in the pipeline.
 *
 * Email is the pipeline's identity: it is how a duplicate is caught server
 * side, and it is the only field here that cannot be left blank alongside the
 * name. Everything else can be filled in as it arrives, because in practice
 * HR opens the record from an offer acceptance email and learns the rest over
 * the following week.
 */
export default function CandidateForm({ open, candidate, offices, onClose, onSaved }) {
  const toast = useToast();
  const editing = Boolean(candidate);

  const [form, setForm] = useState(BLANK);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (candidate) {
      setForm({
        name: candidate.name || '',
        email: candidate.email || '',
        mobile: candidate.mobile || '',
        department: candidate.department || 'General',
        designation: candidate.designation || '',
        officeLocation: candidate.officeLocation?._id || candidate.officeLocation?.id || '',
        source: candidate.source || 'direct',
        joiningDate: candidate.joiningDate || '',
        orientationDate: candidate.orientationDate || '',
        notes: candidate.notes || '',
        status: candidate.status || 'pending',
      });
    } else {
      setForm(BLANK);
    }
  }, [open, candidate]);

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((p) => (p[key] ? { ...p, [key]: undefined } : p));
  };

  const validate = () => {
    const next = {};
    if (form.name.trim().length < 2) next.name = 'Enter the candidate full name';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      next.email = 'Enter a valid email address';
    }
    const digits = form.mobile.replace(/[\s\-()+]/g, '');
    if (digits && !/^\d{10,15}$/.test(digits)) {
      next.mobile = 'Enter 10-15 digits, or leave blank';
    }
    if (form.joiningDate && form.orientationDate && form.orientationDate > form.joiningDate) {
      next.orientationDate = 'Orientation cannot be after the joining date';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        mobile: form.mobile.replace(/[\s\-()+]/g, ''),
        department: form.department.trim() || 'General',
        designation: form.designation.trim(),
        officeLocation: form.officeLocation || null,
        source: form.source,
        notes: form.notes.trim(),
        // The API treats an absent key as "leave alone" and an empty string
        // as "clear it", so send the keys explicitly either way.
        joiningDate: form.joiningDate || undefined,
        orientationDate: form.orientationDate || undefined,
        ...(editing ? { status: form.status } : {}),
      };

      const res = editing
        ? await onboardingApi.update(candidate.id, payload)
        : await onboardingApi.create(payload);

      toast.success(
        editing ? `${payload.name} updated.` : `${payload.name} added to onboarding.`
      );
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

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={editing ? `Edit ${candidate?.name}` : 'Add a candidate'}
      subtitle={
        editing
          ? 'Changes are recorded in the audit log.'
          : 'The document checklist and background checks are created automatically.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving}>
            {editing ? 'Save changes' : 'Add candidate'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Full name" required error={errors.name}>
          <Input value={form.name} onChange={set('name')} placeholder="Priya Sharma" />
        </Field>
        <Field label="Email" required error={errors.email} hint="Identifies the candidate.">
          <Input
            type="email"
            value={form.email}
            onChange={set('email')}
            placeholder="priya@example.com"
            disabled={editing && Boolean(candidate?.employee)}
          />
        </Field>
        <Field label="Mobile" error={errors.mobile} hint="Optional until they join.">
          <Input value={form.mobile} onChange={set('mobile')} placeholder="9876543210" />
        </Field>
        <Field label="Department" error={errors.department}>
          <Input value={form.department} onChange={set('department')} placeholder="Sales" />
        </Field>
        <Field label="Designation" error={errors.designation}>
          <Input
            value={form.designation}
            onChange={set('designation')}
            placeholder="Relationship Manager"
          />
        </Field>
        <Field label="Office" error={errors.officeLocation}>
          <Select value={form.officeLocation} onChange={set('officeLocation')}>
            <option value="">Not decided yet</option>
            {offices.map((o) => (
              <option key={o._id || o.id} value={o._id || o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Source" error={errors.source}>
          <Select value={form.source} onChange={set('source')}>
            {Object.entries(CANDIDATE_SOURCE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        {editing && (
          <Field label="Status" error={errors.status}>
            <Select value={form.status} onChange={set('status')}>
              {Object.entries(ONBOARDING_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Orientation date" error={errors.orientationDate}>
          <Input type="date" value={form.orientationDate} onChange={set('orientationDate')} />
        </Field>
        <Field label="Joining date" error={errors.joiningDate}>
          <Input type="date" value={form.joiningDate} onChange={set('joiningDate')} />
        </Field>
        <Field label="Notes" className="sm:col-span-2" error={errors.notes}>
          <Textarea
            value={form.notes}
            onChange={set('notes')}
            rows={3}
            placeholder="Anything the next reviewer should know."
          />
        </Field>
      </div>
    </Modal>
  );
}
