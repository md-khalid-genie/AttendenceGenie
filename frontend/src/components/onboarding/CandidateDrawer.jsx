import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  CalendarClock,
  Check,
  Download,
  ExternalLink,
  FileText,
  Mail,
  MapPin,
  Phone,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import api, { onboardingApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingBlock,
  Modal,
  ProgressBar,
  Select,
  StatusPill,
  Textarea,
  Toggle,
} from '../ui';
import AuthImage from '../ui/AuthImage';
import {
  CHECK_STATUS_BADGE,
  CHECK_STATUS_LABELS,
  CHECK_TYPE_LABELS,
  CHECK_VERDICT_BADGE,
  CHECK_VERDICT_LABELS,
  DOC_STATUS_BADGE,
  DOC_STATUS_LABELS,
  DOC_TYPE_LABELS,
  ONBOARDING_STAGE_LABELS,
  ONBOARDING_STATUS_BADGE,
  ONBOARDING_STATUS_LABELS,
  TASK_LABELS,
  TASK_STATUS_BADGE,
  TASK_STATUS_LABELS,
  formatBytes,
  formatDateKey,
  formatDateTime,
  todayKey,
} from '../../utils/format';

const STAGE_ORDER = ['documents', 'background', 'orientation', 'completed'];

/**
 * One candidate's whole file, as three sections that mirror the three tabs.
 *
 * Everything here is a review action: a decision by a named admin, recorded
 * with a timestamp. The drawer refetches after each one rather than patching
 * its own state, because the rollups (which documents are still missing,
 * whether the background set is clear, whether the stage can advance) are
 * computed server side and must not be guessed at here — a drawer that says
 * "ready to hire" when the API would refuse is worse than a reload.
 */
