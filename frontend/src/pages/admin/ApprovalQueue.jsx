import { useCallback, useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import {
  Camera,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  MapPin,
  PartyPopper,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { attendanceApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Avatar,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  LoadingBlock,
  Modal,
  PageHeader,
  Pagination,
  ProgressBar,
  StatusPill,
  Textarea,
} from '../../components/ui';
import AuthImage from '../../components/ui/AuthImage';
import {
  STATUS_BADGE,
  STATUS_LABELS,
  VERIFICATION_BADGE,
  VERIFICATION_LABELS,
  formatDateKey,
  formatDistance,
  formatScore,
  formatTime,
} from '../../utils/format';

const PAGE_SIZE = 12;

export default function ApprovalQueue() {
  const { refreshBadges } = useOutletContext();
  const toast = useToast();

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [pending, setPending] = useState(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await attendanceApi.pending({ page, limit: PAGE_SIZE });
        if (cancelled) return;
        setRows(res.data);
        setMeta(res.meta);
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
  }, [page, reloadKey]);

  const decide = useCallback(async () => {
    const { record, decision } = pending;
    setSubmitting(true);
    // Drop the card straight away so a long queue doesn't feel sluggish; the
    // re-fetch below is what actually confirms the decision stuck.
    setRows((list) => list.filter((r) => r.id !== record.id));
    try {
      await attendanceApi.review(record.id, decision, note.trim());
      toast.success(
        decision === 'approve'
          ? `${record.employeeName}'s attendance was approved.`
          : `${record.employeeName}'s attendance was rejected.`
      );
      setPending(null);
      setNote('');
      refreshBadges();
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast.fromError(err);
      setReloadKey((k) => k + 1);
    } finally {
      setSubmitting(false);
    }
  }, [pending, note, toast, refreshBadges]);

  return (
    <>
      <PageHeader
        title="Pending Verification"
        subtitle="Punches whose workplace photo did not clearly match an approved reference. Compare the photos, then decide."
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

      {loading ? (
        <LoadingBlock label="Loading the review queue…" />
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={PartyPopper}
            title="Nothing waiting for review"
            message="Every punch has been verified automatically or decided by an administrator. The queue is clear."
            action={
              <Link to="/admin/attendance" className="btn-secondary">
                Browse all attendance
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {rows.map((r) => (
              <ReviewCard
                key={r.id}
                record={r}
                onDecide={(decision) => {
                  setPending({ record: r, decision });
                  setNote('');
                }}
              />
            ))}
          </div>
          {meta && (
            <div className="mt-4 rounded-2xl border border-slateish-200/70 bg-white">
              <Pagination
                page={meta.page}
                pages={meta.pages}
                total={meta.total}
                limit={meta.limit}
                onPage={setPage}
              />
            </div>
          )}
        </>
      )}

      <Modal
        open={Boolean(pending)}
        onClose={() => setPending(null)}
        title={
          pending?.decision === 'approve' ? 'Approve this punch' : 'Reject this punch'
        }
        subtitle={
          pending
            ? `${pending.record.employeeName} · ${formatDateKey(pending.record.date)}`
            : ''
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setPending(null)} disabled={submitting}>
              Cancel
            </Button>
            <Button
              variant={pending?.decision === 'approve' ? 'success' : 'danger'}
              loading={submitting}
              onClick={decide}
            >
              {pending?.decision === 'approve' ? 'Approve' : 'Reject'}
            </Button>
          </>
        }
      >
        <Alert variant={pending?.decision === 'approve' ? 'success' : 'danger'}>
          {pending?.decision === 'approve'
            ? 'The record will be marked verified and will count towards attendance.'
            : 'The day will be marked absent. The photos and location stay on file so the decision remains auditable.'}
        </Alert>
        <Field
          label="Note"
          className="mt-4"
          hint="Optional. Whoever reads the audit log later will only have this to go on."
        >
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="e.g. Office was rearranged; confirmed with the floor manager."
          />
        </Field>
      </Modal>
    </>
  );
}

function ReviewCard({ record, onDecide }) {
  // Show the punch that actually failed its background check — with both
  // punches present, the clock-in may well be the verified one.
  const flagged = [record.clockIn, record.clockOut].find((p) =>
    ['pending_review', 'failed'].includes(p?.background?.status)
  );
  const punch = flagged || record.clockIn || record.clockOut;
  const bg = punch?.background;
  const loc = punch?.location || {};
  const hasCoords = Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude);

  return (
    <Card className="flex flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-slateish-200/70 px-5 py-4">
        <Avatar name={record.employeeName} size={40} />
        <div className="min-w-0 flex-1">
          <Link
            to={`/admin/attendance/${record.id}`}
            className="block truncate text-[0.95rem] font-semibold text-navy-900 hover:text-accent"
          >
            {record.employeeName}
          </Link>
          <p className="truncate text-[0.76rem] text-slateish-500">
            {record.employeeId}
            {record.department ? ` · ${record.department}` : ''} ·{' '}
            {formatDateKey(record.date, { withDay: true })}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          <StatusPill badgeClass={STATUS_BADGE[record.status]}>
            {STATUS_LABELS[record.status] || record.status}
          </StatusPill>
          <StatusPill badgeClass={VERIFICATION_BADGE[record.verificationStatus]}>
            {VERIFICATION_LABELS[record.verificationStatus] || record.verificationStatus}
          </StatusPill>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 p-5">
        <figure>
          <figcaption className="mb-1.5 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <Camera size={12} />
            Selfie
          </figcaption>
          <AuthImage
            src={punch?.selfieUrl}
            alt={`${record.employeeName} selfie`}
            className="aspect-[3/4] w-full rounded-xl object-cover"
          />
        </figure>
        <figure>
          <figcaption className="mb-1.5 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <ImageIcon size={12} />
            Workplace submitted
          </figcaption>
          <AuthImage
            src={bg?.imageUrl}
            alt="Submitted workplace photo"
            className="aspect-[3/4] w-full rounded-xl object-cover"
          />
        </figure>
      </div>

      <div className="flex-1 space-y-3 px-5 pb-5">
        {bg?.score != null && (
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <span className="text-[0.78rem] font-semibold text-slateish-600">
                Similarity to approved reference
              </span>
              <span className="text-[0.85rem] font-bold tnum text-navy-900">
                {formatScore(bg.score)}
                {bg.threshold != null && (
                  <span className="ml-1 font-medium text-slateish-500">
                    / {formatScore(bg.threshold)} needed
                  </span>
                )}
              </span>
            </div>
            <ProgressBar value={bg.score * 100} tone="warning" />
          </div>
        )}

        {bg?.detail && <Alert variant="warning">{bg.detail}</Alert>}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[0.8rem] text-slateish-600">
          <span className="inline-flex items-center gap-1.5">
            <MapPin size={13} className="text-slateish-400" />
            <span className="font-semibold tnum text-navy-900">
              {formatDistance(loc.distanceMeters)}
            </span>
            from office
            {loc.geofenceRadiusMeters != null && (
              <span className="text-slateish-400">
                (fence {formatDistance(loc.geofenceRadiusMeters)})
              </span>
            )}
          </span>
          {punch?.time && (
            <span className="tnum">
              {punch === record.clockOut ? 'Clock out' : 'Clock in'} at{' '}
              <span className="font-semibold text-navy-900">{formatTime(punch.time)}</span>
            </span>
          )}
          {hasCoords && (
            <a
              href={`https://www.google.com/maps?q=${loc.latitude},${loc.longitude}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-accent hover:text-accent-dark"
            >
              Map
              <ExternalLink size={12} />
            </a>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-t border-slateish-200/70 px-5 py-4">
        <Button
          variant="success"
          icon={CheckCircle2}
          className="flex-1"
          onClick={() => onDecide('approve')}
        >
          Approve
        </Button>
        <Button
          variant="danger"
          icon={XCircle}
          className="flex-1"
          onClick={() => onDecide('reject')}
        >
          Reject
        </Button>
        <Link to={`/admin/attendance/${record.id}`} className="btn-secondary">
          Full detail
        </Link>
      </div>
    </Card>
  );
}
