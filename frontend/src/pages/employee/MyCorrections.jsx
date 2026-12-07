import { useCallback, useEffect, useMemo, useState } from 'react';
import { ClipboardList, Clock, MessageSquareQuote, Plus, UserCheck } from 'lucide-react';
import { correctionApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  SkeletonRows,
  StatusPill,
  Tabs,
  Textarea,
} from '../../components/ui';
import { formatDateKey, formatTime, timeAgo, todayKey } from '../../utils/format';

const STATUS_BADGE = {
  pending: 'badge-warning',
  approved: 'badge-success',
  rejected: 'badge-danger',
};

const STATUS_LABEL = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };

const TABS = ['all', 'pending', 'approved', 'rejected'];
const TAB_LABEL = { all: 'All', ...STATUS_LABEL };

const EMPTY_FORM = { date: '', clockIn: '', clockOut: '', reason: '' };

/**
 * The API stores the requested punches as timestamps, so an 'HH:mm' entry is
 * combined with the chosen day and sent as an ISO datetime in the employee's
 * own timezone — the same clock they read the time off.
 */
function toIso(dateKey, hhmm) {
  if (!dateKey || !hhmm) return null;
  const at = new Date(`${dateKey}T${hhmm}:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export default function MyCorrections() {
  const toast = useToast();

  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('all');

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const res = await correctionApi.listMine();
      if (signal?.cancelled) return;
      setRequests(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      if (signal?.cancelled) return;
      setError(err.message);
    } finally {
      if (!signal?.cancelled) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const signal = { cancelled: false };
    load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  const counts = useMemo(() => {
    const out = { all: requests.length };
    for (const key of TABS.slice(1)) out[key] = requests.filter((r) => r.status === key).length;
    return out;
  }, [requests]);

  const visible = tab === 'all' ? requests : requests.filter((r) => r.status === tab);

  const noTimes = !form.clockIn && !form.clockOut;
  const today = todayKey();
  const futureDate = Boolean(form.date && form.date > today);

  const openForm = () => {
    setForm(EMPTY_FORM);
    setFieldErrors({});
    setFormError('');
    setFormOpen(true);
  };

  const setField = (key) => (event) => {
    const { value } = event.target;
    setForm((f) => ({ ...f, [key]: value }));
    setFieldErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  };

  const onSubmit = async (event) => {
    event.preventDefault();
    setFormError('');

    if (noTimes) {
      setFormError(
        'Enter the clock-in time, the clock-out time, or both — otherwise there is nothing to correct.'
      );
      return;
    }
    if (futureDate) {
      setFieldErrors({ date: 'You can only ask for a correction for today or an earlier day.' });
      return;
    }

    const payload = { date: form.date, reason: form.reason.trim() };
    const inIso = toIso(form.date, form.clockIn);
    const outIso = toIso(form.date, form.clockOut);
    if (inIso) payload.requestedClockIn = inIso;
    if (outIso) payload.requestedClockOut = outIso;

    setSubmitting(true);
    try {
      await correctionApi.create(payload);
      toast.success(`Correction requested for ${formatDateKey(form.date)}.`);
      setFormOpen(false);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      if (err.details && typeof err.details === 'object') {
        setFieldErrors(err.details);
      } else {
        setFormError(err.message);
      }
      toast.fromError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Correction Requests"
        subtitle="Use this when a day was not recorded as it happened — you forgot to scan the QR code, or the code was not available at your workplace. An administrator checks the request and writes the times onto your attendance."
        actions={
          <Button icon={Plus} onClick={openForm}>
            Request correction
          </Button>
        }
      />

      {loading && !requests.length ? (
        <Card>
          <SkeletonRows rows={4} cols={4} />
        </Card>
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => load()} />
        </Card>
      ) : !requests.length ? (
        <Card>
          <EmptyState
            icon={ClipboardList}
            title="No corrections requested"
            message="Nothing to show yet. If a day is missing or the times are wrong, ask for it to be corrected rather than scanning late."
            action={
              <Button icon={Plus} onClick={openForm}>
                Request correction
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          <Tabs
            tabs={TABS.map((value) => ({ value, label: TAB_LABEL[value], count: counts[value] }))}
            active={tab}
            onChange={setTab}
          />

          {!visible.length ? (
            <Card>
              <EmptyState
                icon={ClipboardList}
                title={`Nothing ${TAB_LABEL[tab].toLowerCase()}`}
                message="Switch to another tab to see your other requests."
              />
            </Card>
          ) : (
            <div className="space-y-4">
              {visible.map((request) => (
                <CorrectionRow key={request._id} request={request} />
              ))}
            </div>
          )}
        </>
      )}

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title="Request an attendance correction"
        subtitle="Tell your administrator what the times should have been."
        footer={
          <>
            <Button variant="secondary" onClick={() => setFormOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="correction-request-form"
              loading={submitting}
              disabled={!form.date || noTimes || !form.reason.trim() || futureDate}
            >
              Submit request
            </Button>
          </>
        }
      >
        <form id="correction-request-form" onSubmit={onSubmit} className="space-y-4">
          {formError && <Alert variant="danger">{formError}</Alert>}

          <Field
            label="Which day?"
            required
            error={fieldErrors.date || (futureDate ? 'Choose today or an earlier day.' : '')}
          >
            <Input
              type="date"
              value={form.date}
              max={today}
              onChange={setField('date')}
              error={fieldErrors.date || futureDate}
              required
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Clock-in time" error={fieldErrors.requestedClockIn}>
              <Input
                type="time"
                value={form.clockIn}
                onChange={setField('clockIn')}
                error={fieldErrors.requestedClockIn}
              />
            </Field>
            <Field label="Clock-out time" error={fieldErrors.requestedClockOut}>
              <Input
                type="time"
                value={form.clockOut}
                onChange={setField('clockOut')}
                error={fieldErrors.requestedClockOut}
              />
            </Field>
          </div>

          <Alert variant={noTimes ? 'warning' : 'info'}>
            {noTimes
              ? 'Enter at least one of the two times. Leave the other blank if only one punch is missing.'
              : 'Leave a time blank if that punch was recorded correctly — only the times you fill in will be changed.'}
          </Alert>

          <Field
            label="What went wrong?"
            required
            error={fieldErrors.reason}
            hint="At least a few words — for example “the QR code screen was switched off when I arrived”."
          >
            <Textarea
              rows={4}
              value={form.reason}
              onChange={setField('reason')}
              error={fieldErrors.reason}
              placeholder="Explain why the day was not recorded correctly."
              maxLength={1000}
              required
            />
          </Field>
        </form>
      </Modal>
    </>
  );
}

function CorrectionRow({ request }) {
  return (
    <Card className="p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[0.95rem] font-bold tnum text-navy-900">
              {formatDateKey(request.date, { withDay: true })}
            </h3>
            <StatusPill badgeClass={STATUS_BADGE[request.status] || 'badge-neutral'}>
              {STATUS_LABEL[request.status] || request.status}
            </StatusPill>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-slateish-600">
            <span className="flex items-center gap-1.5">
              <Clock size={14} className="text-slateish-400" />
              Clock in{' '}
              <span className="font-semibold tnum text-navy-900">
                {request.requestedClockIn ? formatTime(request.requestedClockIn) : 'unchanged'}
              </span>
            </span>
            <span className="flex items-center gap-1.5">
              <Clock size={14} className="text-slateish-400" />
              Clock out{' '}
              <span className="font-semibold tnum text-navy-900">
                {request.requestedClockOut ? formatTime(request.requestedClockOut) : 'unchanged'}
              </span>
            </span>
          </div>

          <p className="mt-2 text-[0.85rem] leading-relaxed text-slateish-600">{request.reason}</p>

          <p className="mt-2 text-[0.75rem] text-slateish-400">
            Submitted {timeAgo(request.createdAt)}
          </p>

          {request.reviewNote && (
            <div className="mt-3 flex gap-2.5 rounded-xl bg-slateish-50 px-3.5 py-3">
              <MessageSquareQuote size={15} className="mt-0.5 shrink-0 text-slateish-400" />
              <div className="min-w-0">
                <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
                  Reviewer&apos;s note
                </p>
                <p className="mt-0.5 text-[0.85rem] leading-relaxed text-slateish-700">
                  {request.reviewNote}
                </p>
              </div>
            </div>
          )}

          {request.reviewedBy?.name && (
            <p className="mt-2 flex items-center gap-1.5 text-[0.75rem] text-slateish-400">
              <UserCheck size={13} />
              Reviewed by {request.reviewedBy.name}
              {request.reviewedAt ? ` ${timeAgo(request.reviewedAt)}` : ''}
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}
