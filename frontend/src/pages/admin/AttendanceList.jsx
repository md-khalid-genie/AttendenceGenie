import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarRange, ChevronRight, RotateCcw, X } from 'lucide-react';
import { attendanceApi, employeeApi } from '../../services/api';
import {
  Avatar,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Pagination,
  SearchInput,
  Select,
  SkeletonRows,
  StatusPill,
} from '../../components/ui';
import {
  STATUS_BADGE,
  STATUS_LABELS,
  VERIFICATION_BADGE,
  VERIFICATION_LABELS,
  formatDateKey,
  formatTime,
  monthKeyBounds,
} from '../../utils/format';

const STATUS_OPTIONS = ['present', 'late', 'half_day', 'absent', 'on_leave'];
const VERIFICATION_OPTIONS = ['verified', 'pending_review', 'failed', 'rejected'];
const PAGE_SIZE = 25;

export default function AttendanceList() {
  const month = useMemo(() => monthKeyBounds(), []);

  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState(month.start);
  const [to, setTo] = useState(month.end);
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [departments, setDepartments] = useState([]);

  // Debounced so typing a name doesn't fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchText]);

  // Any filter change invalidates the current page number.
  useEffect(() => {
    setPage(1);
  }, [search, from, to, department, status, verificationStatus]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await employeeApi.departments();
        if (!cancelled) setDepartments(res.data);
      } catch {
        // The department filter is an optional convenience; the list still works.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async () => {
    const params = { page, limit: PAGE_SIZE };
    if (search) params.search = search;
    if (from) params.from = from;
    if (to) params.to = to;
    if (department) params.department = department;
    if (status) params.status = status;
    if (verificationStatus) params.verificationStatus = verificationStatus;
    return attendanceApi.list(params);
  }, [page, search, from, to, department, status, verificationStatus]);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await load();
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
  }, [load, reloadKey]);

  const resetFilters = () => {
    setSearchText('');
    setSearch('');
    setFrom(month.start);
    setTo(month.end);
    setDepartment('');
    setStatus('');
    setVerificationStatus('');
  };

  const chips = [
    search && { key: 'search', label: `Search: ${search}`, clear: () => setSearchText('') },
    (from !== month.start || to !== month.end) && {
      key: 'range',
      label: `${formatDateKey(from)} – ${formatDateKey(to)}`,
      clear: () => {
        setFrom(month.start);
        setTo(month.end);
      },
    },
    department && {
      key: 'department',
      label: `Dept: ${department}`,
      clear: () => setDepartment(''),
    },
    status && {
      key: 'status',
      label: `Status: ${STATUS_LABELS[status] || status}`,
      clear: () => setStatus(''),
    },
    verificationStatus && {
      key: 'verification',
      label: `Verification: ${VERIFICATION_LABELS[verificationStatus] || verificationStatus}`,
      clear: () => setVerificationStatus(''),
    },
  ].filter(Boolean);

  return (
    <>
      <PageHeader
        title="All Attendance"
        subtitle="Every recorded punch, filtered however you need it."
        actions={
          <button type="button" className="btn-secondary" onClick={resetFilters}>
            <RotateCcw size={16} />
            Reset filters
          </button>
        }
      />

      <Card className="mb-5 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <Field label="Search" className="sm:col-span-2">
            <SearchInput
              value={searchText}
              onChange={setSearchText}
              placeholder="Name, employee ID or department"
            />
          </Field>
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
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Any status</option>
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Verification" className="sm:col-span-2 xl:col-span-1">
            <Select
              value={verificationStatus}
              onChange={(e) => setVerificationStatus(e.target.value)}
            >
              <option value="">Any verification</option>
              {VERIFICATION_OPTIONS.map((v) => (
                <option key={v} value={v}>
                  {VERIFICATION_LABELS[v]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {chips.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slateish-200/70 pt-3">
            <span className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
              Filters
            </span>
            {chips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={chip.clear}
                className="inline-flex items-center gap-1.5 rounded-full bg-navy-50 px-2.5 py-1
                           text-[0.75rem] font-semibold text-navy-700 transition hover:bg-navy-100"
              >
                {chip.label}
                <X size={12} />
              </button>
            ))}
          </div>
        )}
      </Card>

      <div className="table-wrap">
        {loading ? (
          <SkeletonRows rows={8} cols={6} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={CalendarRange}
            title="No attendance matches these filters"
            message="Widen the date range or clear a filter to see more records."
            action={
              <button type="button" className="btn-secondary" onClick={resetFilters}>
                <RotateCcw size={16} />
                Reset filters
              </button>
            }
          />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Date</th>
                  <th>Clock in</th>
                  <th>Clock out</th>
                  <th>Working hours</th>
                  <th>Status</th>
                  <th>Verification</th>
                  <th aria-label="Open record" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <Avatar name={r.employeeName} size={34} />
                        <div className="min-w-0">
                          <p className="truncate text-[0.85rem] font-semibold text-navy-900">
                            {r.employeeName}
                          </p>
                          <p className="truncate text-[0.74rem] tnum text-slateish-500">
                            {r.employeeId}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap">{r.department || '—'}</td>
                    <td className="whitespace-nowrap tnum">{formatDateKey(r.date)}</td>
                    <td className="whitespace-nowrap tnum">
                      {r.clockIn ? formatTime(r.clockIn.time) : '—'}
                    </td>
                    <td className="whitespace-nowrap tnum">
                      {r.clockOut ? formatTime(r.clockOut.time) : '—'}
                    </td>
                    <td className="whitespace-nowrap tnum">{r.workingHoursLabel}</td>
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
                    <td className="text-right">
                      <Link
                        to={`/admin/attendance/${r.id}`}
                        className="btn-ghost btn-sm"
                        aria-label={`Open ${r.employeeName} on ${r.date}`}
                      >
                        View
                        <ChevronRight size={14} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {meta && (
              <Pagination
                page={meta.page}
                pages={meta.pages}
                total={meta.total}
                limit={meta.limit}
                onPage={setPage}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
