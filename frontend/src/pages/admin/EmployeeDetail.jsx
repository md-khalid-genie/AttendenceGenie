import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarCheck,
  CalendarPlus,
  Camera,
  Clock,
  Percent,
  Timer,
  UserX,
} from 'lucide-react';
import { attendanceApi, employeeApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Avatar,
  Button,
  Card,
  CardHeader,
  DetailRow,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingBlock,
  Modal,
  PageHeader,
  Select,
  StatCard,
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
  formatMinutes,
  formatPercent,
  formatTime,
  formatWorkingDays,
  todayKey,
} from '../../utils/format';

const MANUAL_STATUSES = ['present', 'late', 'half_day', 'absent', 'on_leave'];

export default function EmployeeDetail() {
  const { id } = useParams();
  const toast = useToast();
  const fileRef = useRef(null);

  const [employee, setEmployee] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState('');

  const [uploading, setUploading] = useState(false);

  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState({
    date: todayKey(),
    clockIn: '',
    clockOut: '',
    status: '',
    note: '',
  });
  const [manualErrors, setManualErrors] = useState({});
  const [manualAlert, setManualAlert] = useState('');
  const [savingManual, setSavingManual] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await employeeApi.get(id);
        if (!cancelled) setEmployee(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setEmployee(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  useEffect(() => {
    let cancelled = false;
    setSummaryLoading(true);
    setSummaryError('');
    (async () => {
      try {
        const res = await attendanceApi.summary({ employee: id });
        if (!cancelled) setSummary(res.data);
      } catch (err) {
        if (!cancelled) {
          setSummaryError(err.message);
          setSummary(null);
        }
      } finally {
        if (!cancelled) setSummaryLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  const uploadPhoto = useCallback(
    async (file) => {
      if (!file) return;
      setUploading(true);
      try {
        await employeeApi.uploadPhoto(id, file);
        toast.success('Profile photo updated.');
        setReloadKey((k) => k + 1);
      } catch (err) {
        toast.fromError(err);
      } finally {
        setUploading(false);
        if (fileRef.current) fileRef.current.value = '';
      }
    },
    [id, toast]
  );

  const saveManual = useCallback(async () => {
    setSavingManual(true);
    setManualErrors({});
    setManualAlert('');
    try {
      const payload = { employee: id, date: manual.date, note: manual.note.trim() };
      if (manual.clockIn) payload.clockIn = manual.clockIn;
      if (manual.clockOut) payload.clockOut = manual.clockOut;
      if (manual.status) payload.status = manual.status;
      await attendanceApi.manual(payload);
      toast.success(`Attendance recorded for ${formatDateKey(manual.date)}.`);
      setManualOpen(false);
      setManual({ date: todayKey(), clockIn: '', clockOut: '', status: '', note: '' });
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err.details && typeof err.details === 'object') setManualErrors(err.details);
      else setManualAlert(err.message);
    } finally {
      setSavingManual(false);
    }
  }, [id, manual, toast]);

  const backLink = (
    <Link to="/admin/employees" className="btn-secondary">
      <ArrowLeft size={16} />
      All employees
    </Link>
  );

  if (loading) {
    return (
      <>
        <PageHeader title="Employee" actions={backLink} />
        <LoadingBlock label="Loading the employee record…" />
      </>
    );
  }

  if (error) {
    return (
      <>
        <PageHeader title="Employee" actions={backLink} />
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        breadcrumb="Employees"
        title={employee.name}
        subtitle={`${employee.employeeId}${
          employee.designation ? ` · ${employee.designation}` : ''
        }`}
        actions={
          <>
            {backLink}
            <Button
              variant="primary"
              icon={CalendarPlus}
              onClick={() => {
                setManualErrors({});
                setManualAlert('');
                setManualOpen(true);
              }}
            >
              Record manual attendance
            </Button>
          </>
        }
      />

      {!employee.isActive && (
        <div className="mb-5">
          <Alert variant="warning" title="This employee is deactivated" icon={UserX}>
            They cannot mark attendance and their portal login is revoked. Re-activate them
            from the employee list.
          </Alert>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-1">
          <div className="flex flex-col items-center border-b border-slateish-200/70 p-5">
            {employee.profilePhoto ? (
              <AuthImage
                src={employee.profilePhoto}
                alt={employee.name}
                className="h-28 w-28 rounded-full object-cover"
              />
            ) : (
              <Avatar name={employee.name} size={112} />
            )}
            <p className="mt-3 text-base font-bold text-navy-900">{employee.name}</p>
            <p className="text-[0.8rem] text-slateish-500">
              {employee.department}
              {employee.designation ? ` · ${employee.designation}` : ''}
            </p>
            <div className="mt-2">
              <StatusPill badgeClass={employee.isActive ? 'badge-success' : 'badge-danger'}>
                {employee.isActive ? 'Active' : 'Inactive'}
              </StatusPill>
            </div>

            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => uploadPhoto(e.target.files?.[0])}
            />
            <Button
              variant="secondary"
              size="sm"
              icon={Camera}
              className="mt-4"
              loading={uploading}
              onClick={() => fileRef.current?.click()}
            >
              {employee.profilePhoto ? 'Replace photo' : 'Upload photo'}
            </Button>
          </div>

          <div className="px-5 py-2">
            <DetailRow label="Employee ID" mono>
              {employee.employeeId}
            </DetailRow>
            <DetailRow label="Mobile" mono>
              {employee.mobile}
            </DetailRow>
            <DetailRow label="Email">{employee.email || '—'}</DetailRow>
            <DetailRow label="Department">{employee.department || '—'}</DetailRow>
            <DetailRow label="Designation">{employee.designation || '—'}</DetailRow>
            <DetailRow label="Joined">
              {employee.joiningDate ? formatDateTime(employee.joiningDate) : '—'}
            </DetailRow>
            <DetailRow label="Portal login">
              {employee.user ? 'Linked' : 'None'}
            </DetailRow>
          </div>

          <div className="border-t border-slateish-200/70 px-5 py-2">
            <p className="mb-1 mt-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
              Office
            </p>
            <DetailRow label="Name">{employee.officeLocation?.name || '—'}</DetailRow>
            <DetailRow label="Address">{employee.officeLocation?.address || '—'}</DetailRow>
            {employee.officeLocation && (
              <>
                <DetailRow label="Coordinates" mono>
                  {employee.officeLocation.latitude}, {employee.officeLocation.longitude}
                </DetailRow>
                <DetailRow label="Geofence">
                  {employee.officeLocation.geofenceRadiusMeters} m
                </DetailRow>
                <DetailRow label="Timezone">{employee.officeLocation.timezone}</DetailRow>
              </>
            )}
          </div>

          <div className="border-t border-slateish-200/70 px-5 py-2 pb-4">
            <p className="mb-1 mt-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
              Shift
            </p>
            {employee.shift ? (
              <>
                <DetailRow label="Name">{employee.shift.name}</DetailRow>
                <DetailRow label="Hours">
                  {employee.shift.startTime} – {employee.shift.endTime}
                </DetailRow>
                <DetailRow label="Grace">{employee.shift.graceMinutes} min</DetailRow>
                <DetailRow label="Working days">
                  {formatWorkingDays(employee.shift.workingDays)}
                </DetailRow>
              </>
            ) : (
              <p className="py-2.5 text-[0.82rem] text-slateish-500">
                No shift assigned — the default shift applies.
              </p>
            )}
          </div>
        </Card>

        <div className="xl:col-span-2">
          <h2 className="mb-3 text-[0.95rem] font-bold text-navy-900">
            This month
            {summary && (
              <span className="ml-2 font-medium text-slateish-500">
                {formatDateKey(summary.from)} – {formatDateKey(summary.to)}
              </span>
            )}
          </h2>

          {summaryLoading ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <StatCard key={i} label="Loading" value="" loading />
              ))}
            </div>
          ) : summaryError ? (
            <Card>
              <ErrorState
                message={summaryError}
                onRetry={() => setReloadKey((k) => k + 1)}
              />
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Present days"
                value={summary.presentDays}
                sublabel={`of ${summary.scheduledDays} scheduled`}
                icon={CalendarCheck}
                tone="success"
              />
              <StatCard
                label="Late arrivals"
                value={summary.lateArrivals}
                sublabel={`${summary.halfDays} half day${summary.halfDays === 1 ? '' : 's'}`}
                icon={Clock}
                tone="warning"
              />
              <StatCard
                label="Absent / leave"
                value={`${summary.absentDays} / ${summary.leaveDays}`}
                sublabel={`${summary.holidays} holiday${summary.holidays === 1 ? '' : 's'}`}
                icon={UserX}
                tone="danger"
              />
              <StatCard
                label="Total hours"
                value={`${summary.totalWorkingHours}h`}
                sublabel={`avg ${formatMinutes(summary.averageWorkingMinutes)} per day`}
                icon={Timer}
                tone="navy"
              />
              <StatCard
                label="Attendance rate"
                value={formatPercent(summary.attendancePercentage)}
                icon={Percent}
                tone="accent"
              />
              {summary.pendingReview > 0 && (
                <StatCard
                  label="Pending review"
                  value={summary.pendingReview}
                  sublabel="Waiting on an admin decision"
                  icon={Clock}
                  tone="warning"
                />
              )}
            </div>
          )}

          <Card className="mt-5">
            <CardHeader
              title="Recent attendance"
              subtitle="Last 10 recorded days"
              icon={CalendarCheck}
              action={
                <Link
                  to={`/admin/attendance?employee=${employee._id}`}
                  className="btn-secondary btn-sm"
                >
                  View all
                </Link>
              }
            />
            {employee.recentAttendance.length === 0 ? (
              <EmptyState
                icon={CalendarCheck}
                title="No attendance recorded yet"
                message="Once they scan a QR code at the workplace, their days appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Clock in</th>
                      <th>Clock out</th>
                      <th>Working hours</th>
                      <th>Status</th>
                      <th>Verification</th>
                    </tr>
                  </thead>
                  <tbody>
                    {employee.recentAttendance.map((r) => (
                      <tr key={r._id}>
                        <td className="whitespace-nowrap tnum">
                          <Link
                            to={`/admin/attendance/${r._id}`}
                            className="font-semibold text-navy-900 hover:text-accent"
                          >
                            {formatDateKey(r.date, { withDay: true })}
                          </Link>
                        </td>
                        <td className="whitespace-nowrap tnum">
                          {r.clockIn?.time ? formatTime(r.clockIn.time) : '—'}
                        </td>
                        <td className="whitespace-nowrap tnum">
                          {r.clockOut?.time ? formatTime(r.clockOut.time) : '—'}
                        </td>
                        <td className="whitespace-nowrap tnum">
                          {formatMinutes(r.workingMinutes)}
                        </td>
                        <td>
                          <StatusPill badgeClass={STATUS_BADGE[r.status]}>
                            {STATUS_LABELS[r.status] || r.status}
                          </StatusPill>
                        </td>
                        <td>
                          <StatusPill badgeClass={VERIFICATION_BADGE[r.verificationStatus]}>
                            {VERIFICATION_LABELS[r.verificationStatus] ||
                              r.verificationStatus}
                          </StatusPill>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      </div>

      <Modal
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        title="Record manual attendance"
        subtitle={`${employee.name} · ${employee.employeeId}`}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setManualOpen(false)}
              disabled={savingManual}
            >
              Cancel
            </Button>
            <Button variant="primary" loading={savingManual} onClick={saveManual}>
              Record attendance
            </Button>
          </>
        }
      >
        <Alert variant="warning" title="This entry is admin-attested">
          A manual entry has no selfie, no workplace photo and no GPS fix — it records that
          you, as an administrator, vouch for these times. It is marked as manual in the
          record and in the audit log.
        </Alert>

        {manualAlert && (
          <div className="mt-4">
            <Alert variant="danger">{manualAlert}</Alert>
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Date" required error={manualErrors.date} className="sm:col-span-2">
            <Input
              type="date"
              value={manual.date}
              max={todayKey()}
              error={manualErrors.date}
              onChange={(e) => setManual((m) => ({ ...m, date: e.target.value }))}
            />
          </Field>
          <Field label="Clock in" error={manualErrors.clockIn} hint="24-hour HH:mm">
            <Input
              type="time"
              value={manual.clockIn}
              error={manualErrors.clockIn}
              onChange={(e) => setManual((m) => ({ ...m, clockIn: e.target.value }))}
            />
          </Field>
          <Field label="Clock out" error={manualErrors.clockOut} hint="24-hour HH:mm">
            <Input
              type="time"
              value={manual.clockOut}
              error={manualErrors.clockOut}
              onChange={(e) => setManual((m) => ({ ...m, clockOut: e.target.value }))}
            />
          </Field>
          <Field
            label="Status"
            error={manualErrors.status}
            className="sm:col-span-2"
            hint="Leave as derived to let the shift decide present or late from the clock-in time."
          >
            <Select
              value={manual.status}
              error={manualErrors.status}
              onChange={(e) => setManual((m) => ({ ...m, status: e.target.value }))}
            >
              <option value="">Derive from the times</option>
              {MANUAL_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Note" error={manualErrors.note} className="sm:col-span-2">
            <Textarea
              value={manual.note}
              error={manualErrors.note}
              maxLength={500}
              placeholder="Why is this being entered by hand? e.g. phone battery died at the gate."
              onChange={(e) => setManual((m) => ({ ...m, note: e.target.value }))}
            />
          </Field>
        </div>
      </Modal>
    </>
  );
}
