import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Play,
  RefreshCw,
  Send,
  Wallet,
} from 'lucide-react';
import { payrollApi } from '../../services/api';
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
  StatusPill,
  Textarea,
  Toggle,
} from '../ui';
import {
  CHANNEL_LABELS,
  DISTRIBUTION_STATUS_BADGE,
  DISTRIBUTION_STATUS_LABELS,
  PAYMENT_MODE_LABELS,
  PAYSLIP_STATUS_BADGE,
  PAYSLIP_STATUS_LABELS,
  RUN_STATUS_BADGE,
  RUN_STATUS_LABELS,
  formatDateKey,
  formatDays,
  formatMoney,
} from '../../utils/format';

/** What each forward step is called where an admin can see it. */
const STEP_LABELS = {
  processing: 'Reopen for changes',
  review: 'Freeze for review',
  approved: 'Approve run',
  paid: 'Mark as paid',
  cancelled: 'Cancel run',
  draft: 'Back to draft',
};

/**
 * One payroll run: its figures, its payslips, and the four irreversible-ish
 * steps that move it along.
 *
 * The drawer refetches after every action rather than patching state locally.
 * Several of these operations change rows the drawer did not touch — marking
 * a run paid marks every payslip under it paid — and a screen that guessed at
 * that would be showing figures the server does not agree with.
 */
