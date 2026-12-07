import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Ban,
  CheckCircle2,
  Download,
  FileText,
  IndianRupee,
  Paperclip,
  RotateCcw,
  ShieldCheck,
  Undo2,
  UserMinus,
  XCircle,
} from 'lucide-react';
import api, { offboardingApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  DetailRow,
  Field,
  Input,
  LoadingBlock,
  Modal,
  ProgressBar,
  StatusPill,
  Textarea,
} from '../ui';
import {
  CLEARANCE_DEPT_LABELS,
  CLEARANCE_STATUS_BADGE,
  CLEARANCE_STATUS_LABELS,
  EXIT_DOC_STATUS_BADGE,
  EXIT_DOC_STATUS_LABELS,
  EXIT_DOC_TYPE_LABELS,
  EXIT_STAGE_LABELS,
  EXIT_STATUS_BADGE,
  EXIT_STATUS_LABELS,
  EXIT_TYPE_LABELS,
  SETTLEMENT_STATUS_BADGE,
  SETTLEMENT_STATUS_LABELS,
  formatBytes,
  formatDateKey,
  formatMoney,
  initials,
} from '../../utils/format';

const PHASES = ['request', 'clearance', 'documents', 'settlement'];

const EARNINGS = [
  ['pendingSalary', 'Pending salary'],
  ['leaveEncashment', 'Leave encashment'],
  ['bonus', 'Bonus / incentive'],
  ['gratuity', 'Gratuity'],
  ['otherEarnings', 'Other earnings'],
];

const DEDUCTIONS = [
  ['noticeRecovery', 'Notice period recovery'],
  ['assetRecovery', 'Asset recovery'],
  ['advanceRecovery', 'Advance / loan recovery'],
  ['otherDeductions', 'Other deductions'],
];

/**
 * The exit workspace.
 *
 * Everything here refetches the whole record after an action rather than
 * patching local state. The rollups — whether clearance is complete, whether
 * the settlement covers recorded dues, what is still blocking the exit — are
 * computed on the server from all four tables at once, so reproducing them in
 * the browser would mean maintaining the same judgements twice and watching
 * them drift.
 */
