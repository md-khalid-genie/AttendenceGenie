import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock,
  CalendarCheck,
  CalendarDays,
  CalendarX,
  Camera,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock,
  Hourglass,
  MapPin,
  Percent,
  PlaneTakeoff,
  QrCode,
  ShieldCheck,
  Smartphone,
  Timer,
} from 'lucide-react';
import { dashboardApi } from '../../services/api';
import {
  Alert,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  ProgressBar,
  StatCard,
  StatusPill,
} from '../../components/ui';
import {
  LEAVE_TYPE_LABELS,
  STATUS_BADGE,
  STATUS_LABELS,
  VERIFICATION_BADGE,
  VERIFICATION_LABELS,
  formatDateKey,
  formatMinutes,
  formatPercent,
} from '../../utils/format';

/** The scan instructions, keyed by what the employee has to do next. */
const NEXT_ACTION_COPY = {
  clock_in: {
    title: 'Scan the QR code at your workplace to clock in',
    body: 'Attendance can only be marked by scanning the code displayed at your workplace. Your phone camera opens the verification page directly — there is nothing to start from here.',
  },
  clock_out: {
    title: 'Scan the QR code again to clock out',
    body: 'You are clocked in. When you finish for the day, scan the code displayed at your workplace once more to record your clock-out.',
  },
  complete: {
    title: 'Your day is complete',
    body: 'Both your clock-in and clock-out are recorded for today. Nothing further is needed.',
  },
};

const VERIFY_STEPS = [
  { icon: Smartphone, text: 'Confirm the one-time code sent to your registered mobile number' },
  { icon: Camera, text: 'Take a live selfie — photos from your gallery are not accepted' },
  { icon: QrCode, text: 'Photograph your surroundings so they can be matched to the workplace' },
  { icon: MapPin, text: 'Allow location access so the GPS fix can be checked against the geofence' },
];

export default function EmployeeDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const res = await dashboardApi.employee();
      if (signal?.cancelled) return;
      setData(res.data);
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

  if (loading && !data) {
    return (
      <>
        <PageHeader title="My Dashboard" subtitle="Your attendance at a glance." />
        <Card>
          <LoadingBlock label="Loading your dashboard…" />
        </Card>
      </>
    );
  }

  if (error) {
    return (
      <>
        <PageHeader title="My Dashboard" />
        <Card>
          <ErrorState message={error} onRetry={() => load()} />
        </Card>
      </>
    );
  }

  if (!data) return null;

  const { employee, today, month, recentAttendance, leaveRequests, corrections, upcomingHolidays } =
    data;

  return (
    <>
      <PageHeader
        title={`Welcome, ${String(employee.name || '').split(' ')[0] || 'there'}`}
        subtitle={[employee.designation, employee.department].filter(Boolean).join(' · ')}
        actions={
          <Link to="/employee/attendance">
            <Button variant="secondary" icon={CalendarDays}>
              My attendance
            </Button>
          </Link>
        }
      />

      <IdentityStrip employee={employee} />

      {today.verificationStatus === 'pending_review' && (
        <div className="mt-5">
          <Alert variant="warning" title="Awaiting confirmation" icon={Hourglass}>
            Today&apos;s attendance is recorded, but the workplace photo did not match closely
            enough to confirm automatically. An administrator will review it — you do not need to
            scan again.
          </Alert>
        </div>
      )}

      <div className="mt-5 grid gap-5 xl:grid-cols-3">
        <TodayCard today={today} shift={employee.shift} className="xl:col-span-2" />
        <ScanInstructions nextAction={today.nextAction} />
      </div>

      <h2 className="mb-3 mt-8 text-sm font-bold uppercase tracking-wider text-slateish-400">
        This month
      </h2>
      <MonthStats month={month} />

      <div className="mt-5 grid gap-5 xl:grid-cols-3">
        <RecentAttendance records={recentAttendance} className="xl:col-span-2" />

        {/* min-w-0: a grid item defaults to min-width:auto, so without this the
            track stretches to the widest card's min-content and scrolls the
            whole page sideways on a phone. */}
        <div className="min-w-0 space-y-5">
          <LeaveCard requests={leaveRequests} />
          <CorrectionCard requests={corrections} />
          <HolidayCard holidays={upcomingHolidays} />
        </div>
      </div>
    </>
  );
}

/* ── Identity ─────────────────────────────────────────────────────────── */

