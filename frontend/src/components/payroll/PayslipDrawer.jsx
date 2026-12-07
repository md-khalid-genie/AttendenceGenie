import { useCallback, useEffect, useState } from 'react';
import { Send, Wallet } from 'lucide-react';
import { payrollApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Badge,
  Button,
  DetailRow,
  Field,
  Input,
  LoadingBlock,
  Modal,
  Select,
  StatusPill,
  Textarea,
} from '../ui';
import {
  CHANNEL_LABELS,
  DEDUCTION_LABELS,
  DISTRIBUTION_STATUS_BADGE,
  DISTRIBUTION_STATUS_LABELS,
  EARNING_LABELS,
  EMPLOYER_LABELS,
  LOG_STATUS_BADGE,
  LOG_STATUS_LABELS,
  PAYMENT_MODE_LABELS,
  PAYSLIP_STATUS_BADGE,
  PAYSLIP_STATUS_LABELS,
  formatDateKey,
  formatDateTime,
  formatDays,
  formatMoney,
} from '../../utils/format';

/**
 * One payslip, opened from the Payslips tab.
 *
 * Read-only on the figures by design: the place to change them is inside the
 * run they belong to, where the run's own state says whether changing them is
 * allowed at all. What this panel adds is the two things that belong to the
 * payslip rather than the run — recording its payment, and seeing every
 * attempt to deliver it.
 */
