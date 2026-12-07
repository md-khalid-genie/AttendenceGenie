import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Percent,
  QrCode,
  Timer,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import { dashboardApi } from '../../services/api';
import { useSocket } from '../../hooks/useSocket';
import {
  Avatar,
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
  STATUS_BADGE,
  STATUS_LABELS,
  VERIFICATION_BADGE,
  VERIFICATION_LABELS,
  formatDateKey,
} from '../../utils/format';

const CHART = {
  navy: '#0B2545',
  accent: '#2E7DF7',
  success: '#1A9E5F',
  warning: '#D98500',
  danger: '#D43D3D',
};

export default function AdminDashboard() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) {
      setLoading(true);
      setError('');
    }
    try {
      const res = await dashboardApi.admin();
      return { ok: true, data: res.data };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await load();
      if (cancelled) return;
      if (result.ok) setData(result.data);
      else setError(result.message);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  // A live punch changes almost every number on this page, so re-pull the
  // whole overview rather than patching individual counters.
  const refreshQuietly = useCallback(async () => {
    const result = await load({ quiet: true });
    if (result.ok) setData(result.data);
  }, [load]);

  useSocket({
    'attendance:clock_in': refreshQuietly,
    'attendance:clock_out': refreshQuietly,
  });

  const retry = async () => {
    setLoading(true);
    setError('');
    const result = await load();
    if (result.ok) setData(result.data);
    else setError(result.message);
    setLoading(false);
  };

  if (loading) {
    return (
      <>
        <PageHeader title="Admin Dashboard" subtitle="Today at a glance." />
        <LoadingBlock label="Loading today's attendance…" />
      </>
    );
  }

  if (error) {
    return (
      <>
        <PageHeader title="Admin Dashboard" subtitle="Today at a glance." />
        <Card>
          <ErrorState message={error} onRetry={retry} />
        </Card>
      </>
    );
  }

  const k = data.kpis;

  return (
    <>
      <PageHeader
        title="Admin Dashboard"
        subtitle={`Live attendance for ${formatDateKey(data.date, { withDay: true })}.`}
        actions={
          <>
            <Link to="/admin/approvals" className="btn-secondary">
              <CheckCircle2 size={16} />
              Review queue
            </Link>
            <Link to="/admin/qr" className="btn-primary">
              <QrCode size={16} />
              Attendance QR
            </Link>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total employees"
          value={k.totalEmployees}
          sublabel={`${k.activeEmployees} active`}
          icon={Users}
          tone="navy"
        />
        <StatCard
          label="Present today"
          value={k.presentToday}
          sublabel={`${k.stillInOffice} still in office`}
          icon={UserCheck}
          tone="success"
        />
        <StatCard
          label="Absent today"
          value={k.absentToday}
          sublabel={`${k.onLeaveToday} on approved leave`}
          icon={UserX}
          tone="danger"
        />
        <StatCard
          label="Late today"
          value={k.lateToday}
          sublabel={`${k.monthLateArrivals} this month`}
          icon={Clock}
          tone="warning"
        />
        <StatCard
          label="Pending verification"
          value={k.pendingVerification}
          sublabel="Open the review queue"
          icon={AlertTriangle}
          tone={k.pendingVerification > 0 ? 'warning' : 'neutral'}
          onClick={() => navigate('/admin/approvals')}
        />
        <StatCard
          label="Active QR codes"
          value={k.activeQrCodes}
          sublabel={`${k.offices} active office${k.offices === 1 ? '' : 's'}`}
          icon={QrCode}
          tone="accent"
        />
        <StatCard
          label="Today's working hours"
          value={`${k.todayWorkingHours}h`}
          sublabel={`${k.monthWorkingHours}h this month`}
          icon={Timer}
          tone="navy"
        />
        <StatCard
          label="Attendance rate today"
          value={`${k.attendanceRateToday}%`}
          sublabel={`${k.presentToday} of ${k.activeEmployees} active`}
          icon={Percent}
          tone="accent"
        />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Last 7 days"
            subtitle="Present, late and half-day records per day"
            icon={Activity}
          />
          <div className="p-5 pt-4">
            {data.trend.length === 0 ? (
              <EmptyState
                icon={Activity}
                title="No attendance yet"
                message="Once employees start clocking in, the weekly trend appears here."
              />
            ) : (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={data.trend}
                    margin={{ top: 8, right: 8, bottom: 0, left: -18 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E4E9F0" vertical={false} />
                    <XAxis
                      dataKey="dayLabel"
                      tick={{ fill: '#64748B', fontSize: 12 }}
                      axisLine={{ stroke: '#E4E9F0' }}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fill: '#64748B', fontSize: 12 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        borderRadius: 12,
                        border: '1px solid #E4E9F0',
                        fontSize: 13,
                      }}
                      labelFormatter={(label, payload) =>
                        payload?.[0]?.payload?.date
                          ? formatDateKey(payload[0].payload.date, { withDay: true })
                          : label
                      }
                    />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                    <Area
                      type="monotone"
                      dataKey="present"
                      name="Present"
                      stroke={CHART.navy}
                      fill={CHART.navy}
                      fillOpacity={0.12}
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="late"
                      name="Late"
                      stroke={CHART.warning}
                      fill={CHART.warning}
                      fillOpacity={0.12}
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="halfDay"
                      name="Half day"
                      stroke={CHART.accent}
                      fill={CHART.accent}
                      fillOpacity={0.1}
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="By department"
            subtitle="Today's records"
            icon={CalendarCheck}
          />
          {data.byDepartment.length === 0 ? (
            <EmptyState
              icon={CalendarCheck}
              title="Nothing recorded today"
              message="Department figures fill in as attendance comes through."
            />
          ) : (
            <>
              <div className="h-56 w-full px-3 pt-4">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.byDepartment}
                    margin={{ top: 4, right: 8, bottom: 0, left: -20 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E4E9F0" vertical={false} />
                    <XAxis
                      dataKey="department"
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={{ stroke: '#E4E9F0' }}
                      tickLine={false}
                      interval={0}
                      height={48}
                      angle={-25}
                      textAnchor="end"
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        borderRadius: 12,
                        border: '1px solid #E4E9F0',
                        fontSize: 13,
                      }}
                    />
                    <Bar
                      dataKey="present"
                      name="Present"
                      fill={CHART.navy}
                      radius={[6, 6, 0, 0]}
                      maxBarSize={38}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <ul className="space-y-3 border-t border-slateish-200/70 p-5">
                {data.byDepartment.map((d) => (
                  <li key={d.department}>
                    <div className="mb-1.5 flex items-center justify-between gap-3">
                      <span className="truncate text-[0.82rem] font-semibold text-navy-900">
                        {d.department}
                      </span>
                      <span className="shrink-0 text-[0.78rem] font-semibold tnum text-slateish-500">
                        {d.present} / {d.total}
                      </span>
                    </div>
                    <ProgressBar
                      value={d.total > 0 ? (d.present / d.total) * 100 : 0}
                      tone="navy"
                    />
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader
          title="Live activity"
          subtitle="Most recent punches today"
          icon={Activity}
          action={
            <Link to="/admin/attendance" className="btn-secondary btn-sm">
              View all
            </Link>
          }
        />
        {data.recentActivity.length === 0 ? (
          <EmptyState
            icon={Activity}
            title="No punches yet today"
            message="Display your office's attendance QR at reception so employees can clock in."
            action={
              <Link to="/admin/qr" className="btn-primary">
                <QrCode size={16} />
                Open attendance QR
              </Link>
            }
          />
        ) : (
          <ul className="divide-y divide-slateish-100">
            {data.recentActivity.map((r) => (
              <li
                key={r.attendanceId}
                className="flex flex-wrap items-center gap-3 px-5 py-3.5 sm:flex-nowrap"
              >
                <Avatar name={r.employeeName} size={38} />
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/admin/attendance/${r.attendanceId}`}
                    className="block truncate text-[0.88rem] font-semibold text-navy-900 hover:text-accent"
                  >
                    {r.employeeName}
                  </Link>
                  <p className="truncate text-[0.76rem] text-slateish-500">
                    {r.employeeId}
                    {r.department ? ` · ${r.department}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-4 text-[0.78rem] tnum text-slateish-600">
                  <span>
                    <span className="text-slateish-400">In</span>{' '}
                    <span className="font-semibold text-navy-900">
                      {r.clockInTime || '—'}
                    </span>
                  </span>
                  <span>
                    <span className="text-slateish-400">Out</span>{' '}
                    <span className="font-semibold text-navy-900">
                      {r.clockOutTime || '—'}
                    </span>
                  </span>
                  <span className="hidden font-semibold text-navy-900 sm:inline">
                    {r.workingHoursLabel}
                  </span>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <StatusPill badgeClass={STATUS_BADGE[r.status]}>
                    {STATUS_LABELS[r.status] || r.status}
                  </StatusPill>
                  <StatusPill badgeClass={VERIFICATION_BADGE[r.verificationStatus]}>
                    {VERIFICATION_LABELS[r.verificationStatus] || r.verificationStatus}
                  </StatusPill>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