export default function PayrollRunDrawer({ open, runId, canDelete, onClose, onChanged }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [stepOpen, setStepOpen] = useState(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [generated, setGenerated] = useState(null);
  const [openSlip, setOpenSlip] = useState(null);

  const load = useCallback(async () => {
    if (!runId) return;
    setLoading(true);
    try {
      const res = await payrollApi.getRun(runId);
      setData(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
    // toast is stable from context; listing it would re-run this every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  useEffect(() => {
    if (open) {
      setGenerated(null);
      load();
    }
  }, [open, load]);

  const refresh = async () => {
    await load();
    onChanged?.();
  };

  const generate = async () => {
    setBusy('generate');
    try {
      const res = await payrollApi.generate(runId, {});
      setGenerated(res.data.generated);
      const { created, updated, skipped } = res.data.generated;
      toast.success(
        `${created} payslip(s) created, ${updated} updated${skipped.length ? `, ${skipped.length} skipped` : ''}.`
      );
      await refresh();
    } catch (err) {
      // The server returns the skip reasons alongside the refusal; showing
      // them is the whole point of the message.
      if (err.details?.skipped) setGenerated({ created: 0, updated: 0, skipped: err.details.skipped });
      toast.error(err.message);
    } finally {
      setBusy('');
    }
  };

  if (!open) return null;

  const status = data?.status;
  const can = (s) => (data?.allowedTransitions || []).includes(s);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={data ? `Payroll ${data.runCode}` : 'Payroll run'}
      subtitle={data ? `${data.periodLabel} · ${data.totals.employees} employee(s)` : 'Loading…'}
      footer={
        <>
          {canDelete && data && status !== 'paid' && (
            <Button variant="ghost" icon={Ban} onClick={() => setDeleteOpen(true)}>
              Delete run
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {data && ['draft', 'processing'].includes(status) && (
            <Button
              icon={status === 'draft' ? Play : RefreshCw}
              loading={busy === 'generate'}
              onClick={generate}
            >
              {status === 'draft' ? 'Generate payslips' : 'Regenerate'}
            </Button>
          )}
          {data && can('approved') && (
            <Button icon={CheckCircle2} onClick={() => setStepOpen('approved')}>
              Approve run
            </Button>
          )}
          {data && can('paid') && (
            <Button icon={Wallet} onClick={() => setStepOpen('paid')}>
              Mark as paid
            </Button>
          )}
        </>
      }
    >
      {loading && !data ? (
        <LoadingBlock label="Loading payroll run…" />
      ) : !data ? (
        <Alert variant="danger" title="Could not load this run." />
      ) : (
        <div className="space-y-5">
          <SummaryBlock data={data} />

          {data.blockers?.length > 0 && !['paid', 'cancelled'].includes(status) && (
            <Alert variant="warning" title="Outstanding before this run can be approved">
              <ul className="ml-4 list-disc space-y-0.5">
                {data.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </Alert>
          )}

          {data.warnings?.length > 0 && (
            <Alert variant="info" title="Worth a look — these do not block the run">
              <ul className="ml-4 list-disc space-y-0.5">
                {data.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Alert>
          )}

          {status === 'paid' && (
            <Alert variant="success" title="This run is paid">
              {data.totals.employees} employee(s) were paid{' '}
              {formatMoney(data.totals.net, data.currency)} in total
              {data.payDate ? ` on ${formatDateKey(data.payDate)}` : ''}. The run is the record of
              what happened and cannot be reopened.
            </Alert>
          )}

          {status === 'cancelled' && (
            <Alert variant="danger" title="This run was cancelled">
              {data.cancelReason || 'No reason was recorded.'}
            </Alert>
          )}

          {generated && <GeneratedReport report={generated} />}

          <PayslipTable
            rows={data.payslips || []}
            currency={data.currency}
            onOpen={setOpenSlip}
            runStatus={status}
          />

          <StepControls data={data} onStep={setStepOpen} onSend={() => setSendOpen(true)} />
        </div>
      )}

      <StepDialog
        open={Boolean(stepOpen)}
        step={stepOpen}
        data={data}
        onClose={() => setStepOpen(null)}
        onDone={refresh}
      />

      <SendDialog
        open={sendOpen}
        data={data}
        onClose={() => setSendOpen(false)}
        onDone={refresh}
      />

      <ConfirmDialog
        open={deleteOpen}
        title="Delete this payroll run?"
        message={
          data
            ? `${data.runCode} and its ${data.totals.employees} payslip(s) will be removed, along with every delivery record for them. This cannot be undone.`
            : ''
        }
        confirmLabel="Delete run"
        variant="danger"
        onClose={() => setDeleteOpen(false)}
        onConfirm={async () => {
          try {
            await payrollApi.removeRun(runId);
            toast.success('Payroll run deleted.');
            setDeleteOpen(false);
            onChanged?.();
            onClose();
          } catch (err) {
            toast.error(err.message);
          }
        }}
      />

      <PayslipPanel
        open={Boolean(openSlip)}
        payslip={openSlip}
        runStatus={status}
        currency={data?.currency}
        onClose={() => setOpenSlip(null)}
        onChanged={async () => {
          await refresh();
          setOpenSlip(null);
        }}
      />
    </Modal>
  );
}

/* ── pieces ───────────────────────────────────────────────────────────── */

function SummaryBlock({ data }) {
  return (
    <div className="rounded-2xl border border-slateish-200 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <StatusPill badgeClass={RUN_STATUS_BADGE[data.status]}>
          {RUN_STATUS_LABELS[data.status]}
        </StatusPill>
        <Badge variant="neutral">{data.periodLabel}</Badge>
        <span className="font-mono text-xs text-slateish-500">{data.runCode}</span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Employees', String(data.totals.employees)],
          ['Gross', formatMoney(data.totals.gross, data.currency)],
          ['Deductions', formatMoney(data.totals.deductions, data.currency)],
          ['Net payable', formatMoney(data.totals.net, data.currency)],
        ].map(([label, value]) => (
          <div key={label}>
            <p className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
              {label}
            </p>
            <p className="mt-1 text-lg font-bold tnum text-navy-900">{value}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
        <DetailRow label="Pay date">
          {data.payDate ? formatDateKey(data.payDate) : <span className="text-amber-600">Not set</span>}
        </DetailRow>
        <DetailRow label="Payment mode">{PAYMENT_MODE_LABELS[data.paymentMode]}</DetailRow>
        <DetailRow label="Generated">
          {data.generatedAt ? formatDateKey(data.generatedAt.slice(0, 10)) : 'Not yet'}
        </DetailRow>
        <DetailRow label="Approved by">{data.approvedBy?.name || '—'}</DetailRow>
      </div>
    </div>
  );
}

/**
 * What the last generation did — and, more usefully, what it did not do.
 * An employee left out of payroll is the failure mode worth a panel of its
 * own; a count of successes would hide it.
 */
function GeneratedReport({ report }) {
  const { created, updated, skipped } = report;
  if (!skipped?.length) {
    return (
      <Alert variant="success" title="Generation complete">
        {created} payslip(s) created, {updated} updated. Nobody was left out.
      </Alert>
    );
  }
  return (
    <Alert variant="warning" title={`${skipped.length} employee(s) were left out`}>
      <p className="mb-2">
        {created} created, {updated} updated. These were skipped:
      </p>
      <ul className="ml-4 list-disc space-y-0.5">
        {skipped.map((s) => (
          <li key={`${s.employeeId}-${s.reason}`}>
            <span className="font-medium">{s.employee}</span> ({s.employeeId}) — {s.reason}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function PayslipTable({ rows, currency, onOpen, runStatus }) {
  if (!rows.length) {
    return (
      <div className="rounded-2xl border border-dashed border-slateish-300 p-6 text-center">
        <p className="text-sm font-medium text-slateish-600">No payslips yet</p>
        <p className="mt-1 text-xs text-slateish-500">
          {runStatus === 'draft'
            ? 'Generate them from each employee’s live salary structure and their attendance for the month.'
            : 'Nothing has been generated for this run.'}
        </p>
      </div>
    );
  }

  return (
    <div>
      <h4 className="mb-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
        Payslips ({rows.length})
      </h4>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Employee</th>
              <th className="text-right">Days</th>
              <th className="text-right">Gross</th>
              <th className="text-right">Deductions</th>
              <th className="text-right">Net pay</th>
              <th>Status</th>
              <th>Delivery</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r._id}
                className="cursor-pointer"
                tabIndex={0}
                onClick={() => onOpen(r)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onOpen(r);
                }}
              >
                <td>
                  <p className="font-medium text-navy-900">{r.employeeName}</p>
                  <p className="text-xs text-slateish-500">
                    {r.employeeId}
                    {r.department ? ` · ${r.department}` : ''}
                    {r.isAdjusted ? ' · adjusted' : ''}
                  </p>
                </td>
                <td className="text-right text-sm tnum">
                  {formatDays(r.attendance.paidDays)}/{formatDays(r.attendance.workingDays)}
                  {r.attendance.lopDays > 0 && (
                    <span className="block text-xs text-amber-600">
                      {formatDays(r.attendance.lopDays)} LOP
                    </span>
                  )}
                  {r.attendance.lopDays === 0 && r.attendance.unmarkedDays > 0 && (
                    <span className="block text-xs text-slateish-400">
                      {formatDays(r.attendance.unmarkedDays)} unmarked
                    </span>
                  )}
                </td>
                <td className="text-right text-sm tnum">{formatMoney(r.totals.gross, currency)}</td>
                <td className="text-right text-sm tnum text-slateish-600">
                  {formatMoney(r.totals.deductions, currency)}
                </td>
                <td
                  className={`text-right text-sm font-semibold tnum ${
                    r.totals.net < 0 ? 'text-danger' : 'text-navy-900'
                  }`}
                >
                  {formatMoney(r.totals.net, currency)}
                </td>
                <td>
                  <StatusPill badgeClass={PAYSLIP_STATUS_BADGE[r.status]}>
                    {PAYSLIP_STATUS_LABELS[r.status]}
                  </StatusPill>
                </td>
                <td>
                  <StatusPill badgeClass={DISTRIBUTION_STATUS_BADGE[r.distributionStatus]}>
                    {DISTRIBUTION_STATUS_LABELS[r.distributionStatus]}
                  </StatusPill>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StepControls({ data, onStep, onSend }) {
  /**
   * Approve and Mark as paid live in the footer, where the irreversible
   * actions are. `processing` is left out while the run is still a draft:
   * generating the payslips is how a run gets there, and offering a button
   * that moves it without them would produce an empty "processing" run.
   */
  const steps = (data.allowedTransitions || []).filter(
    (s) => !['approved', 'paid'].includes(s) && !(s === 'processing' && data.status === 'draft')
  );
  const canSend = ['approved', 'paid'].includes(data.status) && data.totals.employees > 0;

  if (!steps.length && !canSend) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-slateish-200 pt-4">
      <span className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
        Next steps
      </span>
      {steps.map((s) => (
        <Button
          key={s}
          variant={s === 'cancelled' ? 'ghost' : 'secondary'}
          size="sm"
          onClick={() => onStep(s)}
        >
          {STEP_LABELS[s] || s}
        </Button>
      ))}
      {canSend && (
        <Button variant="secondary" size="sm" icon={Send} onClick={onSend}>
          Send payslips
        </Button>
      )}
    </div>
  );
}

function StepDialog({ open, step, data, onClose, onDone }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [payDate, setPayDate] = useState('');
  const [reference, setReference] = useState('');
  const [force, setForce] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setForce(false);
    setReference('');
    setPayDate(data?.payDate || '');
  }, [open, data]);

  if (!open) return null;

  const blockers = data?.blockers || [];
  const needsReason = step === 'cancelled';

  const submit = async () => {
    setSaving(true);
    try {
      await payrollApi.setRunStatus(data._id, {
        status: step,
        ...(reason ? { reason } : {}),
        ...(payDate ? { payDate } : {}),
        ...(reference ? { paymentReference: reference } : {}),
        ...(force ? { force: true } : {}),
      });
      toast.success(`Run ${data.runCode} is now ${RUN_STATUS_LABELS[step].toLowerCase()}.`);
      onClose();
      await onDone();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const copy = {
    approved: {
      title: 'Approve this payroll run?',
      body: 'Approving freezes the figures and allows payslips to be sent. It is recorded against your name.',
    },
    paid: {
      title: 'Mark this run as paid?',
      body: 'Every payslip under this run will be marked paid too. A paid run cannot be reopened, cancelled or deleted.',
    },
    cancelled: {
      title: 'Cancel this payroll run?',
      body: 'The run stays on the record as cancelled, and the month becomes free for a new one.',
    },
    review: {
      title: 'Freeze this run for review?',
      body: 'Figures stop being editable until the run is reopened.',
    },
    processing: {
      title: 'Reopen this run for changes?',
      body: 'Payslips become editable again and can be regenerated.',
    },
    draft: { title: 'Move this run back to draft?', body: '' },
  }[step] || { title: `Move to ${step}?`, body: '' };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={copy.title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant={step === 'cancelled' ? 'danger' : 'primary'}
            onClick={submit}
            loading={saving}
            disabled={needsReason && !reason.trim()}
          >
            {STEP_LABELS[step] || 'Continue'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {copy.body && <p className="text-sm text-slateish-600">{copy.body}</p>}

        {step === 'approved' && blockers.length > 0 && (
          <Alert variant="warning" title="This run still has items outstanding" icon={AlertTriangle}>
            <ul className="ml-4 list-disc space-y-0.5">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            <div className="mt-3">
              <Toggle
                checked={force}
                onChange={setForce}
                label="Approve anyway — recorded as forced"
              />
            </div>
          </Alert>
        )}

        {step === 'paid' && (
          <>
            <Field label="Pay date">
              <Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
            </Field>
            <Field
              label="Payment reference"
              hint="The transfer or batch reference. Stored on every payslip in the run."
            >
              <Input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="NEFT batch, UTR, cheque no."
              />
            </Field>
          </>
        )}

        {needsReason && (
          <Field label="Reason" required hint="Stays on the record.">
            <Textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why is this run being cancelled?"
            />
          </Field>
        )}
      </div>
    </Modal>
  );
}

function SendDialog({ open, data, onClose, onDone }) {
  const toast = useToast();
  const [channel, setChannel] = useState('email');
  const [resend, setResend] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (open) {
      setChannel('email');
      setResend(false);
      setResult(null);
    }
  }, [open]);

  if (!open || !data) return null;

  const submit = async () => {
    setSaving(true);
    try {
      const res = await payrollApi.distributeRun(data._id, { channel, resend });
      setResult(res.data);
      toast.success(
        `${res.data.sent} sent, ${res.data.failed} failed, ${res.data.skipped} skipped.`
      );
      await onDone();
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
      title="Send payslips"
      subtitle={`${data.periodLabel} · ${data.totals.employees} employee(s)`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {result ? 'Close' : 'Cancel'}
          </Button>
          {!result && (
            <Button icon={Send} onClick={submit} loading={saving}>
              Send
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <Alert variant="warning" title="This leaves the building">
          Each employee receives their own salary figures. There is no recall.
        </Alert>

        <Field label="Channel">
          <select
            className="input"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
          >
            {Object.entries(CHANNEL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {channel !== 'email' && (
          <p className="-mt-2 text-xs text-slateish-500">
            Only email is wired to a provider. Choosing another channel records the intent as
            skipped rather than claiming a delivery that did not happen.
          </p>
        )}

        <Toggle
          checked={resend}
          onChange={setResend}
          label="Include payslips that were already sent"
        />

        {result && (
          <div className="rounded-2xl bg-slateish-50 p-4">
            <div className="grid grid-cols-3 gap-3 text-center">
              {[
                ['Sent', result.sent, 'text-success'],
                ['Failed', result.failed, 'text-danger'],
                ['Skipped', result.skipped, 'text-amber-600'],
              ].map(([label, value, tone]) => (
                <div key={label}>
                  <p className={`text-2xl font-bold tnum ${tone}`}>{value}</p>
                  <p className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
                    {label}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-slateish-500">
              Every attempt — including the ones that were skipped for want of an address — is on
              the Distribution Logs tab.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ── one payslip, inside the run ──────────────────────────────────────── */

const EARNING_ROWS = [
  ['basic', 'Basic'],
  ['hra', 'House rent allowance'],
  ['conveyance', 'Conveyance'],
  ['medical', 'Medical'],
  ['specialAllowance', 'Special allowance'],
  ['otherAllowance', 'Other allowance'],
  ['overtime', 'Overtime'],
  ['bonus', 'Bonus / incentive'],
  ['arrears', 'Arrears'],
  ['reimbursements', 'Reimbursements'],
];

const DEDUCTION_ROWS = [
  ['pfEmployee', 'Provident fund'],
  ['esiEmployee', 'ESI'],
  ['professionalTax', 'Professional tax'],
  ['incomeTax', 'Income tax (TDS)'],
  ['loanRecovery', 'Loan / advance recovery'],
  ['lopDeduction', 'Loss of pay'],
  ['otherDeduction', 'Other deduction'],
];

/**
 * The payslip itself, editable while the run is still being built.
 *
 * Earnings and deductions are entered side by side because that is how a
 * payslip is read and checked. The totals under them update as you type, but
 * what gets saved is the components — the figures that come back are the
 * database's own arithmetic.
 */
function PayslipPanel({ open, payslip, runStatus, currency, onClose, onChanged }) {
  const toast = useToast();
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);

  const editable = ['draft', 'processing'].includes(runStatus) && payslip?.status === 'draft';

  useEffect(() => {
    if (!open || !payslip) return;
    setForm({
      ...Object.fromEntries(EARNING_ROWS.map(([k]) => [k, payslip.earnings[k] ?? 0])),
      ...Object.fromEntries(DEDUCTION_ROWS.map(([k]) => [k, payslip.deductions[k] ?? 0])),
      lopDays: payslip.attendance.lopDays,
      remarks: payslip.remarks || '',
    });
  }, [open, payslip]);

  if (!open || !payslip) return null;

  const nn = (v) => {
    const x = Number(v);
    return Number.isFinite(x) ? x : 0;
  };
  const gross = EARNING_ROWS.reduce((s, [k]) => s + nn(form[k]), 0);
  const deductions = DEDUCTION_ROWS.reduce((s, [k]) => s + nn(form[k]), 0);
  const net = gross - deductions;

  const save = async () => {
    setSaving(true);
    try {
      const payload = {
        ...Object.fromEntries(EARNING_ROWS.map(([k]) => [k, nn(form[k])])),
        ...Object.fromEntries(DEDUCTION_ROWS.map(([k]) => [k, nn(form[k])])),
        lopDays: nn(form.lopDays),
        remarks: form.remarks,
      };
      await payrollApi.updatePayslip(payslip._id, payload);
      toast.success(`Payslip ${payslip.payslipNo} updated.`);
      await onChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const setStatus = async (status) => {
    setSaving(true);
    try {
      await payrollApi.setPayslipStatus(payslip._id, { status });
      toast.success(`Payslip ${PAYSLIP_STATUS_LABELS[status].toLowerCase()}.`);
      await onChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const row = ([key, label]) => (
    <div key={key} className="flex items-center justify-between gap-3 py-1">
      <span className="text-[0.82rem] text-slateish-600">{label}</span>
      {editable ? (
        <Input
          type="number"
          min={0}
          step="0.01"
          className="w-32 text-right"
          value={form[key] ?? 0}
          onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        />
      ) : (
        <span className="text-[0.85rem] font-semibold tnum text-navy-900">
          {formatMoney(form[key] ?? 0, currency)}
        </span>
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Payslip ${payslip.payslipNo}`}
      subtitle={`${payslip.employeeName} · ${payslip.periodLabel}`}
      footer={
        <>
          <div className="flex-1" />
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Close
          </Button>
          {editable && (
            <>
              <Button variant="secondary" onClick={save} loading={saving}>
                Save figures
              </Button>
              <Button onClick={() => setStatus('finalized')} disabled={saving || net < 0}>
                Finalise
              </Button>
            </>
          )}
          {payslip.status === 'finalized' && ['draft', 'processing'].includes(runStatus) && (
            <Button variant="secondary" onClick={() => setStatus('draft')} loading={saving}>
              Back to draft
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill badgeClass={PAYSLIP_STATUS_BADGE[payslip.status]}>
            {PAYSLIP_STATUS_LABELS[payslip.status]}
          </StatusPill>
          <StatusPill badgeClass={DISTRIBUTION_STATUS_BADGE[payslip.distributionStatus]}>
            {DISTRIBUTION_STATUS_LABELS[payslip.distributionStatus]}
          </StatusPill>
          {payslip.isAdjusted && <Badge variant="warning">Adjusted by hand</Badge>}
        </div>

        <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slateish-50 p-3 sm:grid-cols-4">
          {[
            ['Working days', formatDays(payslip.attendance.workingDays)],
            ['Paid days', formatDays(payslip.attendance.paidDays)],
            ['Loss of pay', `${formatDays(payslip.attendance.lopDays)} day(s)`],
            ['Unmarked', `${formatDays(payslip.attendance.unmarkedDays)} day(s)`],
          ].map(([label, value]) => (
            <div key={label}>
              <p className="text-[0.68rem] font-bold uppercase tracking-wider text-slateish-400">
                {label}
              </p>
              <p className="mt-0.5 text-sm font-bold tnum text-navy-900">{value}</p>
            </div>
          ))}
        </div>

        {payslip.attendance.unmarkedDays > 0 && (
          <Alert variant="info" title="Days with no attendance record">
            {formatDays(payslip.attendance.unmarkedDays)} working day(s) have no attendance row.
            They were paid in full — a missing record is not treated as an absence.
          </Alert>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-slateish-200 p-3">
            <h4 className="mb-1 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
              Earnings
            </h4>
            {EARNING_ROWS.map(row)}
            <div className="mt-2 flex items-center justify-between border-t border-slateish-200 pt-2">
              <span className="text-[0.82rem] font-semibold text-slateish-600">Gross</span>
              <span className="text-sm font-bold tnum text-navy-900">
                {formatMoney(gross, currency)}
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-slateish-200 p-3">
            <h4 className="mb-1 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
              Deductions
            </h4>
            {DEDUCTION_ROWS.map(row)}
            <div className="mt-2 flex items-center justify-between border-t border-slateish-200 pt-2">
              <span className="text-[0.82rem] font-semibold text-slateish-600">Total</span>
              <span className="text-sm font-bold tnum text-navy-900">
                {formatMoney(deductions, currency)}
              </span>
            </div>
          </div>
        </div>

        <div
          className={`rounded-2xl p-4 ${net < 0 ? 'bg-danger-soft' : 'bg-navy-50'}`}
        >
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-navy-900">Net pay</span>
            <span
              className={`text-2xl font-bold tnum ${net < 0 ? 'text-danger-dark' : 'text-navy-900'}`}
            >
              {formatMoney(net, currency)}
            </span>
          </div>
          {net < 0 && (
            <p className="mt-2 text-xs text-danger-dark">
              Deductions exceed earnings this month. A payslip with a negative net cannot be
              finalised — correct the figures first.
            </p>
          )}
        </div>

        {editable && (
          <Field label="Remarks" hint="Appears on the payslip record, not in the email.">
            <Textarea
              rows={2}
              value={form.remarks || ''}
              onChange={(e) => setForm((f) => ({ ...f, remarks: e.target.value }))}
            />
          </Field>
        )}

        {!editable && payslip.status !== 'draft' && (
          <p className="text-xs text-slateish-500">
            {payslip.status === 'paid'
              ? 'This payslip is paid and is the record of what was transferred.'
              : 'Figures are locked. Move the payslip back to draft, or reopen the run, to change them.'}
          </p>
        )}
      </div>
    </Modal>
  );
}
