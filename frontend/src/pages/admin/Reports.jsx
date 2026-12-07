import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BarChart3,
  CalendarRange,
  Clock,
  Download,
  FileSpreadsheet,
  Timer,
  Users,
} from 'lucide-react';
import api, { attendanceApi, employeeApi, locationApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  SkeletonRows,
  StatCard,
} from '../../components/ui';
import { formatDateKey, formatMinutes, monthKeyBounds } from '../../utils/format';

export default function Reports() {
  const month = useMemo(() => monthKeyBounds(), []);
  const toast = useToast();

  const [from, setFrom] = useState(month.start);
  const [to, setTo] = useState(month.end);
  const [department, setDepartment] = useState('');
  const [officeLocation, setOfficeLocation] = useState('');
  const [groupBy, setGroupBy] = useState('department');

  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [downloading, setDownloading] = useState(false);

  const [departments, setDepartments] = useState([]);
  const [offices, setOffices] = useState([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [deps, locs] = await Promise.all([
        employeeApi.departments().catch(() => null),
        locationApi.list().catch(() => null),
      ]);
      if (cancelled) return;
      if (deps) setDepartments(deps.data);
      if (locs) setOffices(locs.data);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const params = useMemo(() => {
    const p = { from, to };
    if (department) p.department = department;
    if (officeLocation) p.officeLocation = officeLocation;
    return p;
  }, [from, to, department, officeLocation]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await attendanceApi.report(params);
        if (!cancelled) setReport(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setReport(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [params, reloadKey]);

  const setThisMonth = () => {
    const bounds = monthKeyBounds();
    setFrom(bounds.start);
    setTo(bounds.end);
  };

  const setLastMonth = () => {
    const now = new Date();
    const bounds = monthKeyBounds(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    setFrom(bounds.start);
    setTo(bounds.end);
  };

  // The CSV endpoint needs the bearer token, so it has to go through the api
  // client and be handed to the browser as an object URL.
  const downloadCsv = useCallback(async () => {
    setDownloading(true);
    try {
      const blob = await api.get('/attendance/report.csv', {
        params,
        responseType: 'blob',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `attendance-${from}-to-${to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success('Report downloaded.');
    } catch (err) {
      toast.fromError(err, 'The report could not be downloaded.');
    } finally {
      setDownloading(false);
    }
  }, [params, from, to, toast]);

  const chartData = useMemo(() => {
    if (!report) return [];
    if (groupBy === 'department') {
      const byDept = new Map();
      for (const row of report.rows) {
        const key = row.department || 'Unassigned';
        byDept.set(key, (byDept.get(key) || 0) + row.totalWorkingHours);
      }
      return [...byDept.entries()]
        .map(([label, hours]) => ({ label, hours: Math.round(hours * 10) / 10 }))
        .sort((a, b) => b.hours - a.hours);
    }
    return [...report.rows]
      .sort((a, b) => b.totalWorkingHours - a.totalWorkingHours)
      .slice(0, 10)
      .map((row) => ({ label: row.employeeName, hours: row.totalWorkingHours }));
  }, [report, groupBy]);

  return (
    <>
      <PageHeader
        title="Attendance Reports"
        subtitle="Aggregated attendance per employee for any date range."
        actions={
          <Button
            variant="primary"
            icon={Download}
            loading={downloading}
            onClick={downloadCsv}
            disabled={loading || Boolean(error)}
          >
            Download CSV
          </Button>
        }
      />

      <Card className="mb-5 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Field label="From">
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Department">
            <Select value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d.department} value={d.department}>
                  {d.department} ({d.count})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Office">
            <Select value={officeLocation} onChange={(e) => setOfficeLocation(e.target.value)}>
              <option value="">All offices</option>
              {offices.map((o) => (
                <option key={o._id} value={o._id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Quick range">
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" className="flex-1" onClick={setThisMonth}>
                This month
              </Button>
              <Button variant="secondary" size="sm" className="flex-1" onClick={setLastMonth}>
                Last month
              </Button>
            </div>
          </Field>
        </div>
      </Card>

      {loading ? (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <StatCard key={i} label="Loading" value="" loading />
            ))}
          </div>
          <div className="table-wrap mt-6">
            <SkeletonRows rows={8} cols={6} />
          </div>
        </>
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Employees in range"
              value={report.totals.employees}
              sublabel={`${report.calendarDays} calendar day${
                report.calendarDays === 1 ? '' : 's'
              }`}
              icon={Users}
              tone="navy"
            />
            <StatCard
              label="Present days"
              value={report.totals.presentDays}
              sublabel={`${report.totals.absentDays} absent`}
              icon={CalendarRange}
              tone="success"
            />
            <StatCard
              label="Late arrivals"
              value={report.totals.lateArrivals}
              icon={Clock}
              tone="warning"
            />
            <StatCard
              label="Total hours"
              value={`${report.totals.totalWorkingHours}h`}
              sublabel={`${formatDateKey(report.from)} – ${formatDateKey(report.to)}`}
              icon={Timer}
              tone="accent"
            />
          </div>

          <Card className="mt-6">
            <CardHeader
              title="Total hours"
              subtitle={
                groupBy === 'department' ? 'By department' : 'Top 10 employees by hours'
              }
              icon={BarChart3}
              action={
                <Select
                  value={groupBy}
                  onChange={(e) => setGroupBy(e.target.value)}
                  className="!w-auto !py-1.5 !text-[0.8rem]"
                  aria-label="Chart grouping"
                >
                  <option value="department">By department</option>
                  <option value="employee">Top employees</option>
                </Select>
              }
            />
            {chartData.length === 0 ? (
              <EmptyState
                icon={BarChart3}
                title="Nothing to chart"
                message="No attendance was recorded in this range."
              />
            ) : (
              <div className="h-80 w-full p-5">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={chartData}
                    margin={{ top: 4, right: 12, bottom: 56, left: -12 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E4E9F0" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={{ stroke: '#E4E9F0' }}
                      tickLine={false}
                      interval={0}
                      angle={-30}
                      textAnchor="end"
                      height={60}
                    />
                    <YAxis
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      unit="h"
                    />
                    <Tooltip
                      formatter={(value) => [`${value} h`, 'Total hours']}
                      contentStyle={{
                        borderRadius: 12,
                        border: '1px solid #E4E9F0',
                        fontSize: 13,
                      }}
                    />
                    <Bar
                      dataKey="hours"
                      name="Total hours"
                      fill="#0B2545"
                      radius={[6, 6, 0, 0]}
                      maxBarSize={44}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>

          <div className="table-wrap mt-6">
            {report.rows.length === 0 ? (
              <EmptyState
                icon={FileSpreadsheet}
                title="No attendance in this range"
                message="Widen the dates or clear the department and office filters."
              />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Employee ID</th>
                    <th>Name</th>
                    <th>Department</th>
                    <th>Present</th>
                    <th>Half days</th>
                    <th>Late</th>
                    <th>Leave</th>
                    <th>Absent</th>
                    <th>Pending review</th>
                    <th>Total hours</th>
                    <th>Average</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r) => (
                    <tr key={r.employee}>
                      <td className="whitespace-nowrap font-mono text-[0.78rem]">
                        {r.employeeId}
                      </td>
                      <td className="whitespace-nowrap font-semibold text-navy-900">
                        {r.employeeName}
                      </td>
                      <td className="whitespace-nowrap">{r.department || '—'}</td>
                      <td className="tnum">{r.presentDays}</td>
                      <td className="tnum">{r.halfDays}</td>
                      <td className="tnum">{r.lateArrivals}</td>
                      <td className="tnum">{r.leaveDays}</td>
                      <td className="tnum">{r.absentDays}</td>
                      <td className="tnum">
                        {r.pendingReview > 0 ? (
                          <span className="font-semibold text-warning-dark">
                            {r.pendingReview}
                          </span>
                        ) : (
                          0
                        )}
                      </td>
                      <td className="whitespace-nowrap tnum font-semibold text-navy-900">
                        {r.totalWorkingHours}h
                      </td>
                      <td className="whitespace-nowrap tnum">
                        {formatMinutes(r.averageWorkingMinutes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </>
  );
}
