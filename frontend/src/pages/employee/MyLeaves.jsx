import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarRange, MessageSquareQuote, PlaneTakeoff, Plus, UserCheck } from 'lucide-react';
import { leaveApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  SkeletonRows,
  StatusPill,
  Tabs,
  Textarea,
} from '../../components/ui';
import { LEAVE_TYPE_LABELS, formatDateKey, timeAgo, todayKey } from '../../utils/format';

const STATUS_BADGE = {
  pending: 'badge-warning',
  approved: 'badge-success',
  rejected: 'badge-danger',
  cancelled: 'badge-neutral',
};

const STATUS_LABEL = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

const TABS = ['all', 'pending', 'approved', 'rejected', 'cancelled'];
const TAB_LABEL = { all: 'All', ...STATUS_LABEL };

const EMPTY_FORM = { type: 'casual', fromDate: '', toDate: '', reason: '' };

/** Leave dates are stored as timestamps; the UI only ever deals in day keys. */
const dayKeyOf = (iso) => (iso ? String(iso).slice(0, 10) : '');

/** Inclusive day count between two 'YYYY-MM-DD' keys, or 0 when invalid. */
function inclusiveDays(fromKey, toKey) {
  if (!fromKey || !toKey) return 0;
  const [fy, fm, fd] = fromKey.split('-').map(Number);
  const [ty, tm, td] = toKey.split('-').map(Number);
  const from = Date.UTC(fy, fm - 1, fd);
  const to = Date.UTC(ty, tm - 1, td);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 0;
  return Math.round((to - from) / 86400000) + 1;
}

