import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Download,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Wallet,
} from 'lucide-react';
import { payrollApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Pagination,
  SearchInput,
  Select,
  SkeletonRows,
  StatCard,
  StatusPill,
  Tabs,
} from '../../components/ui';
import SalaryStructureForm from '../../components/payroll/SalaryStructureForm';
import PayrollRunForm from '../../components/payroll/PayrollRunForm';
import PayrollRunDrawer from '../../components/payroll/PayrollRunDrawer';
import PayslipDrawer from '../../components/payroll/PayslipDrawer';
import {
  CHANNEL_LABELS,
  DISTRIBUTION_STATUS_BADGE,
  DISTRIBUTION_STATUS_LABELS,
  LOG_STATUS_BADGE,
  LOG_STATUS_LABELS,
  MONTH_NAMES,
  PAYSLIP_STATUS_BADGE,
  PAYSLIP_STATUS_LABELS,
  RUN_STATUS_BADGE,
  RUN_STATUS_LABELS,
  STRUCTURE_STATUS_BADGE,
  STRUCTURE_STATUS_LABELS,
  formatDateKey,
  formatDateTime,
  formatDays,
  formatMoney,
  timeAgo,
} from '../../utils/format';

const PAGE_SIZE = 25;

/**
 * The payroll console.
 *
 * Five tabs over four tables. The first is a dashboard rather than a queue,
 * because the question payroll is usually opened with — "is this month done,
 * and is anyone going to be missed?" — is not answered by any one list.
 *
 * Each tab owns its own filters. They are deliberately not shared: a status
 * on Salary Structures and a status on Payslips are different vocabularies,
 * and carrying one into the other would silently mean something else.
 */
const TABS = [
  { value: 'dashboard', label: 'Payroll Dashboard' },
  { value: 'structures', label: 'Salary Structures' },
  { value: 'runs', label: 'Payroll Runs' },
  { value: 'payslips', label: 'Payslips' },
  { value: 'logs', label: 'Distribution Logs' },
];

const STATUS_OPTIONS = {
  structures: STRUCTURE_STATUS_LABELS,
  runs: RUN_STATUS_LABELS,
  payslips: PAYSLIP_STATUS_LABELS,
  logs: LOG_STATUS_LABELS,
};