export default function PayslipDrawer({ open, payslipId, onClose, onChanged }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  const load = useCallback(async () => {
    if (!payslipId) return;
    setLoading(true);
    try {
      const res = await payrollApi.getPayslip(payslipId);
      setData(res.data);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payslipId]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const refresh = async () => {
    await load();
    onChanged?.();
  };

  if (!open) return null;

  const currency = data?.payrollRun?.currency || 'INR';
  const runStatus = data?.payrollRun?.status;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={data ? `Payslip ${data.payslipNo}` : 'Payslip'}
      subtitle={data ? `${data.employeeName} · ${data.periodLabel}` : 'Loading…'}
      footer={
        <>
          <div className="flex-1" />
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {data && data.status !== 'draft' && ['approved', 'paid'].includes(runStatus) && (
            <Button variant="secondary" icon={Send} onClick={() => setSendOpen(true)}>
              Send
            </Button>
          )}
          {data && data.status === 'finalized' && (
            <Button icon={Wallet} onClick={() => setPayOpen(true)}>
              Record payment
            </Button>
          )}
        </>
      }
    >
      {loading && !data ? (
        <LoadingBlock label="Loading payslip…" />
      ) : !data ? (
        <Alert variant="danger" title="Could not load this payslip." />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill badgeClass={PAYSLIP_STATUS_BADGE[data.status]}>
              {PAYSLIP_STATUS_LABELS[data.status]}
            </StatusPill>
            <StatusPill badgeClass={DISTRIBUTION_STATUS_BADGE[data.distributionStatus]}>
              {DISTRIBUTION_STATUS_LABELS[data.distributionStatus]}
            </StatusPill>
            {data.isAdjusted && <Badge variant="warning">Adjusted by hand</Badge>}
            <span className="font-mono text-xs text-slateish-500">
              {data.payrollRun?.runCode}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            <DetailRow label="Employee">
              {data.employeeName} · {data.employeeId}
            </DetailRow>
            <DetailRow label="Department">{data.department || '—'}</DetailRow>
            <DetailRow label="Designation">{data.designation || '—'}</DetailRow>
            <DetailRow label="Period">{data.periodLabel}</DetailRow>
            <DetailRow label="Payment mode">{PAYMENT_MODE_LABELS[data.paymentMode]}</DetailRow>
            <DetailRow label="Reference" mono>
              {data.paymentReference || '—'}
            </DetailRow>
            <DetailRow label="Paid on">
              {data.paidOn ? formatDateKey(data.paidOn) : '—'}
            </DetailRow>
            <DetailRow label="Finalised by">{data.finalizedBy?.name || '—'}</DetailRow>
          </div>

          <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slateish-50 p-3 sm:grid-cols-4">
            {[
              ['Working days', formatDays(data.attendance.workingDays)],
              ['Paid days', formatDays(data.attendance.paidDays)],
              ['Loss of pay', formatDays(data.attendance.lopDays)],
              ['Unmarked', formatDays(data.attendance.unmarkedDays)],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-[0.68rem] font-bold uppercase tracking-wider text-slateish-400">
                  {label}
                </p>
                <p className="mt-0.5 text-sm font-bold tnum text-navy-900">{value}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Column
              title="Earnings"
              rows={Object.entries(EARNING_LABELS)
                .map(([k, label]) => [label, data.earnings[k]])
                .filter(([, v]) => Number(v) > 0)}
              total={['Gross earnings', data.totals.gross]}
              currency={currency}
            />
            <Column
              title="Deductions"
              rows={Object.entries(DEDUCTION_LABELS)
                .map(([k, label]) => [label, data.deductions[k]])
                .filter(([, v]) => Number(v) > 0)}
              total={['Total deductions', data.totals.deductions]}
              currency={currency}
            />
          </div>

          <div className="rounded-2xl bg-navy-50 p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-navy-900">Net pay</span>
              <span className="text-2xl font-bold tnum text-navy-900">
                {formatMoney(data.totals.net, currency)}
              </span>
            </div>
            <p className="mt-1 text-xs text-slateish-500">
              Cost to company this month, including employer contributions:{' '}
              {formatMoney(data.totals.ctc, currency)}.
            </p>
          </div>

          {(Number(data.employer.pfEmployer) > 0 || Number(data.employer.esiEmployer) > 0) && (
            <Column
              title="Employer contributions — not deducted from the employee"
              rows={Object.entries(EMPLOYER_LABELS)
                .map(([k, label]) => [label, data.employer[k]])
                .filter(([, v]) => Number(v) > 0)}
              currency={currency}
            />
          )}

          {data.remarks && (
            <Alert variant="info" title="Remarks">
              {data.remarks}
            </Alert>
          )}

          <DeliveryHistory rows={data.distributionLogs || []} />
        </div>
      )}

      <PaymentDialog
        open={payOpen}
        payslip={data}
        currency={currency}
        onClose={() => setPayOpen(false)}
        onDone={refresh}
      />

      <SendOneDialog
        open={sendOpen}
        payslip={data}
        onClose={() => setSendOpen(false)}
        onDone={refresh}
      />
    </Modal>
  );
}

function Column({ title, rows, total, currency }) {
  return (
    <div className="rounded-2xl border border-slateish-200 p-3">
      <h4 className="mb-1 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
        {title}
      </h4>
      {rows.length === 0 ? (
        <p className="py-2 text-[0.82rem] text-slateish-400">None</p>
      ) : (
        rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 py-1">
            <span className="text-[0.82rem] text-slateish-600">{label}</span>
            <span className="text-[0.85rem] font-semibold tnum text-navy-900">
              {formatMoney(value, currency)}
            </span>
          </div>
        ))
      )}
      {total && (
        <div className="mt-2 flex items-center justify-between border-t border-slateish-200 pt-2">
          <span className="text-[0.82rem] font-semibold text-slateish-600">{total[0]}</span>
          <span className="text-sm font-bold tnum text-navy-900">
            {formatMoney(total[1], currency)}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Every attempt, including the ones that went nowhere. "Skipped — no email
 * address on file" is the answer to a question somebody will ask, and it is
 * only an answer if it was recorded at the time.
 */
function DeliveryHistory({ rows }) {
  if (!rows.length) {
    return (
      <div className="rounded-2xl border border-dashed border-slateish-300 p-4 text-center">
        <p className="text-sm font-medium text-slateish-600">Not sent yet</p>
        <p className="mt-1 text-xs text-slateish-500">
          Payslips go out once the run they belong to is approved.
        </p>
      </div>
    );
  }
  return (
    <div>
      <h4 className="mb-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
        Delivery history
      </h4>
      <div className="space-y-2">
        {rows.map((r) => (
          <div
            key={r._id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slateish-200 px-3 py-2"
          >
            <div className="min-w-0">
              <p className="text-[0.82rem] font-medium text-navy-900">
                {CHANNEL_LABELS[r.channel] || r.channel}
                {r.recipient ? ` → ${r.recipient}` : ''}
              </p>
              <p className="text-xs text-slateish-500">
                {formatDateTime(r.createdAt)}
                {r.requestedBy?.name ? ` · ${r.requestedBy.name}` : ''}
                {r.error ? ` · ${r.error}` : ''}
              </p>
            </div>
            <StatusPill badgeClass={LOG_STATUS_BADGE[r.status]}>
              {LOG_STATUS_LABELS[r.status]}
            </StatusPill>
          </div>
        ))}
      </div>
    </div>
  );
}

function PaymentDialog({ open, payslip, currency, onClose, onDone }) {
  const toast = useToast();
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [mode, setMode] = useState('bank_transfer');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !payslip) return;
    setReference(payslip.paymentReference || '');
    setPaidOn(payslip.paidOn || new Date().toISOString().slice(0, 10));
    setMode(payslip.paymentMode || 'bank_transfer');
    setRemarks('');
  }, [open, payslip]);

  if (!open || !payslip) return null;

  const submit = async () => {
    setSaving(true);
    try {
      await payrollApi.setPayslipStatus(payslip._id, {
        status: 'paid',
        paymentMode: mode,
        paymentReference: reference.trim(),
        paidOn,
        ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
      });
      toast.success(`Payslip ${payslip.payslipNo} marked paid.`);
      onClose();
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
      size="sm"
      title="Record this payment"
      subtitle={`${payslip.employeeName} · ${formatMoney(payslip.totals.net, currency)}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving} disabled={!reference.trim()}>
            Mark paid
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field
          label="Payment reference"
          required
          hint="A payslip marked paid with nothing to trace it to is not evidence of anything."
        >
          <Input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="UTR, cheque no., transaction id"
          />
        </Field>
        <Field label="Paid on">
          <Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </Field>
        <Field label="Payment mode">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>
            {Object.entries(PAYMENT_MODE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Remarks">
          <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function SendOneDialog({ open, payslip, onClose, onDone }) {
  const toast = useToast();
  const [channel, setChannel] = useState('email');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setChannel('email');
  }, [open]);

  if (!open || !payslip) return null;

  const submit = async () => {
    setSaving(true);
    try {
      const res = await payrollApi.distributePayslip(payslip._id, { channel });
      const outcome = res.data.outcome;
      if (outcome === 'sent') toast.success('Payslip sent.');
      else if (outcome === 'skipped') toast.error('Nothing was sent — see the delivery history.');
      else toast.error('Delivery failed — see the delivery history for the reason.');
      onClose();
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
      size="sm"
      title="Send this payslip"
      subtitle={payslip.employeeName}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button icon={Send} onClick={submit} loading={saving}>
            Send
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Channel">
          <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
            {Object.entries(CHANNEL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <p className="text-xs text-slateish-500">
          The attempt is logged whatever happens — sent, failed, or skipped for want of an
          address.
        </p>
      </div>
    </Modal>
  );
}