function IdentityStrip({ employee }) {
  const rows = [
    { label: 'Employee ID', value: employee.employeeId },
    { label: 'Department', value: employee.department },
    { label: 'Designation', value: employee.designation },
    { label: 'Office', value: employee.office?.name },
  ].filter((r) => r.value);

  if (!rows.length) return null;

  return (
    <Card className="divide-y divide-slateish-200/70 sm:grid sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4">
      {rows.map((row) => (
        <div key={row.label} className="px-5 py-4 lg:border-r lg:border-slateish-200/70 lg:last:border-r-0">
          <p className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
            {row.label}
          </p>
          <p className="mt-1 truncate text-sm font-semibold text-navy-900" title={row.value}>
            {row.value}
          </p>
        </div>
      ))}
    </Card>
  );
}

/* ── Today ────────────────────────────────────────────────────────────── */

function TodayCard({ today, shift, className = '' }) {
  const ticking = Boolean(today.hasClockIn && !today.hasClockOut);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // The server sends live minutes as of the response; keep counting from there
  // so an open day reads as a running clock rather than a frozen number.
  useEffect(() => {
    setElapsedSeconds(0);
    if (!ticking) return undefined;
    const id = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [ticking, today.workingMinutes]);

  const totalSeconds = (today.workingMinutes || 0) * 60 + elapsedSeconds;
  const clock = useMemo(() => {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return { h, m: String(m).padStart(2, '0'), s: String(s).padStart(2, '0') };
  }, [totalSeconds]);

  const stateLabel = !today.hasClockIn
    ? 'Not clocked in yet'
    : !today.hasClockOut
    ? `Clocked in at ${today.clockInTime}`
    : 'Day complete';

  return (
    <Card className={`overflow-hidden ${className}`}>
      <div className="flex flex-col gap-4 border-b border-slateish-200/70 bg-navy-900 px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-[0.7rem] font-bold uppercase tracking-wider text-navy-300">Today</p>
          <p className="mt-1 text-lg font-bold text-white">{formatDateKey(today.date, { withDay: true })}</p>
          <p className="mt-1 flex items-center gap-2 text-sm font-medium text-navy-100">
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                !today.hasClockIn
                  ? 'bg-slateish-400'
                  : today.hasClockOut
                  ? 'bg-accent'
                  : 'bg-success'
              }`}
            />
            {stateLabel}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {today.status && (
            <StatusPill badgeClass={STATUS_BADGE[today.status]}>
              {STATUS_LABELS[today.status] || today.status}
            </StatusPill>
          )}
          {today.verificationStatus && (
            <StatusPill badgeClass={VERIFICATION_BADGE[today.verificationStatus]}>
              {VERIFICATION_LABELS[today.verificationStatus] || today.verificationStatus}
            </StatusPill>
          )}
        </div>
      </div>

      <div className="grid divide-y divide-slateish-200/70 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <TodayCell icon={Clock} label="Clock in" value={today.clockInTime || '—'} />
        <TodayCell icon={Clock} label="Clock out" value={today.clockOutTime || '—'} />
        <TodayCell
          icon={Timer}
          label={ticking ? 'Working time (live)' : 'Working time'}
          value={
            ticking ? (
              <span className="tnum">
                {clock.h}h {clock.m}m <span className="text-slateish-400">{clock.s}s</span>
              </span>
            ) : (
              today.workingHoursLabel || formatMinutes(today.workingMinutes)
            )
          }
        />
      </div>

      {shift && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-slateish-200/70 bg-slateish-50 px-5 py-3.5">
          <p className="text-[0.8rem] text-slateish-600">
            Shift{' '}
            <span className="font-semibold text-navy-900">{shift.name}</span>{' '}
            <span className="tnum font-semibold text-navy-900">
              {shift.startTime} – {shift.endTime}
            </span>
          </p>
          {shift.graceMinutes != null && (
            <p className="text-[0.8rem] text-slateish-500">
              {shift.graceMinutes} min grace period
            </p>
          )}
          <Link
            to="/employee/shift"
            className="ml-auto inline-flex items-center gap-1 text-[0.8rem] font-semibold text-accent hover:text-accent-dark"
          >
            Shift details <ChevronRight size={14} />
          </Link>
        </div>
      )}
    </Card>
  );
}

function TodayCell({ icon: Icon, label, value }) {
  return (
    <div className="px-5 py-4">
      <p className="flex items-center gap-1.5 text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
        <Icon size={13} />
        {label}
      </p>
      <p className="mt-1.5 text-xl font-bold tnum text-navy-900">{value}</p>
    </div>
  );
}

function ScanInstructions({ nextAction }) {
  const copy = NEXT_ACTION_COPY[nextAction] || NEXT_ACTION_COPY.clock_in;
  const done = nextAction === 'complete';

  return (
    <Card className="flex flex-col p-5">
      <span
        className={`flex h-11 w-11 items-center justify-center rounded-2xl ${
          done ? 'bg-success-soft text-success-dark' : 'bg-accent-soft text-accent-dark'
        }`}
      >
        {done ? <CheckCircle2 size={21} /> : <QrCode size={21} />}
      </span>
      <h3 className="mt-3.5 text-base font-bold text-navy-900 text-balance">{copy.title}</h3>
      <p className="mt-1.5 text-[0.85rem] leading-relaxed text-slateish-500">{copy.body}</p>

      {!done && (
        <>
          <p className="mt-5 text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
            What the scan will ask for
          </p>
          <ul className="mt-2.5 space-y-2.5">
            {VERIFY_STEPS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex gap-2.5 text-[0.82rem] leading-snug text-slateish-600">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-navy-50 text-navy-700">
                  <Icon size={13} />
                </span>
                {text}
              </li>
            ))}
          </ul>
          <p className="mt-4 flex items-start gap-2 rounded-xl bg-slateish-50 px-3 py-2.5 text-[0.78rem] leading-relaxed text-slateish-500">
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-slateish-400" />
            Missed a scan? Ask for a correction instead of scanning late.
          </p>
          <Link to="/employee/corrections" className="mt-3">
            <Button variant="secondary" size="sm" block icon={ClipboardList}>
              Request a correction
            </Button>
          </Link>
        </>
      )}
    </Card>
  );
}

/* ── Month ────────────────────────────────────────────────────────────── */

function MonthStats({ month }) {
  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard
          label="Present days"
          value={month.presentDays}
          sublabel={`of ${month.scheduledDays} scheduled so far`}
          icon={CalendarCheck}
          tone="success"
        />
        <StatCard label="Absent days" value={month.absentDays} icon={CalendarX} tone="danger" />
        <StatCard
          label="Late arrivals"
          value={month.lateArrivals}
          icon={AlarmClock}
          tone="warning"
        />
        <StatCard
          label="Total working hours"
          value={`${month.totalWorkingHours}h`}
          sublabel={`${formatMinutes(month.averageWorkingMinutes)} average per day worked`}
          icon={Timer}
          tone="accent"
        />
        <StatCard
          label="Leave days"
          value={month.leaveDays}
          sublabel={`${month.holidays} holiday${month.holidays === 1 ? '' : 's'} this month`}
          icon={PlaneTakeoff}
          tone="navy"
        />
        <Card className="p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
                Attendance percentage
              </p>
              <p className="mt-1.5 text-2xl font-bold tnum text-navy-900">
                {formatPercent(month.attendancePercentage)}
              </p>
            </div>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-navy-50 text-navy-700">
              <Percent size={20} />
            </span>
          </div>
          <div className="mt-3">
            <ProgressBar
              value={month.attendancePercentage}
              tone={
                month.attendancePercentage >= 90
                  ? 'success'
                  : month.attendancePercentage >= 75
                  ? 'warning'
                  : 'danger'
              }
            />
          </div>
          <p className="mt-2 text-[0.78rem] text-slateish-500">
            Half days count as half a day towards this figure.
          </p>
        </Card>
      </div>
      {month.pendingReview > 0 && (
        <p className="mt-3 text-[0.8rem] text-slateish-500">
          {month.pendingReview} day{month.pendingReview === 1 ? '' : 's'} this month{' '}
          {month.pendingReview === 1 ? 'is' : 'are'} still waiting for an administrator to confirm
          the verification photos.
        </p>
      )}
    </>
  );
}

/* ── Recent attendance ────────────────────────────────────────────────── */

function RecentAttendance({ records, className = '' }) {
  return (
    // min-w-0 is load-bearing: as a grid item this card defaults to
    // min-width:auto, so it would stretch to the table's intrinsic width and
    // push the whole page into horizontal scroll instead of letting the inner
    // overflow-x-auto do its job.
    <Card className={`min-w-0 overflow-hidden ${className}`}>
      <CardHeader
        title="Recent attendance"
        subtitle="Your last 10 recorded days"
        icon={CalendarDays}
        action={
          <Link to="/employee/attendance">
            <Button variant="ghost" size="sm" iconRight={ChevronRight}>
              View all
            </Button>
          </Link>
        }
      />
      {!records?.length ? (
        <EmptyState
          icon={CalendarDays}
          title="No attendance recorded yet"
          message="Your days will appear here once you have scanned the QR code at your workplace."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Clock in</th>
                <th>Clock out</th>
                <th>Hours</th>
                <th>Status</th>
                <th>Verification</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap font-semibold text-navy-900">
                    {formatDateKey(r.date, { withDay: true, withYear: false })}
                  </td>
                  <td className="tnum whitespace-nowrap">{r.clockInTime || '—'}</td>
                  <td className="tnum whitespace-nowrap">{r.clockOutTime || '—'}</td>
                  <td className="tnum whitespace-nowrap">{r.workingHoursLabel}</td>
                  <td>
                    <StatusPill badgeClass={STATUS_BADGE[r.status]}>
                      {STATUS_LABELS[r.status] || r.status}
                    </StatusPill>
                  </td>
                  <td>
                    <StatusPill badgeClass={VERIFICATION_BADGE[r.verificationStatus]}>
                      {VERIFICATION_LABELS[r.verificationStatus] || r.verificationStatus}
                    </StatusPill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/* ── Side cards ───────────────────────────────────────────────────────── */

const REQUEST_BADGE = {
  pending: 'badge-warning',
  approved: 'badge-success',
  rejected: 'badge-danger',
  cancelled: 'badge-neutral',
};

const REQUEST_LABEL = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

/** Leave dates come back as full ISO timestamps, so reduce them to a day key. */
const dayKeyOf = (iso) => (iso ? String(iso).slice(0, 10) : '');

function LeaveCard({ requests }) {
  const pending = requests?.filter((r) => r.status === 'pending').length || 0;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Leave requests"
        subtitle={pending ? `${pending} awaiting a decision` : 'Your most recent requests'}
        icon={PlaneTakeoff}
        action={
          <Link to="/employee/leaves">
            <Button variant="ghost" size="sm" iconRight={ChevronRight}>
              Open
            </Button>
          </Link>
        }
      />
      {!requests?.length ? (
        <EmptyState
          icon={PlaneTakeoff}
          title="No leave requested"
          message="Apply for leave and track its approval here."
          action={
            <Link to="/employee/leaves">
              <Button size="sm">Request leave</Button>
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-slateish-100">
          {requests.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <p className="truncate text-[0.85rem] font-semibold text-navy-900">
                  {LEAVE_TYPE_LABELS[r.type] || r.type}
                </p>
                <p className="mt-0.5 text-[0.78rem] tnum text-slateish-500">
                  {formatDateKey(dayKeyOf(r.fromDate), { withYear: false })} –{' '}
                  {formatDateKey(dayKeyOf(r.toDate), { withYear: false })} · {r.days} day
                  {r.days === 1 ? '' : 's'}
                </p>
              </div>
              <StatusPill badgeClass={REQUEST_BADGE[r.status]}>
                {REQUEST_LABEL[r.status] || r.status}
              </StatusPill>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function CorrectionCard({ requests }) {
  const pending = requests?.filter((r) => r.status === 'pending').length || 0;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Correction requests"
        subtitle={pending ? `${pending} awaiting a decision` : 'Your most recent requests'}
        icon={ClipboardList}
        action={
          <Link to="/employee/corrections">
            <Button variant="ghost" size="sm" iconRight={ChevronRight}>
              Open
            </Button>
          </Link>
        }
      />
      {!requests?.length ? (
        <EmptyState
          icon={ClipboardList}
          title="No corrections requested"
          message="If you ever miss a scan, ask for that day to be corrected."
          action={
            <Link to="/employee/corrections">
              <Button size="sm">Request a correction</Button>
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-slateish-100">
          {requests.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <p className="text-[0.85rem] font-semibold tnum text-navy-900">
                  {formatDateKey(r.date, { withDay: true })}
                </p>
                {r.reason && (
                  <p className="mt-0.5 truncate text-[0.78rem] text-slateish-500" title={r.reason}>
                    {r.reason}
                  </p>
                )}
              </div>
              <StatusPill badgeClass={REQUEST_BADGE[r.status]}>
                {REQUEST_LABEL[r.status] || r.status}
              </StatusPill>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const HOLIDAY_BADGE = { public: 'badge-info', optional: 'badge-neutral', company: 'badge-success' };
const HOLIDAY_LABEL = { public: 'Public', optional: 'Optional', company: 'Company' };

function HolidayCard({ holidays }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Upcoming holidays"
        icon={CalendarCheck}
        action={
          <Link to="/employee/holidays">
            <Button variant="ghost" size="sm" iconRight={ChevronRight}>
              Open
            </Button>
          </Link>
        }
      />
      {!holidays?.length ? (
        <EmptyState
          icon={CalendarCheck}
          title="No holidays ahead"
          message="Nothing is scheduled yet. The full calendar lists every holiday for the year."
          action={
            <Link to="/employee/holidays">
              <Button variant="secondary" size="sm">
                Open the calendar
              </Button>
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-slateish-100">
          {holidays.map((h) => (
            <li key={h.id} className="flex items-start justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <p className="truncate text-[0.85rem] font-semibold text-navy-900">{h.name}</p>
                <p className="mt-0.5 text-[0.78rem] tnum text-slateish-500">
                  {formatDateKey(h.date, { withDay: true })}
                </p>
              </div>
              <StatusPill badgeClass={HOLIDAY_BADGE[h.type] || 'badge-neutral'}>
                {HOLIDAY_LABEL[h.type] || h.type}
              </StatusPill>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