export default function Payroll() {
  const toast = useToast();
  const { isSuperAdmin } = useAuth();

  const [tab, setTab] = useState('dashboard');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [periodMonth, setPeriodMonth] = useState('');
  const [periodYear, setPeriodYear] = useState('');
  const [channel, setChannel] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [downloading, setDownloading] = useState(false);

  const [structureFormOpen, setStructureFormOpen] = useState(false);
  const [editingStructure, setEditingStructure] = useState(null);
  const [runFormOpen, setRunFormOpen] = useState(false);
  const [openRunId, setOpenRunId] = useState(null);
  const [openPayslipId, setOpenPayslipId] = useState(null);

  // Debounce the search box so typing does not fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchText.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchText]);

  // A status means something different on each tab, so it cannot carry over.
  useEffect(() => {
    setStatus('');
    setChannel('');
    setPage(1);
  }, [tab]);

  const params = useMemo(() => {
    const base = { page, limit: PAGE_SIZE, ...(search ? { search } : {}) };
    if (status) base.status = status;
    if (tab === 'structures' && includeInactive) base.includeInactive = true;
    if (tab === 'runs' && includeInactive) base.includeCancelled = true;
    if (['runs', 'payslips'].includes(tab)) {
      if (periodMonth) base.periodMonth = Number(periodMonth);
      if (periodYear) base.periodYear = Number(periodYear);
    }
    if (tab === 'logs') {
      if (channel) base.channel = channel;
      if (from) base.from = from;
      if (to) base.to = to;
    }
    return base;
  }, [tab, page, search, status, periodMonth, periodYear, channel, from, to, includeInactive]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');

    const listFor = {
      dashboard: () => payrollApi.listRuns({ page: 1, limit: 5, includeCancelled: true }),
      structures: () => payrollApi.listStructures(params),
      runs: () => payrollApi.listRuns(params),
      payslips: () => payrollApi.listPayslips(params),
      logs: () => payrollApi.listLogs(params),
    }[tab];

    Promise.all([listFor(), payrollApi.stats()])
      .then(([listRes, statsRes]) => {
        if (cancelled) return;
        setRows(listRes.data || []);
        setMeta(listRes.meta || null);
        setStats(statsRes.data || null);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, params, reloadKey]);

  const filtersActive = Boolean(
    search || status || periodMonth || periodYear || channel || from || to || includeInactive
  );

  const reset = () => {
    setSearchText('');
    setSearch('');
    setStatus('');
    setPeriodMonth('');
    setPeriodYear('');
    setChannel('');
    setFrom('');
    setTo('');
    setIncludeInactive(false);
    setPage(1);
  };

  const exportCsv = async () => {
    const exporter = {
      dashboard: payrollApi.exportRuns,
      structures: payrollApi.exportStructures,
      runs: payrollApi.exportRuns,
      payslips: payrollApi.exportPayslips,
      logs: payrollApi.exportLogs,
    }[tab];

    setDownloading(true);
    try {
      const blob = await exporter(tab === 'dashboard' ? {} : params);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `payroll-${tab}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDownloading(false);
    }
  };

  const tabs = TABS.map((t) => ({
    ...t,
    count: t.value === 'dashboard' ? null : stats?.tabs?.[t.value] || 0,
  }));

  const years = [];
  const currentYear = new Date().getFullYear();
  for (let y = currentYear + 1; y >= currentYear - 4; y -= 1) years.push(y);

  return (
    <>
      <PageHeader
        title="Payroll Management"
        subtitle="Manage payroll operations and monitor compliance."
        actions={
          <>
            <Button
              variant="secondary"
              icon={Download}
              loading={downloading}
              onClick={exportCsv}
              disabled={tab !== 'dashboard' && rows.length === 0}
            >
              Export
            </Button>
            {tab === 'structures' ? (
              <Button
                icon={Plus}
                onClick={() => {
                  setEditingStructure(null);
                  setStructureFormOpen(true);
                }}
              >
                New Structure
              </Button>
            ) : (
              <Button icon={Plus} onClick={() => setRunFormOpen(true)}>
                New Payroll Run
              </Button>
            )}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Salary structures"
          value={stats?.structures?.active ?? '—'}
          sublabel={
            stats
              ? stats.structures.uncovered > 0
                ? `${stats.structures.uncovered} employee(s) with none`
                : 'Every active employee is covered'
              : ''
          }
          icon={Layers}
          tone={stats?.structures?.uncovered > 0 ? 'warning' : 'success'}
          loading={!stats && loading}
          onClick={() => setTab('structures')}
        />
        <StatCard
          label="Payroll runs"
          value={stats?.runs?.total ?? '—'}
          sublabel={`${stats?.runs?.open ?? 0} open · ${stats?.runs?.paid ?? 0} paid`}
          icon={CalendarClock}
          tone="navy"
          loading={!stats && loading}
          onClick={() => setTab('runs')}
        />
        <StatCard
          label="Payslips"
          value={stats?.payslips?.total ?? '—'}
          sublabel={`${stats?.payslips?.pending ?? 0} still to finalise`}
          icon={FileText}
          tone={stats?.payslips?.pending > 0 ? 'warning' : 'accent'}
          loading={!stats && loading}
          onClick={() => setTab('payslips')}
        />
        <StatCard
          label="Full & final settlement"
          value={stats?.settlements?.total ?? '—'}
          sublabel={`${stats?.settlements?.pending ?? 0} outstanding`}
          icon={Wallet}
          tone="success"
          loading={!stats && loading}
        />
      </div>

      <Tabs tabs={tabs} active={tab} onChange={setTab} />

      {tab === 'dashboard' ? (
        <DashboardTab
          stats={stats}
          runs={rows}
          loading={loading}
          error={error}
          onRetry={reload}
          onOpenRun={setOpenRunId}
          onNewRun={() => setRunFormOpen(true)}
          onTab={setTab}
        />
      ) : (
        <>
          <Card className="mb-5 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-6">
              <Field label="Search" className="sm:col-span-2">
                <SearchInput
                  value={searchText}
                  onChange={setSearchText}
                  placeholder={
                    {
                      structures: 'Search by structure code',
                      runs: 'Search by run code or label',
                      payslips: 'Search by payslip no., name or employee ID',
                      logs: 'Search by name, employee ID or recipient',
                    }[tab]
                  }
                />
              </Field>

              <Field label="Status">
                <Select
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All Status</option>
                  {Object.entries(STATUS_OPTIONS[tab] || {}).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>

              {['runs', 'payslips'].includes(tab) && (
                <>
                  <Field label="Month">
                    <Select
                      value={periodMonth}
                      onChange={(e) => {
                        setPeriodMonth(e.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="">All Months</option>
                      {MONTH_NAMES.map((name, i) => (
                        <option key={name} value={i + 1}>
                          {name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Year">
                    <Select
                      value={periodYear}
                      onChange={(e) => {
                        setPeriodYear(e.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="">All Years</option>
                      {years.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </>
              )}

              {tab === 'logs' && (
                <>
                  <Field label="Channel">
                    <Select
                      value={channel}
                      onChange={(e) => {
                        setChannel(e.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="">All Channels</option>
                      {Object.entries(CHANNEL_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="grid grid-cols-2 gap-2 sm:col-span-2">
                    <Field label="From">
                      <Input
                        type="date"
                        value={from}
                        max={to || undefined}
                        onChange={(e) => {
                          setFrom(e.target.value);
                          setPage(1);
                        }}
                      />
                    </Field>
                    <Field label="To">
                      <Input
                        type="date"
                        value={to}
                        min={from || undefined}
                        onChange={(e) => {
                          setTo(e.target.value);
                          setPage(1);
                        }}
                      />
                    </Field>
                  </div>
                </>
              )}
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              {['structures', 'runs'].includes(tab) ? (
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slateish-600">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slateish-300"
                    checked={includeInactive}
                    onChange={(e) => {
                      setIncludeInactive(e.target.checked);
                      setPage(1);
                    }}
                  />
                  {tab === 'structures'
                    ? 'Include superseded and archived'
                    : 'Include cancelled runs'}
                </label>
              ) : (
                <span />
              )}
              {filtersActive && (
                <Button variant="ghost" size="sm" icon={RotateCcw} onClick={reset}>
                  Reset filters
                </Button>
              )}
            </div>
          </Card>

          <div className="table-wrap">
            {loading ? (
              <SkeletonRows rows={8} cols={6} />
            ) : error ? (
              <ErrorState message={error} onRetry={reload} />
            ) : rows.length === 0 ? (
              <EmptyTab
                tab={tab}
                filtersActive={filtersActive}
                onReset={reset}
                onNewStructure={() => {
                  setEditingStructure(null);
                  setStructureFormOpen(true);
                }}
                onNewRun={() => setRunFormOpen(true)}
              />
            ) : tab === 'structures' ? (
              <StructureTable rows={rows} onOpen={(r) => {
                setEditingStructure(r);
                setStructureFormOpen(true);
              }} />
            ) : tab === 'runs' ? (
              <RunTable rows={rows} onOpen={setOpenRunId} />
            ) : tab === 'payslips' ? (
              <PayslipTable rows={rows} onOpen={setOpenPayslipId} />
            ) : (
              <LogTable rows={rows} />
            )}
          </div>

          {meta && meta.pages > 1 && (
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

      <SalaryStructureForm
        open={structureFormOpen}
        structure={editingStructure}
        onClose={() => setStructureFormOpen(false)}
        onSaved={reload}
      />

      <PayrollRunForm
        open={runFormOpen}
        run={null}
        onClose={() => setRunFormOpen(false)}
        onSaved={(run) => {
          reload();
          // Straight into the run that was just opened — the next thing to do
          // is always generate its payslips.
          if (run?._id) {
            setTab('runs');
            setOpenRunId(run._id);
          }
        }}
      />

      <PayrollRunDrawer
        open={Boolean(openRunId)}
        runId={openRunId}
        canDelete={isSuperAdmin}
        onClose={() => setOpenRunId(null)}
        onChanged={reload}
      />

      <PayslipDrawer
        open={Boolean(openPayslipId)}
        payslipId={openPayslipId}
        onClose={() => setOpenPayslipId(null)}
        onChanged={reload}
      />
    </>
  );
}

/* ── dashboard ────────────────────────────────────────────────────────── */

function DashboardTab({ stats, runs, loading, error, onRetry, onOpenRun, onNewRun, onTab }) {
  if (error) return <ErrorState message={error} onRetry={onRetry} />;

  const current = stats?.currentPeriod;
  const run = current?.run;

  return (
    <div className="space-y-5">
      {stats && stats.structures.uncovered > 0 && (
        <Alert variant="warning" title="Not everyone has a salary structure" icon={AlertTriangle}>
          {stats.structures.uncovered} of {stats.structures.activeEmployees} active employee(s)
          have no live salary structure. Generating payroll leaves them out — by name, not
          silently, but they will not be paid by this system until they have one.
          <div className="mt-2">
            <Button variant="secondary" size="sm" onClick={() => onTab('structures')}>
              Review salary structures
            </Button>
          </div>
        </Alert>
      )}

      {stats && stats.distribution.failed > 0 && (
        <Alert variant="danger" title="Some payslips did not reach their recipient">
          {stats.distribution.failed} delivery attempt(s) failed. The reason for each is on the
          Distribution Logs tab.
          <div className="mt-2">
            <Button variant="secondary" size="sm" onClick={() => onTab('logs')}>
              Open distribution logs
            </Button>
          </div>
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <CardHeader
            title={current ? current.label : 'This month'}
            subtitle="The current payroll period"
            icon={CalendarClock}
          />
          {loading && !stats ? (
            <SkeletonRows rows={3} cols={2} />
          ) : run ? (
            <div className="mt-3">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <StatusPill badgeClass={RUN_STATUS_BADGE[run.status]}>
                  {RUN_STATUS_LABELS[run.status]}
                </StatusPill>
                <span className="font-mono text-xs text-slateish-500">{run.runCode}</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
                    Employees
                  </p>
                  <p className="mt-1 text-xl font-bold tnum text-navy-900">{run.employeeCount}</p>
                </div>
                <div>
                  <p className="text-[0.7rem] font-bold uppercase tracking-wider text-slateish-400">
                    Net payable
                  </p>
                  <p className="mt-1 text-xl font-bold tnum text-navy-900">
                    {formatMoney(run.totalNet)}
                  </p>
                </div>
              </div>
              <p className="mt-3 text-xs text-slateish-500">
                {run.payDate ? `Pay date ${formatDateKey(run.payDate)}.` : 'No pay date set yet.'}
              </p>
              <div className="mt-4">
                <Button size="sm" iconRight={ArrowRight} onClick={() => onOpenRun(run._id)}>
                  Open this run
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-3">
              <p className="text-sm text-slateish-600">
                No payroll run has been opened for {current?.label || 'this month'} yet.
              </p>
              <div className="mt-4">
                <Button size="sm" icon={Plus} onClick={onNewRun}>
                  Open {current?.label || 'this month'}
                </Button>
              </div>
            </div>
          )}
        </Card>

        <Card className="p-5">
          <CardHeader
            title="Where payroll stands"
            subtitle="Across every period"
            icon={CheckCircle2}
          />
          <div className="mt-3 space-y-2">
            {[
              ['Live salary structures', stats?.structures?.active ?? 0, 'structures'],
              ['Draft structures', stats?.structures?.draft ?? 0, 'structures'],
              ['Runs in progress', stats?.runs?.open ?? 0, 'runs'],
              ['Payslips to finalise', stats?.payslips?.pending ?? 0, 'payslips'],
              ['Payslips paid', stats?.payslips?.paid ?? 0, 'payslips'],
              ['Failed deliveries', stats?.distribution?.failed ?? 0, 'logs'],
            ].map(([label, value, target]) => (
              <button
                key={label}
                type="button"
                onClick={() => onTab(target)}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition-colors hover:bg-slateish-50"
              >
                <span className="text-[0.85rem] text-slateish-600">{label}</span>
                <span className="text-sm font-bold tnum text-navy-900">{value}</span>
              </button>
            ))}
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <CardHeader title="Recent payroll runs" subtitle="The last five" icon={Layers} />
        {loading && !runs.length ? (
          <SkeletonRows rows={4} cols={5} />
        ) : runs.length === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title="No payroll runs yet"
            message="A run is one month of payroll, from generating payslips to paying them."
            action={
              <Button icon={Plus} onClick={onNewRun}>
                Open the first run
              </Button>
            }
          />
        ) : (
          <div className="table-wrap mt-3">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Period</th>
                  <th className="text-right">Employees</th>
                  <th className="text-right">Net payable</th>
                  <th>Status</th>
                  <th className="text-right">Opened</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr
                    key={r._id}
                    className="cursor-pointer"
                    tabIndex={0}
                    onClick={() => onOpenRun(r._id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onOpenRun(r._id);
                    }}
                  >
                    <td className="font-mono text-xs font-semibold">{r.runCode}</td>
                    <td className="text-sm">{r.periodLabel}</td>
                    <td className="text-right text-sm tnum">{r.totals.employees}</td>
                    <td className="text-right text-sm font-semibold tnum">
                      {formatMoney(r.totals.net, r.currency)}
                    </td>
                    <td>
                      <StatusPill badgeClass={RUN_STATUS_BADGE[r.status]}>
                        {RUN_STATUS_LABELS[r.status]}
                      </StatusPill>
                    </td>
                    <td className="text-right text-xs text-slateish-500">{timeAgo(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/* ── tables ───────────────────────────────────────────────────────────── */

function StructureTable({ rows, onOpen }) {
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Structure</th>
          <th>Employee</th>
          <th>Effective</th>
          <th className="text-right">Gross</th>
          <th className="text-right">Net monthly</th>
          <th className="text-right">CTC annual</th>
          <th>Status</th>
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
            <td className="font-mono text-xs font-semibold">{r.structureCode}</td>
            <td>
              <p className="font-medium text-navy-900">{r.employee?.name || 'Unknown'}</p>
              <p className="text-xs text-slateish-500">
                {r.employee?.employeeId || '—'}
                {r.employee?.department ? ` · ${r.employee.department}` : ''}
              </p>
            </td>
            <td className="text-sm">
              {r.effectiveFrom ? formatDateKey(r.effectiveFrom) : '—'}
              {r.effectiveTo && (
                <span className="block text-xs text-slateish-500">
                  to {formatDateKey(r.effectiveTo)}
                </span>
              )}
            </td>
            <td className="text-right text-sm tnum">{formatMoney(r.totals.gross, r.currency)}</td>
            <td className="text-right text-sm font-semibold tnum">
              {formatMoney(r.totals.net, r.currency)}
            </td>
            <td className="text-right text-sm tnum text-slateish-600">
              {formatMoney(r.totals.ctcAnnual, r.currency)}
            </td>
            <td>
              <StatusPill badgeClass={STRUCTURE_STATUS_BADGE[r.status]}>
                {STRUCTURE_STATUS_LABELS[r.status]}
              </StatusPill>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RunTable({ rows, onOpen }) {
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Run</th>
          <th>Period</th>
          <th className="text-right">Employees</th>
          <th className="text-right">Gross</th>
          <th className="text-right">Net payable</th>
          <th>Payslips</th>
          <th>Status</th>
          <th className="text-right">Pay date</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr
            key={r._id}
            className="cursor-pointer"
            tabIndex={0}
            onClick={() => onOpen(r._id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onOpen(r._id);
            }}
          >
            <td className="font-mono text-xs font-semibold">{r.runCode}</td>
            <td>
              <p className="font-medium text-navy-900">{r.periodLabel}</p>
              {r.label && r.label !== r.periodLabel && (
                <p className="text-xs text-slateish-500">{r.label}</p>
              )}
            </td>
            <td className="text-right text-sm tnum">{r.totals.employees}</td>
            <td className="text-right text-sm tnum">{formatMoney(r.totals.gross, r.currency)}</td>
            <td className="text-right text-sm font-semibold tnum">
              {formatMoney(r.totals.net, r.currency)}
            </td>
            <td className="text-xs">
              {r.totals.employees === 0 ? (
                <span className="text-slateish-400">None yet</span>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {r.payslipCounts?.draft > 0 && (
                    <Badge variant="neutral">{r.payslipCounts.draft} draft</Badge>
                  )}
                  {r.payslipCounts?.finalized > 0 && (
                    <Badge variant="info">{r.payslipCounts.finalized} final</Badge>
                  )}
                  {r.payslipCounts?.paid > 0 && (
                    <Badge variant="success">{r.payslipCounts.paid} paid</Badge>
                  )}
                  {r.payslipCounts?.on_hold > 0 && (
                    <Badge variant="warning">{r.payslipCounts.on_hold} held</Badge>
                  )}
                </div>
              )}
            </td>
            <td>
              <StatusPill badgeClass={RUN_STATUS_BADGE[r.status]}>
                {RUN_STATUS_LABELS[r.status]}
              </StatusPill>
            </td>
            <td className="text-right text-sm">
              {r.payDate ? formatDateKey(r.payDate) : <span className="text-amber-600">Not set</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PayslipTable({ rows, onOpen }) {
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Payslip</th>
          <th>Employee</th>
          <th>Period</th>
          <th className="text-right">Days</th>
          <th className="text-right">Gross</th>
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
            onClick={() => onOpen(r._id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onOpen(r._id);
            }}
          >
            <td className="font-mono text-xs font-semibold">{r.payslipNo}</td>
            <td>
              <p className="font-medium text-navy-900">{r.employeeName}</p>
              <p className="text-xs text-slateish-500">
                {r.employeeId}
                {r.department ? ` · ${r.department}` : ''}
              </p>
            </td>
            <td className="text-sm">{r.periodLabel}</td>
            <td className="text-right text-sm tnum">
              {formatDays(r.attendance.paidDays)}/{formatDays(r.attendance.workingDays)}
              {r.attendance.lopDays > 0 && (
                <span className="block text-xs text-amber-600">
                  {formatDays(r.attendance.lopDays)} LOP
                </span>
              )}
            </td>
            <td className="text-right text-sm tnum">{formatMoney(r.totals.gross)}</td>
            <td
              className={`text-right text-sm font-semibold tnum ${
                r.totals.net < 0 ? 'text-danger' : 'text-navy-900'
              }`}
            >
              {formatMoney(r.totals.net)}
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
  );
}

/**
 * The log table shows the reason column even when it is empty, because the
 * column being there is what makes a failure legible at a glance.
 */
function LogTable({ rows }) {
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>When</th>
          <th>Employee</th>
          <th>Period</th>
          <th>Channel</th>
          <th>Recipient</th>
          <th>Status</th>
          <th>Reason</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r._id}>
            <td className="text-xs text-slateish-500">{formatDateTime(r.createdAt)}</td>
            <td>
              <p className="font-medium text-navy-900">{r.employeeName || '—'}</p>
              <p className="text-xs text-slateish-500">{r.employeeId || ''}</p>
            </td>
            <td className="text-sm">{r.periodLabel || '—'}</td>
            <td className="text-sm">{CHANNEL_LABELS[r.channel] || r.channel}</td>
            <td className="text-xs text-slateish-600">{r.recipient || '—'}</td>
            <td>
              <StatusPill badgeClass={LOG_STATUS_BADGE[r.status]}>
                {LOG_STATUS_LABELS[r.status]}
              </StatusPill>
            </td>
            <td className="text-xs text-slateish-600">{r.error || '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const EMPTY_COPY = {
  structures: {
    icon: Layers,
    title: 'No salary structures yet',
    message: 'A structure is what someone is contracted to be paid. Payroll reads it to build their payslip.',
  },
  runs: {
    icon: CalendarClock,
    title: 'No payroll runs yet',
    message: 'A run is one month of payroll, from generating payslips to paying them.',
  },
  payslips: {
    icon: FileText,
    title: 'No payslips yet',
    message: 'Payslips appear once a run has been generated.',
  },
  logs: {
    icon: Send,
    title: 'Nothing has been sent yet',
    message: 'Every delivery attempt — sent, failed or skipped — is recorded here.',
  },
};

function EmptyTab({ tab, filtersActive, onReset, onNewStructure, onNewRun }) {
  const copy = EMPTY_COPY[tab];
  return (
    <EmptyState
      icon={copy.icon}
      title={copy.title}
      message={filtersActive ? 'Nothing matches these filters.' : copy.message}
      action={
        filtersActive ? (
          <Button variant="secondary" icon={RotateCcw} onClick={onReset}>
            Reset filters
          </Button>
        ) : tab === 'structures' ? (
          <Button icon={Plus} onClick={onNewStructure}>
            Create the first structure
          </Button>
        ) : tab === 'runs' ? (
          <Button icon={Plus} onClick={onNewRun}>
            Open the first run
          </Button>
        ) : tab === 'payslips' ? (
          <Button icon={RefreshCw} onClick={onNewRun}>
            Open a payroll run
          </Button>
        ) : null
      }
    />
  );
}