export default function ExitDrawer({ open, exitId, onClose, onChanged, canDelete }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState('clearance');
  const [completeOpen, setCompleteOpen] = useState(false);
  const [decisionOpen, setDecisionOpen] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const load = useCallback(async () => {
    if (!exitId) return;
    setLoading(true);
    try {
      const res = await offboardingApi.get(exitId);
      setData(res.data);
      setPhase((p) => (p === 'request' && res.data.status !== 'pending' ? 'clearance' : p));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
    // toast is stable from context; listing it would re-run this on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exitId]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const refresh = async () => {
    await load();
    onChanged?.();
  };

  if (!open) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={data ? `Exit ${data.exitCode}` : 'Exit'}
      subtitle={
        data
          ? `${data.employee?.name || 'Unknown'} · ${data.employee?.employeeId || '—'}`
          : 'Loading…'
      }
      footer={
        <>
          {canDelete && data && data.status !== 'completed' && (
            <Button variant="ghost" icon={Ban} onClick={() => setDeleteOpen(true)}>
              Delete exit
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {data && data.status === 'approved' && (
            <Button icon={UserMinus} onClick={() => setCompleteOpen(true)}>
              Complete exit
            </Button>
          )}
        </>
      }
    >
      {loading && !data ? (
        <LoadingBlock label="Loading exit file…" />
      ) : !data ? (
        <Alert variant="danger" title="Could not load this exit." />
      ) : (
        <div className="space-y-5">
          <IdentityBlock data={data} />

          {data.blockers?.length > 0 && data.status !== 'completed' && (
            <Alert variant="warning" title="Outstanding before this exit can finish">
              <ul className="ml-4 list-disc space-y-0.5">
                {data.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </Alert>
          )}

          {data.status === 'completed' && (
            <Alert variant="success" title="This exit is complete">
              {data.employee?.name} was offboarded
              {data.completedAt ? ` on ${formatDateKey(data.completedAt.slice(0, 10))}` : ''} and
              their access was revoked. The record is kept as evidence and is no longer editable.
            </Alert>
          )}

          {data.status === 'pending' && (
            <DecisionBlock data={data} onDecide={(d) => setDecisionOpen(d)} />
          )}

          <PhaseNav data={data} phase={phase} onPhase={setPhase} />

          {phase === 'request' && <RequestSection data={data} />}
          {phase === 'clearance' && (
            <ClearanceSection data={data} onChanged={refresh} locked={data.status === 'completed'} />
          )}
          {phase === 'documents' && (
            <DocumentsSection data={data} onChanged={refresh} locked={data.status === 'completed'} />
          )}
          {phase === 'settlement' && (
            <SettlementSection
              data={data}
              onChanged={refresh}
              locked={data.status === 'completed'}
            />
          )}

          <StageControls data={data} onChanged={refresh} />
        </div>
      )}

      <DecisionDialog
        open={Boolean(decisionOpen)}
        decision={decisionOpen}
        data={data}
        onClose={() => setDecisionOpen(null)}
        onDone={refresh}
      />
      <CompleteDialog
        open={completeOpen}
        data={data}
        onClose={() => setCompleteOpen(false)}
        onDone={async () => {
          await refresh();
          onClose();
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        tone="danger"
        title={`Delete exit ${data?.exitCode}?`}
        message="The clearances, letters and settlement figures go with it. Any uploaded letter files are deleted from storage. This cannot be undone."
        confirmLabel="Delete exit"
        onConfirm={async () => {
          try {
            await offboardingApi.remove(exitId);
            toast.success('Exit deleted.');
            setDeleteOpen(false);
            onChanged?.();
            onClose();
          } catch (err) {
            toast.error(err.message);
          }
        }}
      />
    </Modal>
  );
}

// ── identity ─────────────────────────────────────────────────────────────

function IdentityBlock({ data }) {
  const emp = data.employee || {};
  const days = data.daysToLastWorkingDay;
  return (
    <div className="rounded-xl border border-slateish-200 bg-slateish-50 p-4">
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-navy-700 text-sm font-semibold text-white">
          {initials(emp.name || '?')}
        </div>
        <div className="min-w-[200px] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-base font-semibold text-slateish-900">{emp.name || 'Unknown'}</p>
            <StatusPill badgeClass={EXIT_STATUS_BADGE[data.status]}>
              {EXIT_STATUS_LABELS[data.status]}
            </StatusPill>
            <Badge variant="neutral">{EXIT_TYPE_LABELS[data.exitType]}</Badge>
          </div>
          <p className="mt-0.5 text-sm text-slateish-500">
            {emp.employeeId || '—'}
            {emp.designation ? ` · ${emp.designation}` : ''}
            {emp.department ? ` · ${emp.department}` : ''}
          </p>
        </div>
        <div className="w-full sm:w-56">
          <div className="mb-1 flex items-center justify-between text-xs font-medium text-slateish-500">
            <span>Exit progress</span>
            <span>{data.progress}%</span>
          </div>
          <ProgressBar value={data.progress} tone={data.progress === 100 ? 'success' : 'accent'} />
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
        <DetailRow label="Exit ID" mono>
          {data.exitCode}
        </DetailRow>
        <DetailRow label="Resignation">
          {data.resignationDate ? formatDateKey(data.resignationDate) : '—'}
        </DetailRow>
        <DetailRow label="Last working day">
          {data.lastWorkingDate ? (
            <span>
              {formatDateKey(data.lastWorkingDate)}
              {days !== null && data.status !== 'completed' && (
                <span className="ml-1 text-xs text-slateish-500">
                  ({days > 0 ? `in ${days} day(s)` : days === 0 ? 'today' : `${-days} day(s) ago`})
                </span>
              )}
            </span>
          ) : (
            <span className="text-amber-600">Not set</span>
          )}
        </DetailRow>
        <DetailRow label="Notice period">
          {data.noticePeriodDays} day(s){data.noticeWaived ? ' · waived' : ''}
        </DetailRow>
        <DetailRow label="Rehire eligible">
          {data.rehireEligible === null || data.rehireEligible === undefined ? (
            <span className="text-slateish-400">Not decided</span>
          ) : data.rehireEligible ? (
            'Yes'
          ) : (
            'No'
          )}
        </DetailRow>
        <DetailRow label="Phase">{EXIT_STAGE_LABELS[data.stage]}</DetailRow>
      </div>
    </div>
  );
}

function RequestSection({ data }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
        <DetailRow label="Opened by">{data.createdBy?.name || 'System'}</DetailRow>
        <DetailRow label="Decided by">{data.decidedBy?.name || '—'}</DetailRow>
      </div>
      {data.reason && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slateish-500">
            Stated reason
          </p>
          <p className="whitespace-pre-wrap text-sm text-slateish-700">{data.reason}</p>
        </div>
      )}
      {data.decisionNote && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slateish-500">
            Decision note
          </p>
          <p className="whitespace-pre-wrap text-sm text-slateish-700">{data.decisionNote}</p>
        </div>
      )}
      {data.notes && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slateish-500">
            Internal notes
          </p>
          <p className="whitespace-pre-wrap text-sm text-slateish-700">{data.notes}</p>
        </div>
      )}
    </div>
  );
}

function DecisionBlock({ data, onDecide }) {
  return (
    <Alert variant="info" title="This exit request is awaiting a decision">
      <p className="mb-3">
        Approving unlocks the no-dues clearance phase.
        {!data.lastWorkingDate && ' A last working day must be set before it can be approved.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={CheckCircle2} onClick={() => onDecide('approved')}>
          Approve
        </Button>
        <Button size="sm" variant="danger" icon={XCircle} onClick={() => onDecide('rejected')}>
          Reject
        </Button>
        <Button size="sm" variant="secondary" icon={Undo2} onClick={() => onDecide('withdrawn')}>
          Mark withdrawn
        </Button>
      </div>
    </Alert>
  );
}

// ── phase navigation ─────────────────────────────────────────────────────

function PhaseNav({ data, phase, onPhase }) {
  const meta = {
    request: {
      icon: FileText,
      done: data.status !== 'pending',
      detail: EXIT_STATUS_LABELS[data.status],
    },
    clearance: {
      icon: ShieldCheck,
      done: data.clearance.complete,
      detail: `${data.clearance.settled}/${data.clearance.total} signed off`,
    },
    documents: {
      icon: BadgeCheck,
      done: data.documents.complete,
      detail: data.documents.missingRequired.length
        ? `${data.documents.missingRequired.length} letter(s) pending`
        : 'Letters issued',
    },
    settlement: {
      icon: IndianRupee,
      done: data.settlement.complete,
      detail: SETTLEMENT_STATUS_LABELS[data.settlement.status],
    },
  };

  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {PHASES.map((key) => {
        const m = meta[key];
        const Icon = m.icon;
        const active = phase === key;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onPhase(key)}
            className={`rounded-xl border p-3 text-left transition ${
              active
                ? 'border-navy-600 bg-navy-50 ring-1 ring-navy-600'
                : 'border-slateish-200 bg-white hover:border-slateish-300'
            }`}
          >
            <div className="flex items-center gap-2">
              <Icon
                size={16}
                className={m.done ? 'text-emerald-600' : active ? 'text-navy-700' : 'text-slateish-400'}
              />
              <span className="text-sm font-semibold text-slateish-900">
                {EXIT_STAGE_LABELS[key]}
              </span>
            </div>
            <p className="mt-1 text-xs text-slateish-500">{m.detail}</p>
          </button>
        );
      })}
    </div>
  );
}

