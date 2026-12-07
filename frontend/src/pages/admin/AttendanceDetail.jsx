import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  LogIn,
  LogOut,
  MapPin,
  MonitorSmartphone,
  ScanLine,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { attendanceApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Button,
  Card,
  CardHeader,
  DetailRow,
  ErrorState,
  Field,
  LoadingBlock,
  Modal,
  PageHeader,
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
  formatDateTime,
  formatDistance,
  formatMinutes,
  formatScore,
  formatTime,
} from '../../utils/format';

const BACKGROUND_BADGE = {
  verified: 'badge-success',
  pending_review: 'badge-warning',
  failed: 'badge-danger',
  skipped: 'badge-neutral',
};

const BACKGROUND_LABELS = {
  verified: 'Background matched',
  pending_review: 'Needs review',
  failed: 'No match',
  skipped: 'Not enforced',
};

export default function AttendanceDetail() {
  const { id } = useParams();
  const toast = useToast();

  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [decision, setDecision] = useState(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await attendanceApi.get(id);
        if (!cancelled) setRecord(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setRecord(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  const submitReview = useCallback(async () => {
    setSubmitting(true);
    try {
      await attendanceApi.review(id, decision, note.trim());
      toast.success(
        decision === 'approve'
          ? 'Attendance approved and marked verified.'
          : 'Attendance rejected and marked absent.'
      );
      setDecision(null);
      setNote('');
      // Re-fetch rather than trusting the review response: that payload has no
      // populated office, shift or matched reference.
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast.fromError(err);
    } finally {
      setSubmitting(false);
    }
  }, [id, decision, note, toast]);

  const backLink = (
    <Link to="/admin/attendance" className="btn-secondary">
      <ArrowLeft size={16} />
      Back to attendance
    </Link>
  );

  if (loading) {
    return (
      <>
        <PageHeader title="Attendance record" actions={backLink} />
        <LoadingBlock label="Loading the record…" />
      </>
    );
  }

  if (error) {
    return (
      <>
        <PageHeader title="Attendance record" actions={backLink} />
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      </>
    );
  }

  const needsDecision = ['pending_review', 'failed'].includes(record.verificationStatus);

  return (
    <>
      <PageHeader
        breadcrumb="Attendance"
        title={record.employeeName}
        subtitle={`${record.employeeId} · ${formatDateKey(record.date, { withDay: true })}`}
        actions={backLink}
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <StatusPill badgeClass={STATUS_BADGE[record.status]}>
          {STATUS_LABELS[record.status] || record.status}
        </StatusPill>
        <StatusPill badgeClass={VERIFICATION_BADGE[record.verificationStatus]}>
          {VERIFICATION_LABELS[record.verificationStatus] || record.verificationStatus}
        </StatusPill>
        {record.isManual && (
          <StatusPill badgeClass="badge-neutral">Manual entry — admin attested</StatusPill>
        )}
        {record.isTestRecord && (
          <StatusPill badgeClass="badge-warning">
            Test record — location check skipped
          </StatusPill>
        )}
      </div>

      {/* A bypassed record looks like any other until you read the location
          figures, so say it plainly before the admin scrolls. */}
      {record.isTestRecord && (
        <div className="mb-5">
          <Alert variant="warning" title="This is not evidence of attendance">
            It was recorded with the development location bypass active, so the employee
            was not confirmed to be at the workplace. The measured distance is shown below
            as recorded. Reject it unless you can verify attendance another way.
          </Alert>
        </div>
      )}

      {needsDecision && (
        <Card className="mb-5 p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-[0.95rem] font-semibold text-navy-900">
                This punch is waiting on your decision
              </p>
              <p className="mt-1 text-sm text-slateish-500 text-balance">
                Approving marks the record verified. Rejecting marks the day absent — the
                photos and location stay on file so the decision remains auditable.
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                variant="success"
                icon={CheckCircle2}
                onClick={() => {
                  setDecision('approve');
                  setNote('');
                }}
              >
                Approve
              </Button>
              <Button
                variant="danger"
                icon={XCircle}
                onClick={() => {
                  setDecision('reject');
                  setNote('');
                }}
              >
                Reject
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-1">
          <CardHeader title="Record" icon={ShieldCheck} />
          <div className="px-5 py-2">
            <DetailRow label="Employee">{record.employeeName}</DetailRow>
            <DetailRow label="Employee ID" mono>
              {record.employeeId}
            </DetailRow>
            <DetailRow label="Department">{record.department || '—'}</DetailRow>
            <DetailRow label="Date">{formatDateKey(record.date, { withDay: true })}</DetailRow>
            <DetailRow label="Working hours">{record.workingHoursLabel}</DetailRow>
            <DetailRow label="Late by">
              {record.lateByMinutes > 0 ? formatMinutes(record.lateByMinutes) : 'On time'}
            </DetailRow>
            {record.office && (
              <>
                <DetailRow label="Office">{record.office.name}</DetailRow>
                <DetailRow label="Geofence">
                  {formatDistance(record.office.geofenceRadiusMeters)}
                </DetailRow>
              </>
            )}
            {record.shift && (
              <DetailRow label="Shift">
                {record.shift.name} ({record.shift.startTime}–{record.shift.endTime})
              </DetailRow>
            )}
            {record.notes && <DetailRow label="Notes">{record.notes}</DetailRow>}
            {record.reviewedBy && (
              <DetailRow label="Reviewed by">{record.reviewedBy.name}</DetailRow>
            )}
            {record.reviewedAt && (
              <DetailRow label="Reviewed at">{formatDateTime(record.reviewedAt)}</DetailRow>
            )}
            {record.reviewNote && <DetailRow label="Review note">{record.reviewNote}</DetailRow>}
            <DetailRow label="Created">{formatDateTime(record.createdAt)}</DetailRow>
          </div>
        </Card>

        <div className="grid grid-cols-1 gap-5 xl:col-span-2 lg:grid-cols-2">
          <PunchCard
            title="Clock in"
            icon={LogIn}
            punch={record.clockIn}
            employeeName={record.employeeName}
          />
          <PunchCard
            title="Clock out"
            icon={LogOut}
            punch={record.clockOut}
            employeeName={record.employeeName}
          />
        </div>
      </div>

      <Modal
        open={Boolean(decision)}
        onClose={() => setDecision(null)}
        title={decision === 'approve' ? 'Approve this attendance' : 'Reject this attendance'}
        subtitle={
          decision === 'approve'
            ? 'The record will be marked verified and counted towards attendance.'
            : 'The day will be marked absent. The record and its photos are kept.'
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setDecision(null)} disabled={submitting}>
              Cancel
            </Button>
            <Button
              variant={decision === 'approve' ? 'success' : 'danger'}
              loading={submitting}
              onClick={submitReview}
            >
              {decision === 'approve' ? 'Approve record' : 'Reject record'}
            </Button>
          </>
        }
      >
        <Field
          label="Note"
          hint="Optional, but a short reason makes the audit trail far easier to read later."
        >
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder={
              decision === 'approve'
                ? 'e.g. Reception was redecorated last week; employee confirmed on site.'
                : 'e.g. Selfie does not match the registered employee.'
            }
          />
        </Field>
      </Modal>
    </>
  );
}

function PunchCard({ title, icon, punch, employeeName }) {
  if (!punch) {
    return (
      <Card>
        <CardHeader title={title} icon={icon} />
        <div className="px-5 py-10 text-center">
          <p className="text-sm font-medium text-slateish-500">Not recorded</p>
        </div>
      </Card>
    );
  }

  const loc = punch.location || {};
  const bg = punch.background;
  const device = punch.device || {};
  const hasCoords = Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude);

  return (
    <Card>
      <CardHeader
        title={title}
        subtitle={formatDateTime(punch.time)}
        icon={icon}
        action={
          <StatusPill badgeClass={punch.source === 'manual' ? 'badge-neutral' : 'badge-info'}>
            {punch.source === 'manual' ? 'Manual' : 'QR scan'}
          </StatusPill>
        }
      />

      <div className="grid grid-cols-2 gap-3 p-5">
        <figure>
          <figcaption className="mb-1.5 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <Camera size={12} />
            Selfie
          </figcaption>
          <AuthImage
            src={punch.selfieUrl}
            alt={`${employeeName} selfie at ${title.toLowerCase()}`}
            className="aspect-[3/4] w-full rounded-xl object-cover"
          />
        </figure>
        <figure>
          <figcaption className="mb-1.5 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <ImageIcon size={12} />
            Workplace
          </figcaption>
          <AuthImage
            src={bg?.imageUrl}
            alt={`Workplace photo at ${title.toLowerCase()}`}
            className="aspect-[3/4] w-full rounded-xl object-cover"
          />
        </figure>
      </div>

      <div className="border-t border-slateish-200/70 px-5 py-2">
        <p className="mb-1 mt-2 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
          <MapPin size={12} />
          Location
        </p>
        <DetailRow label="Time">{formatTime(punch.time)}</DetailRow>
        {hasCoords && (
          <DetailRow label="Coordinates" mono>
            {loc.latitude.toFixed(6)}, {loc.longitude.toFixed(6)}
          </DetailRow>
        )}
        <DetailRow label="Distance from office">
          {formatDistance(loc.distanceMeters)}
          {loc.geofenceRadiusMeters != null && (
            <span className="ml-1 font-normal text-slateish-500">
              of {formatDistance(loc.geofenceRadiusMeters)}
            </span>
          )}
        </DetailRow>
        <DetailRow label="Inside geofence">
          <StatusPill badgeClass={loc.withinGeofence ? 'badge-success' : 'badge-danger'}>
            {loc.withinGeofence ? 'Yes' : 'No'}
          </StatusPill>
        </DetailRow>
        {loc.accuracyMeters != null && (
          <DetailRow label="GPS accuracy">{formatDistance(loc.accuracyMeters)}</DetailRow>
        )}
        {loc.capturedAt && (
          <DetailRow label="Fix captured">{formatDateTime(loc.capturedAt)}</DetailRow>
        )}
        {hasCoords && (
          <div className="py-3">
            <a
              href={`https://www.google.com/maps?q=${loc.latitude},${loc.longitude}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary btn-sm"
            >
              <ExternalLink size={14} />
              Open in Google Maps
            </a>
          </div>
        )}
      </div>

      {bg && (
        <div className="border-t border-slateish-200/70 px-5 py-2">
          <p className="mb-1 mt-2 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <ShieldCheck size={12} />
            Workplace verification
          </p>
          <DetailRow label="Result">
            <StatusPill badgeClass={BACKGROUND_BADGE[bg.status] || 'badge-neutral'}>
              {BACKGROUND_LABELS[bg.status] || bg.status}
            </StatusPill>
          </DetailRow>
          {bg.score != null && (
            <>
              <DetailRow label="Similarity">{formatScore(bg.score)}</DetailRow>
              <div className="py-2.5">
                <ProgressBar
                  value={bg.score * 100}
                  tone={bg.status === 'verified' ? 'success' : 'warning'}
                  showLabel
                />
              </div>
            </>
          )}
          {bg.threshold != null && (
            <DetailRow label="Pass threshold">{formatScore(bg.threshold)}</DetailRow>
          )}
          {bg.reference && (
            <DetailRow label="Matched reference">
              {bg.reference.name || String(bg.reference)}
            </DetailRow>
          )}
          {bg.metrics?.phash != null && (
            <DetailRow label="Perceptual hash">{formatScore(bg.metrics.phash)}</DetailRow>
          )}
          {bg.metrics?.histogram != null && (
            <DetailRow label="Colour histogram">{formatScore(bg.metrics.histogram)}</DetailRow>
          )}
          {bg.metrics?.structure != null && (
            <DetailRow label="Structure">{formatScore(bg.metrics.structure)}</DetailRow>
          )}
          {bg.detail && (
            <div className="py-3">
              <Alert
                variant={
                  bg.status === 'verified'
                    ? 'success'
                    : bg.status === 'failed'
                    ? 'danger'
                    : 'warning'
                }
              >
                {bg.detail}
              </Alert>
            </div>
          )}
        </div>
      )}

      <div className="border-t border-slateish-200/70 px-5 py-2 pb-4">
        <p className="mb-1 mt-2 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
          <MonitorSmartphone size={12} />
          Device &amp; audit
        </p>
        {punch.qrCodeHandle && (
          <DetailRow label="QR code" mono>
            <span className="inline-flex items-center gap-1.5">
              <ScanLine size={12} />
              {punch.qrCodeHandle}
            </span>
          </DetailRow>
        )}
        <DetailRow label="IP address" mono>
          {device.ip || '—'}
        </DetailRow>
        {device.platform && <DetailRow label="Platform">{device.platform}</DetailRow>}
        {device.fingerprint && (
          <DetailRow label="Device fingerprint" mono>
            {device.fingerprint}
          </DetailRow>
        )}
        {device.userAgent && (
          <div className="border-b border-slateish-100 py-2.5 last:border-b-0">
            <p className="text-[0.78rem] font-medium text-slateish-500">User agent</p>
            <p className="mt-1 break-all font-mono text-[0.72rem] text-navy-900">
              {device.userAgent}
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}