export default function CandidateDrawer({ candidateId, offices, shifts, onClose, onChanged }) {
  const toast = useToast();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [section, setSection] = useState('documents');
  const [convertOpen, setConvertOpen] = useState(false);
  const [deleteDoc, setDeleteDoc] = useState(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError('');
      try {
        const res = await onboardingApi.get(candidateId);
        setData(res.data);
        setSection(res.data.stage === 'completed' ? 'orientation' : res.data.stage);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    },
    [candidateId]
  );

  useEffect(() => {
    load();
  }, [load]);

  /** Refresh this drawer and tell the list behind it to refresh too. */
  const refresh = useCallback(
    async (message) => {
      await load(true);
      onChanged?.();
      if (message) toast.success(message);
    },
    [load, onChanged, toast]
  );

  const run = useCallback(
    async (key, fn, message) => {
      setBusy(key);
      try {
        await fn();
        await refresh(message);
      } catch (err) {
        // A blocked stage change comes back with the specific reasons; show
        // them rather than the generic headline.
        const reasons = err.details?.blockers;
        toast.error(
          Array.isArray(reasons) && reasons.length
            ? `${err.message} ${reasons.join('. ')}.`
            : err.message
        );
      } finally {
        setBusy('');
      }
    },
    [refresh, toast]
  );

  const nextStage = useMemo(() => {
    if (!data) return null;
    const i = STAGE_ORDER.indexOf(data.stage);
    return i >= 0 && i < STAGE_ORDER.length - 1 ? STAGE_ORDER[i + 1] : null;
  }, [data]);

  const prevStage = useMemo(() => {
    if (!data) return null;
    const i = STAGE_ORDER.indexOf(data.stage);
    return i > 0 ? STAGE_ORDER[i - 1] : null;
  }, [data]);

  const title = data?.name || 'Candidate';

  return (
    <>
      <Modal
        open
        onClose={onClose}
        size="xl"
        title={title}
        subtitle={
          data
            ? `${data.designation || data.department} · ${
                ONBOARDING_STAGE_LABELS[data.stage]
              }`
            : 'Loading…'
        }
      >
        {loading ? (
          <LoadingBlock label="Loading candidate file…" />
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : (
          <div className="space-y-5">
            <IdentityBlock data={data} />

            {data.employee && (
              <Alert variant="success" title="Hired" icon={BadgeCheck}>
                This candidate is now employee{' '}
                <span className="font-semibold">{data.employee.employeeId}</span>. The
                onboarding record is kept as the hiring evidence trail and is read-only.
              </Alert>
            )}

            {!data.employee && data.blockers.length > 0 && (
              <Alert
                variant="warning"
                title={`Outstanding in the ${ONBOARDING_STAGE_LABELS[data.stage]} phase`}
                icon={AlertTriangle}
              >
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {data.blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </Alert>
            )}

            <PhaseNav data={data} active={section} onChange={setSection} />

            {section === 'documents' && (
              <DocumentsSection
                data={data}
                busy={busy}
                run={run}
                onDelete={setDeleteDoc}
                readOnly={Boolean(data.employee)}
              />
            )}
            {section === 'background' && (
              <ChecksSection
                data={data}
                busy={busy}
                run={run}
                readOnly={Boolean(data.employee)}
              />
            )}
            {section === 'orientation' && (
              <OrientationSection
                data={data}
                busy={busy}
                run={run}
                readOnly={Boolean(data.employee)}
              />
            )}

            {!data.employee && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slateish-200 pt-4">
                <div className="flex flex-wrap gap-2">
                  {prevStage && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={Undo2}
                      loading={busy === 'stage-back'}
                      onClick={() =>
                        run(
                          'stage-back',
                          () => onboardingApi.setStage(data.id, { stage: prevStage }),
                          `Moved back to ${ONBOARDING_STAGE_LABELS[prevStage]}.`
                        )
                      }
                    >
                      Back to {ONBOARDING_STAGE_LABELS[prevStage]}
                    </Button>
                  )}
                  {nextStage && (
                    <Button
                      size="sm"
                      iconRight={ArrowRight}
                      loading={busy === 'stage-next'}
                      onClick={() =>
                        run(
                          'stage-next',
                          () => onboardingApi.setStage(data.id, { stage: nextStage }),
                          `Advanced to ${ONBOARDING_STAGE_LABELS[nextStage]}.`
                        )
                      }
                    >
                      Advance to {ONBOARDING_STAGE_LABELS[nextStage]}
                    </Button>
                  )}
                </div>
                <Button
                  variant="success"
                  size="sm"
                  icon={UserPlus}
                  onClick={() => setConvertOpen(true)}
                >
                  Convert to employee
                </Button>
              </div>
            )}
          </div>
        )}
      </Modal>

      {convertOpen && data && (
        <ConvertDialog
          candidate={data}
          offices={offices}
          shifts={shifts}
          onClose={() => setConvertOpen(false)}
          onDone={async () => {
            setConvertOpen(false);
            await refresh();
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleteDoc)}
        onClose={() => setDeleteDoc(null)}
        onConfirm={async () => {
          const target = deleteDoc;
          setDeleteDoc(null);
          await run(
            'doc-delete',
            () => onboardingApi.removeDocument(target.id),
            'Document removed.'
          );
        }}
        title="Delete this document?"
        confirmLabel="Delete"
        message={
          deleteDoc
            ? `The stored ${
                DOC_TYPE_LABELS[deleteDoc.docType] || deleteDoc.docType
              } file will be deleted from storage. This cannot be undone.`
            : ''
        }
      />
    </>
  );
}

/* ── header blocks ──────────────────────────────────────────────────────── */

function IdentityBlock({ data }) {
  return (
    <div className="rounded-xl border border-slateish-200 bg-slateish-50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill badgeClass={ONBOARDING_STATUS_BADGE[data.status]}>
              {ONBOARDING_STATUS_LABELS[data.status]}
            </StatusPill>
            <Badge variant="neutral">{ONBOARDING_STAGE_LABELS[data.stage]}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.82rem] text-slateish-600">
            <span className="inline-flex items-center gap-1.5">
              <Mail size={13} className="text-slateish-400" />
              {data.email}
            </span>
            {data.mobile && (
              <span className="inline-flex items-center gap-1.5">
                <Phone size={13} className="text-slateish-400" />
                {data.mobile}
              </span>
            )}
            {data.officeLocation && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin size={13} className="text-slateish-400" />
                {data.officeLocation.name}
              </span>
            )}
          </div>
        </div>
        <dl className="grid shrink-0 grid-cols-2 gap-x-5 gap-y-1 text-right">
          <dt className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
            Orientation
          </dt>
          <dd className="text-[0.8rem] font-semibold tnum text-navy-900">
            {data.orientationDate ? formatDateKey(data.orientationDate) : '—'}
          </dd>
          <dt className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
            Joining
          </dt>
          <dd className="text-[0.8rem] font-semibold tnum text-navy-900">
            {data.joiningDate ? formatDateKey(data.joiningDate) : '—'}
          </dd>
        </dl>
      </div>
      {data.notes && (
        <p className="mt-3 border-t border-slateish-200 pt-3 text-[0.82rem] leading-relaxed text-slateish-600">
          {data.notes}
        </p>
      )}
    </div>
  );
}