// ── clearance ────────────────────────────────────────────────────────────

function ClearanceSection({ data, onChanged, locked }) {
  const rows = data.clearances || [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slateish-900">No Dues Clearance</h3>
          <p className="text-xs text-slateish-500">
            Every department signs off that nothing is outstanding. A relieving letter cannot be
            issued until they have.
          </p>
        </div>
        {data.clearance.duesOutstanding > 0 && (
          <Badge variant="danger" icon={AlertTriangle}>
            {formatMoney(data.clearance.duesOutstanding, data.settlement.currency)} in dues
          </Badge>
        )}
      </div>

      <div className="divide-y divide-slateish-100 overflow-hidden rounded-xl border border-slateish-200">
        {rows.map((row) => (
          <ClearanceRow
            key={row._id || row.department}
            exitId={data._id}
            row={row}
            locked={locked}
            onChanged={onChanged}
          />
        ))}
        {rows.length === 0 && (
          <p className="p-4 text-sm text-slateish-500">No clearance departments set up.</p>
        )}
      </div>
    </div>
  );
}

function ClearanceRow({ exitId, row, locked, onChanged }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dues, setDues] = useState(String(row.duesAmount ?? 0));
  const [assets, setAssets] = useState(row.assetsPending || '');
  const [remarks, setRemarks] = useState(row.remarks || '');

  const save = async (status) => {
    setSaving(true);
    try {
      const res = await offboardingApi.setClearance(exitId, row.department, {
        status,
        duesAmount: Number(dues) || 0,
        assetsPending: assets,
        remarks,
      });
      toast.success(`${CLEARANCE_DEPT_LABELS[row.department]}: ${CLEARANCE_STATUS_LABELS[status]}`);
      setOpen(false);
      onChanged(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[180px] flex-1">
          <p className="text-sm font-medium text-slateish-900">
            {CLEARANCE_DEPT_LABELS[row.department] || row.department}
          </p>
          <p className="text-xs text-slateish-500">
            {row.clearedBy?.name
              ? `Signed off by ${row.clearedBy.name}`
              : row.assetsPending || 'Not signed off'}
          </p>
        </div>
        {Number(row.duesAmount) > 0 && (
          <Badge variant="danger">{formatMoney(row.duesAmount)}</Badge>
        )}
        <StatusPill badgeClass={CLEARANCE_STATUS_BADGE[row.status]}>
          {CLEARANCE_STATUS_LABELS[row.status]}
        </StatusPill>
        {!locked && (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setOpen((v) => !v)}
              disabled={saving}
            >
              {open ? 'Close' : 'Update'}
            </Button>
          </div>
        )}
      </div>

      {open && !locked && (
        <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg bg-slateish-50 p-3 sm:grid-cols-3">
          <Field label="Dues outstanding" hint="Clearing requires this to be zero.">
            <Input type="number" min={0} step="0.01" value={dues} onChange={(e) => setDues(e.target.value)} />
          </Field>
          <Field label="Assets pending" className="sm:col-span-2">
            <Input
              value={assets}
              onChange={(e) => setAssets(e.target.value)}
              placeholder="Laptop, access card…"
            />
          </Field>
          <Field label="Remarks" className="sm:col-span-3">
            <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <Button size="sm" icon={CheckCircle2} loading={saving} onClick={() => save('cleared')}>
              Clear
            </Button>
            <Button size="sm" variant="danger" icon={Ban} loading={saving} onClick={() => save('blocked')}>
              Block
            </Button>
            <Button size="sm" variant="secondary" loading={saving} onClick={() => save('in_progress')}>
              In progress
            </Button>
            <Button size="sm" variant="ghost" loading={saving} onClick={() => save('not_applicable')}>
              Not applicable
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── documents ────────────────────────────────────────────────────────────

function DocumentsSection({ data, onChanged, locked }) {
  const rows = data.documentRows || [];
  const missing = data.documents.missingRequired || [];

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-slateish-900">Relieving & Experience Letters</h3>
        <p className="text-xs text-slateish-500">
          A relieving letter states the employee left with nothing outstanding, so it is gated on
          clearance. An experience letter only attests to service and is not.
        </p>
      </div>

      {missing.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {missing.map((t) => (
            <Badge key={t} variant="warning">
              {EXIT_DOC_TYPE_LABELS[t]} pending
            </Badge>
          ))}
        </div>
      )}

      <div className="divide-y divide-slateish-100 overflow-hidden rounded-xl border border-slateish-200">
        {rows.map((row) => (
          <DocumentRow
            key={row._id || row.docType}
            exitId={data._id}
            row={row}
            locked={locked}
            onChanged={onChanged}
          />
        ))}
        {rows.length === 0 && <p className="p-4 text-sm text-slateish-500">No letters set up.</p>}
      </div>
    </div>
  );
}

function DocumentRow({ exitId, row, locked, onChanged }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [reference, setReference] = useState(row.referenceNo || '');
  const [issuedOn, setIssuedOn] = useState(row.issuedOn || '');
  const [revokeReason, setRevokeReason] = useState('');
  const fileRef = useRef(null);

  const save = async (status) => {
    setSaving(true);
    try {
      const res = await offboardingApi.setDocument(exitId, row.docType, {
        status,
        referenceNo: reference,
        issuedOn: issuedOn || undefined,
        revokeReason: status === 'revoked' ? revokeReason : undefined,
      });
      toast.success(
        `${EXIT_DOC_TYPE_LABELS[row.docType]}: ${EXIT_DOC_STATUS_LABELS[status]}`
      );
      setOpen(false);
      onChanged(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const upload = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const res = await offboardingApi.uploadDocument(exitId, {
        file,
        docType: row.docType,
        referenceNo: reference,
        issuedOn: issuedOn || undefined,
      });
      toast.success('File attached.');
      onChanged(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="bg-white p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[200px] flex-1">
          <p className="text-sm font-medium text-slateish-900">
            {EXIT_DOC_TYPE_LABELS[row.docType] || row.docType}
          </p>
          <p className="text-xs text-slateish-500">
            {row.status === 'issued' && row.issuedOn
              ? `Issued ${formatDateKey(row.issuedOn)}${row.referenceNo ? ` · ${row.referenceNo}` : ''}`
              : row.status === 'revoked'
                ? `Revoked — ${row.revokeReason}`
                : 'Not issued yet'}
            {row.fileKey ? ` · ${formatBytes(row.sizeBytes)}` : ''}
          </p>
        </div>
        <StatusPill badgeClass={EXIT_DOC_STATUS_BADGE[row.status]}>
          {EXIT_DOC_STATUS_LABELS[row.status]}
        </StatusPill>
        {row.fileKey && <FileDownloadButton doc={row} />}
        {!locked && (
          <Button size="sm" variant="secondary" onClick={() => setOpen((v) => !v)}>
            {open ? 'Close' : 'Update'}
          </Button>
        )}
      </div>

      {open && !locked && (
        <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg bg-slateish-50 p-3 sm:grid-cols-3">
          <Field label="Reference number">
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="REL/2026/0042"
            />
          </Field>
          <Field label="Issued on">
            <Input type="date" value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} />
          </Field>
          <Field label="Attach signed copy" hint="PDF or image.">
            <>
              <input
                ref={fileRef}
                type="file"
                accept="application/pdf,image/*"
                className="hidden"
                onChange={(e) => upload(e.target.files?.[0])}
              />
              <Button
                size="sm"
                variant="secondary"
                icon={Paperclip}
                loading={uploading}
                onClick={() => fileRef.current?.click()}
              >
                {row.fileKey ? 'Replace file' : 'Attach file'}
              </Button>
            </>
          </Field>

          {row.status !== 'revoked' && (
            <Field label="Revoke reason" className="sm:col-span-3" hint="Required to revoke.">
              <Input
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="Why is this letter being withdrawn?"
              />
            </Field>
          )}

          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <Button size="sm" icon={CheckCircle2} loading={saving} onClick={() => save('issued')}>
              Mark issued
            </Button>
            <Button
              size="sm"
              variant="danger"
              icon={Ban}
              loading={saving}
              disabled={!revokeReason.trim()}
              onClick={() => save('revoked')}
            >
              Revoke
            </Button>
            <Button size="sm" variant="ghost" loading={saving} onClick={() => save('not_applicable')}>
              Not applicable
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Letters are fetched through the API client so the bearer token travels with
 * the request, then handed to the browser as a download. They are served with
 * Content-Disposition: attachment precisely so a crafted PDF cannot render in
 * this origin, and opening a blob: URL in a tab would hand that back.
 */
function FileDownloadButton({ doc }) {
  const toast = useToast();
  const [working, setWorking] = useState(false);

  const download = async () => {
    setWorking(true);
    try {
      const path = doc.fileUrl.startsWith('/api/') ? doc.fileUrl.slice(4) : doc.fileUrl;
      const blob = await api.get(path, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${doc.docType}-${doc.referenceNo || doc._id}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setWorking(false);
    }
  };

  return (
    <Button size="sm" variant="secondary" icon={Download} loading={working} onClick={download}>
      Download
    </Button>
  );
}

// ── settlement ───────────────────────────────────────────────────────────

function SettlementSection({ data, onChanged, locked }) {
  const toast = useToast();
  const row = data.settlementRow || {};
  const summary = data.settlement;
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(() => buildForm(row));

  useEffect(() => setForm(buildForm(data.settlementRow || {})), [data.settlementRow]);

  function buildForm(r) {
    const out = {};
    for (const [k] of [...EARNINGS, ...DEDUCTIONS]) out[k] = String(r[k] ?? 0);
    out.payableOn = r.payableOn || '';
    out.paidOn = r.paidOn || '';
    out.paymentReference = r.paymentReference || '';
    out.remarks = r.remarks || '';
    return out;
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  /**
   * Preview only. The authoritative totals are generated columns in Postgres
   * and come back from the server; this just stops the figures on screen from
   * looking stale while someone is typing.
   */
  const preview = (() => {
    const sum = (list) => list.reduce((acc, [k]) => acc + (Number(form[k]) || 0), 0);
    const gross = sum(EARNINGS);
    const ded = sum(DEDUCTIONS);
    return { gross, ded, net: gross - ded };
  })();

  const save = async (status) => {
    setSaving(true);
    try {
      const payload = { ...form };
      for (const [k] of [...EARNINGS, ...DEDUCTIONS]) payload[k] = Number(form[k]) || 0;
      payload.payableOn = form.payableOn || undefined;
      payload.paidOn = form.paidOn || undefined;
      if (status) payload.status = status;
      const res = await offboardingApi.setSettlement(data._id, payload);
      toast.success(status ? `Settlement ${SETTLEMENT_STATUS_LABELS[status]}.` : 'Settlement saved.');
      onChanged(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const pull = async () => {
    setSaving(true);
    try {
      const res = await offboardingApi.pullDues(data._id);
      toast.success('Recorded dues pulled into the recovery line.');
      onChanged(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slateish-900">Full & Final Settlement</h3>
          <p className="text-xs text-slateish-500">
            Totals are computed by the database from the lines below, so they cannot disagree.
          </p>
        </div>
        <StatusPill badgeClass={SETTLEMENT_STATUS_BADGE[summary.status]}>
          {SETTLEMENT_STATUS_LABELS[summary.status]}
        </StatusPill>
      </div>

      {!summary.duesCovered && (
        <Alert variant="warning" title="Recorded dues are not reflected here">
          Departments recorded {formatMoney(summary.duesFromClearances, summary.currency)} still
          owed, but the recovery lines total less than that.
          {!locked && (
            <div className="mt-2">
              <Button size="sm" variant="secondary" loading={saving} onClick={pull}>
                Pull dues into asset recovery
              </Button>
            </div>
          )}
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slateish-200 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-emerald-700">
            Earnings
          </p>
          <div className="space-y-2">
            {EARNINGS.map(([key, label]) => (
              <Field key={key} label={label}>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={form[key]}
                  onChange={set(key)}
                  disabled={locked}
                />
              </Field>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slateish-200 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-rose-700">
            Deductions
          </p>
          <div className="space-y-2">
            {DEDUCTIONS.map(([key, label]) => (
              <Field key={key} label={label}>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={form[key]}
                  onChange={set(key)}
                  disabled={locked}
                />
              </Field>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3 rounded-xl border border-slateish-200 bg-slateish-50 p-3 text-center">
        <div>
          <p className="text-xs font-medium text-slateish-500">Gross</p>
          <p className="text-base font-semibold text-slateish-900">
            {formatMoney(preview.gross, summary.currency)}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium text-slateish-500">Deductions</p>
          <p className="text-base font-semibold text-rose-700">
            {formatMoney(preview.ded, summary.currency)}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium text-slateish-500">Net payable</p>
          <p
            className={`text-base font-semibold ${
              preview.net < 0 ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            {formatMoney(preview.net, summary.currency)}
          </p>
        </div>
      </div>

      {preview.net < 0 && (
        <Alert variant="warning" title="Net is negative">
          Deductions exceed earnings, so this exit ends with the employee owing the company.
          Confirm that is intended before approving.
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Payable on">
          <Input type="date" value={form.payableOn} onChange={set('payableOn')} disabled={locked} />
        </Field>
        <Field label="Paid on">
          <Input type="date" value={form.paidOn} onChange={set('paidOn')} disabled={locked} />
        </Field>
        <Field label="Payment reference" hint="Required to mark paid.">
          <Input
            value={form.paymentReference}
            onChange={set('paymentReference')}
            placeholder="UTR / cheque no."
            disabled={locked}
          />
        </Field>
        <Field label="Remarks" className="sm:col-span-3">
          <Textarea rows={2} value={form.remarks} onChange={set('remarks')} disabled={locked} />
        </Field>
      </div>

      {!locked && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" loading={saving} onClick={() => save(null)}>
            Save figures
          </Button>
          <Button size="sm" variant="secondary" loading={saving} onClick={() => save('computed')}>
            Mark computed
          </Button>
          <Button size="sm" variant="secondary" loading={saving} onClick={() => save('approved')}>
            Approve
          </Button>
          <Button size="sm" icon={IndianRupee} loading={saving} onClick={() => save('paid')}>
            Mark paid
          </Button>
          <Button size="sm" variant="ghost" loading={saving} onClick={() => save('on_hold')}>
            Put on hold
          </Button>
        </div>
      )}
    </div>
  );
}

// ── stage controls ───────────────────────────────────────────────────────

function StageControls({ data, onChanged }) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  if (data.status === 'completed' || data.status === 'rejected' || data.status === 'withdrawn') {
    return null;
  }

  const index = PHASES.indexOf(data.stage);
  const next = PHASES[index + 1];
  const previous = PHASES[index - 1];

  const move = async (stage, force = false) => {
    setSaving(true);
    try {
      const res = await offboardingApi.setStage(data._id, { stage, force });
      toast.success(`Moved to ${EXIT_STAGE_LABELS[stage]}.`);
      onChanged(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slateish-200 pt-4">
      <div>
        {previous && (
          <Button size="sm" variant="ghost" icon={RotateCcw} loading={saving} onClick={() => move(previous)}>
            Back to {EXIT_STAGE_LABELS[previous]}
          </Button>
        )}
      </div>
      {next && (
        <div className="flex gap-2">
          {data.blockers?.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              icon={AlertTriangle}
              loading={saving}
              onClick={() => move(next, true)}
            >
              Override and continue
            </Button>
          )}
          <Button
            size="sm"
            icon={ArrowRight}
            loading={saving}
            disabled={data.blockers?.length > 0}
            onClick={() => move(next)}
          >
            Move to {EXIT_STAGE_LABELS[next]}
          </Button>
        </div>
      )}
    </div>
  );
}

// ── dialogs ──────────────────────────────────────────────────────────────

function DecisionDialog({ open, decision, data, onClose, onDone }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [lastWorkingDate, setLastWorkingDate] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setNote('');
      setLastWorkingDate(data?.lastWorkingDate || '');
    }
  }, [open, data]);

  const needsDate = decision === 'approved' && !data?.lastWorkingDate;

  const submit = async () => {
    setSaving(true);
    try {
      await offboardingApi.decide(data._id, {
        decision,
        note,
        lastWorkingDate: lastWorkingDate || undefined,
      });
      toast.success(`Exit ${EXIT_STATUS_LABELS[decision].toLowerCase()}.`);
      onClose();
      onDone();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const titles = {
    approved: 'Approve this exit request',
    rejected: 'Reject this exit request',
    withdrawn: 'Mark this exit withdrawn',
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={titles[decision] || 'Decision'}
      subtitle={
        decision === 'approved'
          ? 'Clearance can begin once approved.'
          : 'The exit stays on file with the reason recorded.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant={decision === 'rejected' ? 'danger' : 'primary'}
            loading={saving}
            disabled={needsDate && !lastWorkingDate}
            onClick={submit}
          >
            Confirm
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {decision === 'approved' && (
          <Field
            label="Last working day"
            required={needsDate}
            hint="Clearance, payroll and the relieving letter all key off this date."
          >
            <Input
              type="date"
              value={lastWorkingDate}
              onChange={(e) => setLastWorkingDate(e.target.value)}
            />
          </Field>
        )}
        <Field label="Note" hint="Recorded against the decision, not the employee's notes.">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function CompleteDialog({ open, data, onClose, onDone }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const blockers = data?.blockers || [];

  useEffect(() => {
    if (open) setNote('');
  }, [open]);

  const submit = async (force) => {
    setSaving(true);
    try {
      const res = await offboardingApi.complete(data._id, { force, note });
      toast.success(res.data?.message || 'Exit completed.');
      onClose();
      onDone();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={`Complete exit ${data?.exitCode || ''}`}
      subtitle="This is the point of no return."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          {blockers.length > 0 && (
            <Button variant="secondary" loading={saving} onClick={() => submit(true)}>
              Complete anyway
            </Button>
          )}
          <Button
            variant="danger"
            icon={UserMinus}
            loading={saving}
            disabled={blockers.length > 0}
            onClick={() => submit(false)}
          >
            Complete exit
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Alert variant="danger" title="What this does, immediately">
          <ul className="ml-4 list-disc space-y-0.5">
            <li>
              <strong>{data?.employee?.name}</strong> is deactivated and leaves the staff directory.
            </li>
            <li>
              Their portal login is disabled and any session they are currently signed into stops
              working at once.
            </li>
            <li>The exit record becomes read-only evidence and cannot be deleted.</li>
          </ul>
        </Alert>

        {blockers.length > 0 && (
          <Alert variant="warning" title="Still outstanding">
            <ul className="ml-4 list-disc space-y-0.5">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            <p className="mt-2">
              Completing anyway records each of these in the audit entry against your name.
            </p>
          </Alert>
        )}

        <div className="grid grid-cols-2 gap-3 rounded-lg bg-slateish-50 p-3 text-sm">
          <div>
            <p className="text-xs text-slateish-500">Last working day</p>
            <p className="font-medium">
              {data?.lastWorkingDate ? formatDateKey(data.lastWorkingDate) : '—'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slateish-500">Net settled</p>
            <p className="font-medium">
              {formatMoney(data?.settlement?.net, data?.settlement?.currency)}
            </p>
          </div>
        </div>

        <Field label="Note" hint="Recorded in the audit entry.">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
