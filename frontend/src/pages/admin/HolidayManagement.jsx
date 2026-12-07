import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { holidayApi, locationApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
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
  Select,
  Textarea,
} from '../../components/ui';
import { DAY_NAMES, formatDateKey, todayKey } from '../../utils/format';

const TYPE_BADGE = { public: 'info', optional: 'warning', company: 'neutral' };
const TYPE_LABEL = { public: 'Public', optional: 'Optional', company: 'Company' };

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export default function HolidayManagement() {
  const toast = useToast();
  const currentYear = new Date().getFullYear();

  const [year, setYear] = useState(currentYear);
  const [holidays, setHolidays] = useState([]);
  const [offices, setOffices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({
    name: '',
    date: todayKey(),
    type: 'public',
    description: '',
    officeLocation: '',
  });
  const [formErrors, setFormErrors] = useState({});
  const [formAlert, setFormAlert] = useState('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await locationApi.list();
        if (!cancelled) setOffices(res.data);
      } catch {
        // Holidays can still be managed company-wide without the office list.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await holidayApi.list({ year });
        if (!cancelled) setHolidays(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setHolidays([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [year, reloadKey]);

  const byMonth = useMemo(() => {
    const groups = new Map();
    for (const h of holidays) {
      const monthIndex = Number(h.date.slice(5, 7)) - 1;
      if (!groups.has(monthIndex)) groups.set(monthIndex, []);
      groups.get(monthIndex).push(h);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [holidays]);

  const openCreate = () => {
    setEditing('new');
    setForm({
      name: '',
      date: `${year}-01-01`,
      type: 'public',
      description: '',
      officeLocation: '',
    });
    setFormErrors({});
    setFormAlert('');
  };

  const openEdit = (holiday) => {
    setEditing(holiday);
    setForm({
      name: holiday.name,
      date: holiday.date,
      type: holiday.type,
      description: holiday.description || '',
      officeLocation: holiday.officeLocation?._id || '',
    });
    setFormErrors({});
    setFormAlert('');
  };

  const save = useCallback(async () => {
    setSaving(true);
    setFormErrors({});
    setFormAlert('');
    const payload = {
      name: form.name.trim(),
      date: form.date,
      type: form.type,
      description: form.description.trim(),
      officeLocation: form.officeLocation || null,
    };
    try {
      if (editing === 'new') {
        await holidayApi.create(payload);
        toast.success(`${payload.name} added to the calendar.`);
      } else {
        await holidayApi.update(editing.id, payload);
        toast.success(`${payload.name} updated.`);
      }
      setEditing(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      // 409 means a holiday already exists for that date and office.
      if (err.details && typeof err.details === 'object') setFormErrors(err.details);
      else setFormAlert(err.message);
    } finally {
      setSaving(false);
    }
  }, [form, editing, toast]);

  const remove = useCallback(async () => {
    setDeleting(true);
    try {
      await holidayApi.remove(deleteTarget.id);
      toast.success(`${deleteTarget.name} removed.`);
      setDeleteTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast.fromError(err);
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, toast]);

  return (
    <>
      <PageHeader
        title="Holiday Calendar"
        subtitle="Holidays are excluded from the scheduled working days in every attendance summary."
        actions={
          <Button variant="primary" icon={Plus} onClick={openCreate}>
            Add holiday
          </Button>
        }
      />

      <div className="mb-5 flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          icon={ChevronLeft}
          onClick={() => setYear((y) => y - 1)}
          aria-label="Previous year"
        />
        <Select
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
          className="!w-auto"
          aria-label="Year"
        >
          {Array.from({ length: 7 }, (_, i) => currentYear - 2 + i).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </Select>
        <Button
          variant="secondary"
          size="sm"
          iconRight={ChevronRight}
          onClick={() => setYear((y) => y + 1)}
          aria-label="Next year"
        />
        {!loading && !error && (
          <span className="ml-2 text-[0.8rem] text-slateish-500 tnum">
            {holidays.length} holiday{holidays.length === 1 ? '' : 's'} in {year}
          </span>
        )}
      </div>

      {loading ? (
        <LoadingBlock label="Loading the holiday calendar…" />
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      ) : holidays.length === 0 ? (
        <Card>
          <EmptyState
            icon={CalendarDays}
            title={`No holidays recorded for ${year}`}
            message="Add your holidays so nobody is counted absent on a day the office was closed."
            action={
              <Button variant="primary" icon={Plus} onClick={openCreate}>
                Add a holiday
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-5">
          {byMonth.map(([monthIndex, items]) => (
            <Card key={monthIndex}>
              <div className="flex items-center justify-between gap-4 border-b border-slateish-200/70 px-5 py-3">
                <h3 className="text-[0.9rem] font-bold text-navy-900">
                  {MONTH_NAMES[monthIndex]} {year}
                </h3>
                <span className="text-[0.75rem] font-semibold tnum text-slateish-400">
                  {items.length}
                </span>
              </div>
              <ul className="divide-y divide-slateish-100">
                {items.map((h) => (
                  <li
                    key={h.id}
                    className="flex flex-wrap items-center gap-3 px-5 py-3.5 sm:flex-nowrap"
                  >
                    <div className="flex h-12 w-14 shrink-0 flex-col items-center justify-center rounded-xl bg-navy-50">
                      <span className="text-base font-bold tnum leading-none text-navy-900">
                        {h.date.slice(8, 10)}
                      </span>
                      <span className="mt-0.5 text-[0.62rem] font-bold uppercase tracking-wider text-navy-500">
                        {DAY_NAMES[h.dayOfWeek]?.slice(0, 3)}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[0.9rem] font-semibold text-navy-900">
                        {h.name}
                      </p>
                      <p className="truncate text-[0.76rem] text-slateish-500">
                        {formatDateKey(h.date, { withDay: true })}
                        {h.description ? ` · ${h.description}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Badge variant={TYPE_BADGE[h.type] || 'neutral'}>
                        {TYPE_LABEL[h.type] || h.type}
                      </Badge>
                      <Badge variant="neutral">
                        {h.officeLocation?.name || 'All offices'}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={Pencil}
                        onClick={() => openEdit(h)}
                        aria-label={`Edit ${h.name}`}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={Trash2}
                        onClick={() => setDeleteTarget(h)}
                        aria-label={`Delete ${h.name}`}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add holiday' : `Edit ${editing?.name || 'holiday'}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" loading={saving} onClick={save}>
              {editing === 'new' ? 'Add holiday' : 'Save changes'}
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
          <Field label="Name" required error={formErrors.name}>
            <Input
              value={form.name}
              error={formErrors.name}
              maxLength={120}
              placeholder="Republic Day"
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </Field>
          <Field label="Date" required error={formErrors.date}>
            <Input
              type="date"
              value={form.date}
              error={formErrors.date}
              onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
            />
          </Field>
          <Field label="Type" error={formErrors.type}>
            <Select
              value={form.type}
              error={formErrors.type}
              onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}
            >
              <option value="public">Public holiday</option>
              <option value="optional">Optional holiday</option>
              <option value="company">Company holiday</option>
            </Select>
          </Field>
          <Field
            label="Office"
            error={formErrors.officeLocation}
            hint="Leave as all offices unless only one location closes."
          >
            <Select
              value={form.officeLocation}
              error={formErrors.officeLocation}
              onChange={(e) => setForm((f) => ({ ...f, officeLocation: e.target.value }))}
            >
              <option value="">All offices</option>
              {offices.map((o) => (
                <option key={o._id} value={o._id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Description" error={formErrors.description}>
            <Textarea
              value={form.description}
              error={formErrors.description}
              maxLength={500}
              rows={2}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={remove}
        loading={deleting}
        title="Remove this holiday?"
        confirmLabel="Remove holiday"
        message={
          deleteTarget
            ? `${deleteTarget.name} on ${formatDateKey(
                deleteTarget.date
              )} will be removed. That day will count as a working day again in attendance summaries.`
            : ''
        }
      />
    </>
  );
}