export default function MyLeaves() {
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

  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const res = await leaveApi.listMine();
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

  const dayCount = inclusiveDays(form.fromDate, form.toDate);
  const rangeInvalid = Boolean(form.fromDate && form.toDate && dayCount === 0);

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

    if (rangeInvalid) {
      setFieldErrors({ toDate: 'The last day cannot be before the first day.' });
      return;
    }

    setSubmitting(true);
    try {
      await leaveApi.create({
        type: form.type,
        fromDate: form.fromDate,
        toDate: form.toDate,
        reason: form.reason.trim(),
      });
      toast.success(`Leave requested for ${dayCount} day${dayCount === 1 ? '' : 's'}.`);
      setFormOpen(false);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      // Per-field messages from the server land on the matching input; anything
      // else is a whole-form problem such as an overlapping request.
      if (err.details && typeof err.details === 'object') {
        setFieldErrors(err.details);
        setFormError('');
      } else {
        setFormError(err.message);
      }
      toast.fromError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const onCancel = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await leaveApi.cancel(cancelTarget._id);
      toast.success('Leave request cancelled.');
      setCancelTarget(null);
      await load();
    } catch (err) {
      toast.fromError(err);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <>
      <PageHeader
        title="My Leave Requests"
        subtitle="Apply for leave and follow each request through to a decision."
        actions={
          <Button icon={Plus} onClick={openForm}>
            Request leave
          </Button>
        }
      />

      {loading && !requests.length ? (
        <Card>
          <SkeletonRows rows={5} cols={4} />
        </Card>
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => load()} />
        </Card>
      ) : !requests.length ? (
        <Card>
          <EmptyState
            icon={PlaneTakeoff}
            title="You have not requested any leave"
            message="Submit a request and your administrator will approve or decline it. Approved days are marked on your attendance calendar automatically."
            action={
              <Button icon={Plus} onClick={openForm}>
                Request leave
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          <Tabs
            tabs={TABS.map((value) => ({
              value,
              label: TAB_LABEL[value],
              count: counts[value],
            }))}
            active={tab}
            onChange={setTab}
          />

          {!visible.length ? (
            <Card>
              <EmptyState
                icon={PlaneTakeoff}
                title={`Nothing ${TAB_LABEL[tab].toLowerCase()}`}
                message="Switch to another tab to see your other requests."
              />
            </Card>
          ) : (
            <div className="space-y-4">
              {visible.map((request) => (
                <LeaveRow
                  key={request._id}
                  request={request}
                  onCancel={() => setCancelTarget(request)}
                />
              ))}
            </div>
          )}
        </>
      )}

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title="Request leave"
        subtitle="Your administrator reviews every request."
        footer={
          <>
            <Button variant="secondary" onClick={() => setFormOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="leave-request-form"
              loading={submitting}
              disabled={!form.fromDate || !form.toDate || !form.reason.trim() || rangeInvalid}
            >
              Submit request
            </Button>
          </>
        }
      >
        <form id="leave-request-form" onSubmit={onSubmit} className="space-y-4">
          {formError && <Alert variant="danger">{formError}</Alert>}

          <Field label="Type of leave" required error={fieldErrors.type}>
            <Select value={form.type} onChange={setField('type')} error={fieldErrors.type}>
              {Object.entries(LEAVE_TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="First day" required error={fieldErrors.fromDate}>
              <Input
                type="date"
                value={form.fromDate}
                onChange={setField('fromDate')}
                error={fieldErrors.fromDate}
                required
              />
            </Field>
            <Field
              label="Last day"
              required
              error={fieldErrors.toDate || (rangeInvalid ? 'The last day cannot be before the first day.' : '')}
            >
              <Input
                type="date"
                value={form.toDate}
                min={form.fromDate || undefined}
                onChange={setField('toDate')}
                error={fieldErrors.toDate || rangeInvalid}
                required
              />
            </Field>
          </div>

          <div className="rounded-xl bg-slateish-50 px-4 py-3">
            <p className="text-[0.8rem] text-slateish-600">
              {dayCount > 0 ? (
                <>
                  This request covers{' '}
                  <span className="font-bold tnum text-navy-900">
                    {dayCount} day{dayCount === 1 ? '' : 's'}
                  </span>
                  , both dates included.
                </>
              ) : (
                'Choose both dates to see how many days this covers.'
              )}
            </p>
          </div>

          <Field
            label="Reason"
            required
            error={fieldErrors.reason}
            hint="At least a few words, so your administrator can decide."
          >
            <Textarea
              rows={4}
              value={form.reason}
              onChange={setField('reason')}
              error={fieldErrors.reason}
              placeholder="Why do you need these days off?"
              maxLength={1000}
              required
            />
          </Field>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={onCancel}
        loading={cancelling}
        title="Cancel this leave request?"
        confirmLabel="Cancel request"
        message={
          cancelTarget
            ? `Your ${
                LEAVE_TYPE_LABELS[cancelTarget.type] || cancelTarget.type
              } request for ${formatDateKey(dayKeyOf(cancelTarget.fromDate))} to ${formatDateKey(
                dayKeyOf(cancelTarget.toDate)
              )} will be withdrawn. You can submit a new request afterwards.`
            : ''
        }
      />
    </>
  );
}

function LeaveRow({ request, onCancel }) {
  const fromKey = dayKeyOf(request.fromDate);
  const toKey = dayKeyOf(request.toDate);
  const isPast = toKey && toKey < todayKey();

  return (
    <Card className="p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[0.95rem] font-bold text-navy-900">
              {LEAVE_TYPE_LABELS[request.type] || request.type}
            </h3>
            <StatusPill badgeClass={STATUS_BADGE[request.status]}>
              {STATUS_LABEL[request.status] || request.status}
            </StatusPill>
            {isPast && request.status === 'approved' && (
              <StatusPill badgeClass="badge-neutral">Past</StatusPill>
            )}
          </div>

          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slateish-600">
            <CalendarRange size={14} className="text-slateish-400" />
            <span className="font-semibold tnum text-navy-900">
              {formatDateKey(fromKey)} – {formatDateKey(toKey)}
            </span>
            <span className="text-slateish-400">·</span>
            <span className="tnum">
              {request.days} day{request.days === 1 ? '' : 's'}
            </span>
          </p>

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

        {request.status === 'pending' && (
          <Button variant="secondary" size="sm" onClick={onCancel} className="shrink-0">
            Cancel request
          </Button>
        )}
      </div>
    </Card>
  );
}
