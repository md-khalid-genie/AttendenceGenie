import { useCallback, useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { CalendarOff, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { leaveApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Avatar,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Modal,
  PageHeader,
  Pagination,
  SkeletonRows,
  StatusPill,
  Tabs,
  Textarea,
} from '../../components/ui';
import { LEAVE_TYPE_LABELS, formatDateTime, timeAgo } from '../../utils/format';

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

const PAGE_SIZE = 25;

/** Leave dates are stored as UTC-midnight Dates, so render them in UTC. */
function leaveDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${d.toLocaleString('en-GB', {
    month: 'short',
    timeZone: 'UTC',
  })} ${d.getUTCFullYear()}`;
}

export default function LeaveAdmin() {
  const { refreshBadges } = useOutletContext();
  const toast = useToast();

  const [tab, setTab] = useState('pending');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [counts, setCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [pendingDecision, setPendingDecision] = useState(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [tab]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await leaveApi.list({ status: tab, page, limit: PAGE_SIZE });
        if (cancelled) return;
        setRows(res.data);
        setMeta(res.meta);
        setCounts((c) => ({ ...c, [tab]: res.meta.total }));
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setRows([]);
          setMeta(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, page, reloadKey]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const others = ['pending', 'approved', 'rejected'].filter((s) => s !== tab);
      const results = await Promise.all(
        others.map((status) =>
          leaveApi
            .list({ status, page: 1, limit: 1 })
            .then((res) => [status, res.meta.total])
            .catch(() => null)
        )
      );
      if (cancelled) return;
      setCounts((c) => {
        const next = { ...c };
        for (const row of results) {
          if (row) next[row[0]] = row[1];
        }
        return next;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, reloadKey]);

  const decide = useCallback(async () => {
    const { leave, status } = pendingDecision;
    setSubmitting(true);
    try {
      await leaveApi.review(leave._id, status, note.trim());
      toast.success(
        status === 'approved'
          ? `${leave.employeeName}'s leave approved.`
          : `${leave.employeeName}'s leave rejected.`
      );
      setPendingDecision(null);
      setNote('');
      refreshBadges();
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast.fromError(err);
    } finally {
      setSubmitting(false);
    }
  }, [pendingDecision, note, toast, refreshBadges]);

  return (
    <>
      <PageHeader
        title="Leave Management"
        subtitle="Approve or reject the leave your team has requested."
        actions={
          <Button
            variant="secondary"
            icon={RefreshCw}
            onClick={() => setReloadKey((k) => k + 1)}
            disabled={loading}
          >
            Refresh
          </Button>
        }
      />

      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { value: 'pending', label: 'Pending', count: counts.pending },
          { value: 'approved', label: 'Approved', count: counts.approved },
          { value: 'rejected', label: 'Rejected', count: counts.rejected },
        ]}
      />

      <div className="table-wrap">
        {loading ? (
          <SkeletonRows rows={6} cols={6} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={CalendarOff}
            title={
              tab === 'pending'
                ? 'No leave requests waiting'
                : `No ${STATUS_LABEL[tab].toLowerCase()} leave`
            }
            message={
              tab === 'pending'
                ? 'New requests land here as soon as an employee submits one.'
                : 'Switch tabs to see requests in another state.'
            }
          />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Type</th>
                  <th>From</th>
                  <th>To</th>
                  <th>Days</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Requested</th>
                  {tab === 'pending' && <th aria-label="Decision" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l._id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <Avatar name={l.employeeName} size={34} />
                        <div className="min-w-0">
                          <p className="truncate text-[0.85rem] font-semibold text-navy-900">
                            {l.employeeName}
                          </p>
                          <p className="truncate text-[0.74rem] tnum text-slateish-500">
                            {l.employeeId}
                            {l.employee?.department ? ` · ${l.employee.department}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap">
                      {LEAVE_TYPE_LABELS[l.type] || l.type}
                    </td>
                    <td className="whitespace-nowrap tnum">{leaveDate(l.fromDate)}</td>
                    <td className="whitespace-nowrap tnum">{leaveDate(l.toDate)}</td>
                    <td className="tnum">{l.days}</td>
                    <td className="max-w-[18rem]">
                      <p className="text-[0.82rem] leading-snug text-slateish-600">
                        {l.reason}
                      </p>
                      {l.reviewNote && (
                        <p className="mt-1 text-[0.74rem] italic text-slateish-500">
                          Review note: {l.reviewNote}
                        </p>
                      )}
                    </td>
                    <td>
                      <StatusPill badgeClass={STATUS_BADGE[l.status]}>
                        {STATUS_LABEL[l.status] || l.status}
                      </StatusPill>
                      {l.reviewedBy?.name && (
                        <p className="mt-1 text-[0.72rem] text-slateish-500">
                          by {l.reviewedBy.name}
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      <p className="text-[0.8rem] text-slateish-600">{timeAgo(l.createdAt)}</p>
                      <p className="text-[0.72rem] tnum text-slateish-400">
                        {formatDateTime(l.createdAt)}
                      </p>
                    </td>
                    {tab === 'pending' && (
                      <td>
                        <div className="flex justify-end gap-1.5">
                          <Button
                            variant="success"
                            size="sm"
                            icon={CheckCircle2}
                            onClick={() => {
                              setPendingDecision({ leave: l, status: 'approved' });
                              setNote('');
                            }}
                          >
                            Approve
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            icon={XCircle}
                            onClick={() => {
                              setPendingDecision({ leave: l, status: 'rejected' });
                              setNote('');
                            }}
                          >
                            Reject
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {meta && (
              <Pagination
                page={meta.page}
                pages={meta.pages}
                total={meta.total}
                limit={meta.limit}
                onPage={setPage}
              />
            )}
          </>
        )}
      </div>

      <Modal
        open={Boolean(pendingDecision)}
        onClose={() => setPendingDecision(null)}
        title={
          pendingDecision?.status === 'approved'
            ? 'Approve this leave request'
            : 'Reject this leave request'
        }
        subtitle={
          pendingDecision
            ? `${pendingDecision.leave.employeeName} · ${pendingDecision.leave.days} day${
                pendingDecision.leave.days === 1 ? '' : 's'
              } of ${
                LEAVE_TYPE_LABELS[pendingDecision.leave.type] || pendingDecision.leave.type
              }`
            : ''
        }
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setPendingDecision(null)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              variant={pendingDecision?.status === 'approved' ? 'success' : 'danger'}
              loading={submitting}
              onClick={decide}
            >
              {pendingDecision?.status === 'approved' ? 'Approve leave' : 'Reject leave'}
            </Button>
          </>
        }
      >
        <Alert variant={pendingDecision?.status === 'approved' ? 'warning' : 'danger'}>
          {pendingDecision?.status === 'approved'
            ? 'Approving marks every day in the range as on-leave in attendance. Days where the employee actually punched in keep their real attendance.'
            : 'The request is closed and no attendance is changed.'}
        </Alert>
        {pendingDecision && (
          <>
            <div className="mt-4 rounded-xl bg-slateish-50 p-3 text-[0.82rem]">
              <p className="font-semibold text-navy-900">
                {leaveDate(pendingDecision.leave.fromDate)} –{' '}
                {leaveDate(pendingDecision.leave.toDate)}
              </p>
              <p className="mt-1 leading-relaxed text-slateish-700">
                {pendingDecision.leave.reason}
              </p>
            </div>
            <Field label="Note" className="mt-4" hint="Optional, shown to the employee.">
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={500}
                placeholder="e.g. Approved; cover arranged with the team lead."
              />
            </Field>
          </>
        )}
      </Modal>
    </>
  );
}