/** Section switcher inside the drawer, with each phase's own progress. */
function PhaseNav({ data, active, onChange }) {
  const phases = [
    {
      key: 'documents',
      label: 'Documents',
      icon: FileText,
      done: data.documents.complete,
      detail: `${data.documents.verified}/${data.documents.total || 0} verified`,
    },
    {
      key: 'background',
      label: 'Background',
      icon: ShieldCheck,
      done: data.background.complete,
      detail: CHECK_VERDICT_LABELS[data.background.verdict] || data.background.verdict,
    },
    {
      key: 'orientation',
      label: 'Orientation',
      icon: CalendarClock,
      done: data.orientation.complete,
      detail: `${data.orientation.progress}% done`,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {phases.map((p) => {
        const isActive = p.key === active;
        return (
          <button
            key={p.key}
            type="button"
            onClick={() => onChange(p.key)}
            className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition ${
              isActive
                ? 'border-navy-700 bg-navy-50 shadow-sm'
                : 'border-slateish-200 bg-white hover:border-slateish-300'
            }`}
          >
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                p.done ? 'bg-success-soft text-success-dark' : 'bg-slateish-100 text-slateish-500'
              }`}
            >
              {p.done ? <Check size={17} /> : <p.icon size={16} />}
            </span>
            <span className="min-w-0">
              <span className="block text-[0.85rem] font-semibold text-navy-900">{p.label}</span>
              <span className="block truncate text-[0.72rem] text-slateish-500">{p.detail}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ── documents ──────────────────────────────────────────────────────────── */

function DocumentsSection({ data, busy, run, onDelete, readOnly }) {
  const [reviewing, setReviewing] = useState(null);

  return (
    <div className="space-y-4">
      {data.documents.missingRequired.length > 0 && (
        <div className="rounded-xl border border-slateish-200 p-3.5">
          <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            Still required
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {data.documents.missingRequired.map((t) => (
              <Badge key={t} variant="warning">
                {DOC_TYPE_LABELS[t] || t}
              </Badge>
            ))}
          </div>
          <p className="hint mt-2">
            A document counts as present only once it has been verified — an uploaded but
            rejected file is still a missing document.
          </p>
        </div>
      )}

      {!readOnly && <UploadRow candidateId={data.id} busy={busy} run={run} />}

      {data.documentList.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No documents uploaded yet"
          message="Upload the candidate's paperwork above to start the verification trail."
        />
      ) : (
        <ul className="space-y-2.5">
          {data.documentList.map((doc) => (
            <DocumentRow
              key={doc._id}
              doc={doc}
              busy={busy}
              run={run}
              readOnly={readOnly}
              onDelete={onDelete}
              onReview={setReviewing}
            />
          ))}
        </ul>
      )}

      {reviewing && (
        <ReviewDialog
          doc={reviewing}
          busy={busy}
          run={run}
          onClose={() => setReviewing(null)}
        />
      )}
    </div>
  );
}

function UploadRow({ candidateId, busy, run }) {
  const fileRef = useRef(null);
  const [docType, setDocType] = useState('aadhaar');
  const [label, setLabel] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [file, setFile] = useState(null);

  const submit = () =>
    run(
      'upload',
      async () => {
        await onboardingApi.uploadDocument(candidateId, { file, docType, label, expiresOn });
        setFile(null);
        setLabel('');
        setExpiresOn('');
        if (fileRef.current) fileRef.current.value = '';
      },
      'Document uploaded and queued for review.'
    );

  return (
    <div className="rounded-xl border border-dashed border-slateish-300 bg-slateish-50/60 p-3.5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Document type">
          <Select value={docType} onChange={(e) => setDocType(e.target.value)}>
            {Object.entries(DOC_TYPE_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Label" hint="Optional, e.g. 'B.Com final year'">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Expires on" hint="For passports and clearances.">
          <Input
            type="date"
            value={expiresOn}
            min={todayKey()}
            onChange={(e) => setExpiresOn(e.target.value)}
          />
        </Field>
        <Field label="File" hint="PDF, JPEG, PNG or WebP.">
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
            className="input h-auto py-2 text-[0.8rem] file:mr-3 file:rounded-lg file:border-0
                       file:bg-navy-100 file:px-3 file:py-1.5 file:text-[0.78rem]
                       file:font-semibold file:text-navy-700"
          />
        </Field>
      </div>
      <div className="mt-3 flex justify-end">
        <Button
          size="sm"
          icon={Upload}
          disabled={!file}
          loading={busy === 'upload'}
          onClick={submit}
        >
          Upload document
        </Button>
      </div>
    </div>
  );
}

function DocumentRow({ doc, busy, run, readOnly, onDelete, onReview }) {
  const isImage = doc.mime?.startsWith('image/');
  const expired = doc.expiresOn && doc.expiresOn < todayKey();

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-slateish-200 p-3 sm:flex-row sm:items-start">
      <div className="h-20 w-20 shrink-0 overflow-hidden rounded-lg bg-slateish-100">
        {isImage ? (
          <AuthImage
            src={doc.fileUrl}
            alt={DOC_TYPE_LABELS[doc.docType] || doc.docType}
            className="h-20 w-20 object-cover"
          />
        ) : (
          <div className="flex h-20 w-20 flex-col items-center justify-center gap-1 text-slateish-400">
            <FileText size={22} />
            <span className="text-[0.62rem] font-bold uppercase tracking-wide">PDF</span>
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[0.88rem] font-semibold text-navy-900">
            {DOC_TYPE_LABELS[doc.docType] || doc.docType}
          </p>
          <StatusPill badgeClass={DOC_STATUS_BADGE[doc.status]}>
            {DOC_STATUS_LABELS[doc.status]}
          </StatusPill>
          {expired && <Badge variant="danger">Expired</Badge>}
        </div>
        {doc.label && <p className="mt-0.5 text-[0.8rem] text-slateish-600">{doc.label}</p>}
        <p className="mt-1 text-[0.74rem] text-slateish-500">
          {formatBytes(doc.sizeBytes)} · uploaded {formatDateTime(doc.createdAt)}
          {doc.expiresOn && ` · expires ${formatDateKey(doc.expiresOn)}`}
        </p>
        {doc.reviewNote && (
          <p className="mt-1.5 rounded-lg bg-slateish-50 px-2.5 py-1.5 text-[0.78rem] text-slateish-600">
            {doc.reviewNote}
          </p>
        )}
        {doc.reviewedAt && (
          <p className="mt-1 text-[0.72rem] text-slateish-400">
            Reviewed {formatDateTime(doc.reviewedAt)}
          </p>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <FileOpenButton doc={doc} isImage={isImage} />
        {!readOnly && (
          <>
            {doc.status !== 'verified' && (
              <Button
                variant="success"
                size="sm"
                icon={Check}
                loading={busy === `verify-${doc._id}`}
                onClick={() =>
                  run(
                    `verify-${doc._id}`,
                    () => onboardingApi.reviewDocument(doc._id, 'verified', ''),
                    `${DOC_TYPE_LABELS[doc.docType] || doc.docType} verified.`
                  )
                }
              >
                Verify
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              icon={X}
              onClick={() => onReview(doc)}
              aria-label="Reject or request resubmission"
            >
              Return
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={Trash2}
              onClick={() => onDelete({ id: doc._id, docType: doc.docType })}
              aria-label="Delete document"
            />
          </>
        )}
      </div>
    </li>
  );
}

/**
 * Fetch the stored bytes through the api client, which carries the bearer
 * token, then hand them to the browser.
 *
 * Images open in a tab; a PDF is downloaded rather than opened, because the
 * bytes are stored without re-encoding and a blob: URL would render them with
 * this origin's privileges.
 */
function FileOpenButton({ doc, isImage }) {
  const toast = useToast();
  const [working, setWorking] = useState(false);

  const open = async () => {
    setWorking(true);
    try {
      const path = doc.fileUrl.startsWith('/api/') ? doc.fileUrl.slice(4) : doc.fileUrl;
      const blob = await api.get(path, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);

      if (isImage) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = `${doc.docType}-${doc._id}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      // Long enough for the tab or download to take hold.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setWorking(false);
    }
  };

  return (
    <Button
      variant="secondary"
      size="sm"
      icon={isImage ? ExternalLink : Download}
      loading={working}
      onClick={open}
    >
      {isImage ? 'Open' : 'Download'}
    </Button>
  );
}

function ReviewDialog({ doc, busy, run, onClose }) {
  const [status, setStatus] = useState('resubmit');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const submit = async () => {
    if (!note.trim()) {
      setError('Say what is wrong with it — the candidate needs to know what to fix.');
      return;
    }
    await run(
      `return-${doc._id}`,
      () => onboardingApi.reviewDocument(doc._id, status, note.trim()),
      status === 'rejected' ? 'Document rejected.' : 'Resubmission requested.'
    );
    onClose();
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Return ${DOC_TYPE_LABELS[doc.docType] || doc.docType}`}
      subtitle="The reason is stored on the document and in the audit log."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy === `return-${doc._id}`} onClick={submit}>
            {status === 'rejected' ? 'Reject' : 'Request resubmission'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Decision">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="resubmit">Needs resubmission — ask for a better copy</option>
            <option value="rejected">Reject — this document is not acceptable</option>
          </Select>
        </Field>
        <Field label="Reason" required error={error}>
          <Textarea
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setError('');
            }}
            rows={3}
            placeholder="The photo is cut off at the bottom; the full card must be visible."
          />
        </Field>
      </div>
    </Modal>
  );
}

/* ── background checks ──────────────────────────────────────────────────── */

function ChecksSection({ data, busy, run, readOnly }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slateish-200 px-3.5 py-3">
        <div>
          <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            Overall verdict
          </p>
          <div className="mt-1">
            <StatusPill badgeClass={CHECK_VERDICT_BADGE[data.background.verdict]}>
              {CHECK_VERDICT_LABELS[data.background.verdict] || data.background.verdict}
            </StatusPill>
          </div>
        </div>
        <p className="text-[0.78rem] text-slateish-500">
          {data.background.outstanding} of {data.background.total} still open
        </p>
      </div>

      {data.checkList.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          title="No checks on file"
          message="The standard check set is created with the candidate. Use Reset checklist to restore it."
        />
      ) : (
        data.checkList.map((check) => (
          <CheckRow
            key={check._id}
            candidateId={data.id}
            check={check}
            busy={busy}
            run={run}
            readOnly={readOnly}
          />
        ))
      )}
    </div>
  );
}

function CheckRow({ candidateId, check, busy, run, readOnly }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    status: check.status,
    vendor: check.vendor || '',
    referenceNo: check.referenceNo || '',
    findings: check.findings || '',
  });

  const key = `check-${check.checkType}`;

  const save = () =>
    run(
      key,
      () => onboardingApi.setCheck(candidateId, check.checkType, form),
      `${CHECK_TYPE_LABELS[check.checkType]} check updated.`
    );

  /** A verdict and nothing else: the common case, one click. */
  const quickSet = (status) =>
    run(
      key,
      () => onboardingApi.setCheck(candidateId, check.checkType, { ...form, status }),
      `${CHECK_TYPE_LABELS[check.checkType]} check marked ${CHECK_STATUS_LABELS[status]}.`
    );

  return (
    <div className="rounded-xl border border-slateish-200">
      <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[0.88rem] font-semibold text-navy-900">
              {CHECK_TYPE_LABELS[check.checkType] || check.checkType}
            </p>
            <StatusPill badgeClass={CHECK_STATUS_BADGE[check.status]}>
              {CHECK_STATUS_LABELS[check.status]}
            </StatusPill>
          </div>
          <p className="mt-0.5 text-[0.74rem] text-slateish-500">
            {check.vendor ? `${check.vendor} · ` : ''}
            {check.referenceNo ? `ref ${check.referenceNo} · ` : ''}
            {check.completedAt
              ? `completed ${formatDateTime(check.completedAt)}`
              : check.initiatedAt
              ? `started ${formatDateTime(check.initiatedAt)}`
              : 'not started'}
          </p>
        </div>

        {!readOnly && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {check.status !== 'clear' && (
              <Button
                variant="success"
                size="sm"
                icon={Check}
                loading={busy === key}
                onClick={() => quickSet('clear')}
              >
                Clear
              </Button>
            )}
            {check.status !== 'flagged' && (
              <Button
                variant="secondary"
                size="sm"
                icon={AlertTriangle}
                onClick={() => {
                  setForm((f) => ({ ...f, status: 'flagged' }));
                  setOpen(true);
                }}
              >
                Flag
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setOpen((o) => !o)}>
              {open ? 'Close' : 'Details'}
            </Button>
          </div>
        )}
      </div>

      {check.findings && !open && (
        <p className="border-t border-slateish-100 bg-slateish-50 px-3.5 py-2 text-[0.78rem] text-slateish-600">
          {check.findings}
        </p>
      )}

      {open && !readOnly && (
        <div className="border-t border-slateish-200 bg-slateish-50/60 p-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Status">
              <Select
                value={form.status}
                onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
              >
                {Object.entries(CHECK_STATUS_LABELS).map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Agency / vendor">
              <Input
                value={form.vendor}
                onChange={(e) => setForm((f) => ({ ...f, vendor: e.target.value }))}
                placeholder="e.g. AuthBridge"
              />
            </Field>
            <Field label="Reference number">
              <Input
                value={form.referenceNo}
                onChange={(e) => setForm((f) => ({ ...f, referenceNo: e.target.value }))}
                placeholder="Vendor case id"
              />
            </Field>
            <Field label="Findings" className="sm:col-span-3">
              <Textarea
                value={form.findings}
                onChange={(e) => setForm((f) => ({ ...f, findings: e.target.value }))}
                rows={2}
                placeholder="What the check returned, and what it means for the hire."
              />
            </Field>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" loading={busy === key} onClick={save}>
              Save check
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── orientation ────────────────────────────────────────────────────────── */

function OrientationSection({ data, busy, run, readOnly }) {
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-slateish-200 px-3.5 py-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            Day-one checklist
          </p>
          <p className="text-[0.78rem] font-semibold tnum text-navy-900">
            {data.orientation.settled} / {data.orientation.total}
          </p>
        </div>
        <div className="mt-2">
          <ProgressBar
            value={data.orientation.progress}
            tone={data.orientation.complete ? 'success' : 'accent'}
            showLabel
          />
        </div>
      </div>

      {data.taskList.length === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="No orientation tasks"
          message="The standard checklist is created with the candidate. Use Reset checklist to restore it."
          action={
            <Button
              variant="secondary"
              icon={RotateCcw}
              loading={busy === 'reseed'}
              onClick={() =>
                run(
                  'reseed',
                  () => onboardingApi.resetChecklist(data.id),
                  'Checklist restored.'
                )
              }
            >
              Reset checklist
            </Button>
          }
        />
      ) : (
        <ul className="divide-y divide-slateish-100 overflow-hidden rounded-xl border border-slateish-200">
          {data.taskList.map((task) => (
            <TaskRow
              key={task._id}
              candidateId={data.id}
              task={task}
              busy={busy}
              run={run}
              readOnly={readOnly}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function TaskRow({ candidateId, task, busy, run, readOnly }) {
  const key = `task-${task.task}`;
  const done = task.status === 'completed';

  const setStatus = (status) =>
    run(
      key,
      () => onboardingApi.setTask(candidateId, task.task, { status }),
      `${TASK_LABELS[task.task] || task.task} marked ${TASK_STATUS_LABELS[status]}.`
    );

  const setDate = (scheduledOn) =>
    run(key, () =>
      onboardingApi.setTask(candidateId, task.task, {
        scheduledOn: scheduledOn || undefined,
        status: scheduledOn && task.status === 'pending' ? 'scheduled' : task.status,
      })
    );

  return (
    <li className="flex flex-wrap items-center gap-3 px-3.5 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p
            className={`text-[0.85rem] font-semibold ${
              done ? 'text-slateish-400 line-through' : 'text-navy-900'
            }`}
          >
            {TASK_LABELS[task.task] || task.task}
          </p>
          <StatusPill badgeClass={TASK_STATUS_BADGE[task.status]}>
            {TASK_STATUS_LABELS[task.status]}
          </StatusPill>
        </div>
        <p className="mt-0.5 truncate text-[0.74rem] text-slateish-500">
          {task.title || '—'}
          {task.owner && ` · ${task.owner}`}
          {task.completedAt && ` · done ${formatDateTime(task.completedAt)}`}
        </p>
      </div>

      {!readOnly && (
        <div className="flex shrink-0 items-center gap-2">
          <Input
            type="date"
            value={task.scheduledOn || ''}
            onChange={(e) => setDate(e.target.value)}
            className="w-[9.5rem] py-1.5 text-[0.78rem]"
            aria-label={`Schedule ${TASK_LABELS[task.task] || task.task}`}
          />
          {task.status !== 'skipped' && !done && (
            <Button variant="ghost" size="sm" onClick={() => setStatus('skipped')}>
              Skip
            </Button>
          )}
          <Toggle
            checked={done}
            disabled={busy === key}
            onChange={(checked) => setStatus(checked ? 'completed' : 'pending')}
            label="Done"
          />
        </div>
      )}
    </li>
  );
}

/* ── convert to employee ────────────────────────────────────────────────── */

/**
 * The hire. Creating the Employee record is the one step in this module that
 * cannot be undone, so the outstanding items are restated here and the
 * override is a deliberate second action rather than a hidden flag.
 */
function ConvertDialog({ candidate, offices, shifts, onClose, onDone }) {
  const toast = useToast();
  const [form, setForm] = useState({
    employeeId: '',
    mobile: candidate.mobile || '',
    officeLocation:
      candidate.officeLocation?._id || candidate.officeLocation?.id || offices[0]?._id || '',
    shift: '',
    joiningDate: candidate.joiningDate || todayKey(),
  });
  const [force, setForce] = useState(false);
  const [errors, setErrors] = useState({});
  const [blockers, setBlockers] = useState([]);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const next = {};
    if (!form.employeeId.trim()) next.employeeId = 'Enter the employee ID for their ID card';
    const digits = form.mobile.replace(/[\s\-()+]/g, '');
    if (!/^\d{10,15}$/.test(digits)) next.mobile = 'A mobile number is required for attendance';
    if (!form.officeLocation) next.officeLocation = 'Choose the office they report to';
    setErrors(next);
    if (Object.keys(next).length) return;

    setSaving(true);
    try {
      const res = await onboardingApi.convert(candidate.id, {
        employeeId: form.employeeId.trim().toUpperCase(),
        mobile: digits,
        officeLocation: form.officeLocation,
        shift: form.shift || null,
        joiningDate: form.joiningDate || undefined,
        ...(force ? { force: true } : {}),
      });
      toast.success(`${candidate.name} is now employee ${res.data.employee.employeeId}.`);
      onDone();
    } catch (err) {
      if (Array.isArray(err.details?.blockers)) setBlockers(err.details.blockers);
      else if (err.details && typeof err.details === 'object') setErrors(err.details);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title={`Hire ${candidate.name}`}
      subtitle="Creates the employee record. This cannot be undone."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="success" icon={UserPlus} loading={saving} onClick={submit}>
            Create employee
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {blockers.length > 0 && (
          <Alert variant="warning" title="Onboarding is not complete" icon={AlertTriangle}>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            <div className="mt-2.5">
              <Toggle
                checked={force}
                onChange={setForce}
                label="Hire anyway — record the override in the audit log"
              />
            </div>
          </Alert>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Employee ID" required error={errors.employeeId}>
            <Input
              value={form.employeeId}
              onChange={(e) => setForm((f) => ({ ...f, employeeId: e.target.value }))}
              placeholder="GR-1042"
            />
          </Field>
          <Field label="Mobile" required error={errors.mobile} hint="Used for attendance OTP.">
            <Input
              value={form.mobile}
              onChange={(e) => setForm((f) => ({ ...f, mobile: e.target.value }))}
              placeholder="9876543210"
            />
          </Field>
          <Field label="Office" required error={errors.officeLocation}>
            <Select
              value={form.officeLocation}
              onChange={(e) => setForm((f) => ({ ...f, officeLocation: e.target.value }))}
            >
              <option value="">Choose an office</option>
              {offices.map((o) => (
                <option key={o._id || o.id} value={o._id || o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Shift" error={errors.shift} hint="Optional — the default applies.">
            <Select
              value={form.shift}
              onChange={(e) => setForm((f) => ({ ...f, shift: e.target.value }))}
            >
              <option value="">Default shift</option>
              {shifts.map((s) => (
                <option key={s._id || s.id} value={s._id || s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Joining date" className="sm:col-span-2" error={errors.joiningDate}>
            <Input
              type="date"
              value={form.joiningDate}
              onChange={(e) => setForm((f) => ({ ...f, joiningDate: e.target.value }))}
            />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
