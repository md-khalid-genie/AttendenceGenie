import { useCallback, useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { CheckCircle2, ClipboardCheck, RefreshCw, XCircle } from 'lucide-react';
import { correctionApi } from '../../services/api';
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
import { formatDateKey, formatDateTime, formatTime, timeAgo } from '../../utils/format';

const STATUS_BADGE = {
  pending: 'badge-warning',
  approved: 'badge-success',
  rejected: 'badge-danger',
};

const STATUS_LABEL = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };

const PAGE_SIZE = 25;

export default function CorrectionsAdmin() {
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
        const res = await correctionApi.list({ status: tab, page, limit: PAGE_SIZE });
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

  // Tab counts for the two tabs that aren't open, fetched with limit 1 so the
  // badge is accurate without pulling the rows.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const others = ['pending', 'approved', 'rejected'].filter((s) => s !== tab);
      const results = await Promise.all(
        others.map((status) =>
          correctionApi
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
    const { correction, status } = pendingDecision;
    setSubmitting(true);
    try {
      // The review response is { correction, attendance } — the attendance half
      // is what the approval wrote onto that day.
      const res = await correctionApi.review(correction._id, status, note.trim());
      toast.success(
        status === 'approved'
          ? res.data.attendance
            ? `Correction applied to ${correction.employeeName}'s ${formatDateKey(
                correction.date
              )}.`
            : 'Correction approved.'
          : 'Correction rejected.'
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
        title="Correction Requests"
        subtitle="Employees asking for a clock-in or clock-out time to be fixed. Approving writes the time onto that day's attendance."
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
            icon={ClipboardCheck}
            title={
              tab === 'pending'
                ? 'No correction requests waiting'
                : `No ${STATUS_LABEL[tab].toLowerCase()} requests`
            }
            message={
              tab === 'pending'
                ? 'When an employee asks for a time to be fixed, it appears here for your decision.'
                : 'Switch tabs to see requests in another state.'
            }
          />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Date requested</th>
                  <th>Requested clock in</th>
                  <th>Requested clock out</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Submitted</th>
                  {tab === 'pending' && <th aria-label="Decision" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c._id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <Avatar name={c.employeeName} size={34} />
                        <div className="min-w-0">
                          <p className="truncate text-[0.85rem] font-semibold text-navy-900">
                            {c.employeeName}
                          </p>
                          <p className="truncate text-[0.74rem] tnum text-slateish-500">
                            {c.employeeId}
                            {c.employee?.department ? ` · ${c.employee.department}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap tnum">
                      {formatDateKey(c.date, { withDay: true })}
                    </td>
                    <td className="whitespace-nowrap tnum">
                      {c.requestedClockIn ? formatTime(c.requestedClockIn) : '—'}
                    </td>
                    <td className="whitespace-nowrap tnum">
                      {c.requestedClockOut ? formatTime(c.requestedClockOut) : '—'}
                    </td>
                    <td className="max-w-[18rem]">
                      <p className="text-[0.82rem] leading-snug text-slateish-600">
                        {c.reason}
                      </p>
                      {c.reviewNote && (
                        <p className="mt-1 text-[0.74rem] italic text-slateish-500">
                          Review note: {c.reviewNote}
                        </p>
                      )}
                    </td>
                    <td>
                      <StatusPill badgeClass={STATUS_BADGE[c.status]}>
                        {STATUS_LABEL[c.status] || c.status}
                      </StatusPill>
                      {c.reviewedBy?.name && (
                        <p className="mt-1 text-[0.72rem] text-slateish-500">
                          by {c.reviewedBy.name}
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      <p className="text-[0.8rem] text-slateish-600">{timeAgo(c.createdAt)}</p>
                      <p className="text-[0.72rem] tnum text-slateish-400">
                        {formatDateTime(c.createdAt)}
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
                              setPendingDecision({ correction: c, status: 'approved' });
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
                              setPendingDecision({ correction: c, status: 'rejected' });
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
            ? 'Approve this correction'
            : 'Reject this correction'
        }
        subtitle={
          pendingDecision
            ? `${pendingDecision.correction.employeeName} · ${formatDateKey(
                pendingDecision.correction.date
              )}`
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
              {pendingDecision?.status === 'approved' ? 'Approve' : 'Reject'}
            </Button>
          </>
        }
      >
        <Alert variant={pendingDecision?.status === 'approved' ? 'warning' : 'danger'}>
          {pendingDecision?.status === 'approved'
            ? 'Approving writes the requested times onto that day as an admin-attested entry, creating the record if there was none. The day will be marked verified.'
            : 'The request is closed and that day is left exactly as it is.'}
        </Alert>
        {pendingDecision && (
          <div className="mt-4 rounded-xl bg-slateish-50 p-3 text-[0.82rem] text-slateish-700">
            <p className="font-semibold text-navy-900">Employee&apos;s reason</p>
            <p className="mt-1 leading-relaxed">{pendingDecision.correction.reason}</p>
          </div>
        )}
        <Field label="Note" className="mt-4" hint="Optional, shown to the employee.">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="e.g. Confirmed with the floor supervisor."
          />
        </Field>
      </Modal>
    </>
  );
}
