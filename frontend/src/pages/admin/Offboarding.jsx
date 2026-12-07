import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BadgeCheck,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  IndianRupee,
  Plus,
  RotateCcw,
  ShieldCheck,
  UserMinus,
  XCircle,
} from 'lucide-react';
import { offboardingApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Pagination,
  ProgressBar,
  SearchInput,
  Select,
  SkeletonRows,
  StatCard,
  StatusPill,
  Tabs,
} from '../../components/ui';
import ExitRequestForm from '../../components/offboarding/ExitRequestForm';
import ExitDrawer from '../../components/offboarding/ExitDrawer';
import {
  CLEARANCE_STATUS_LABELS,
  EXIT_DOC_STATUS_LABELS,
  EXIT_STATUS_BADGE,
  EXIT_STATUS_LABELS,
  EXIT_TYPE_LABELS,
  SETTLEMENT_STATUS_LABELS,
  formatDateKey,
  formatMoney,
  timeAgo,
} from '../../utils/format';

const PAGE_SIZE = 25;

/**
 * The exit management console.
 *
 * Five tabs over the same set of exits. The status filter deliberately means
 * something different on each: on Exit Requests it filters the exit itself,
 * while on No Dues Clearance it means "has a clearance in this state" — the
 * question that screen exists to answer. Because the options change meaning,
 * the filter resets with the tab rather than carrying a value that would
 * silently mean something else.
 */
const TABS = [
  { value: 'requests', label: 'Exit Requests' },
  { value: 'clearance', label: 'No Dues Clearance' },
  { value: 'relieving', label: 'Relieving Letters' },
  { value: 'experience', label: 'Experience Letters' },
  { value: 'settlement', label: 'Full & Final Settlement' },
];

const STATUS_OPTIONS = {
  requests: EXIT_STATUS_LABELS,
  clearance: CLEARANCE_STATUS_LABELS,
  relieving: EXIT_DOC_STATUS_LABELS,
  experience: EXIT_DOC_STATUS_LABELS,
  settlement: SETTLEMENT_STATUS_LABELS,
};

const EMPTY_COPY = {
  requests: {
    icon: UserMinus,
    title: 'No exit requests found',
    message: 'No employees have an exit in progress.',
  },
  clearance: {
    icon: ShieldCheck,
    title: 'No exit requests found',
    message: 'No exits are waiting on department clearance.',
  },
  relieving: {
    icon: FileText,
    title: 'No exit requests found',
    message: 'No relieving letters are pending.',
  },
  experience: {
    icon: BadgeCheck,
    title: 'No exit requests found',
    message: 'No experience letters are pending.',
  },
  settlement: {
    icon: IndianRupee,
    title: 'No exit requests found',
    message: 'No full & final settlements are outstanding.',
  },
};

export default function Offboarding() {
  const toast = useToast();
  const { isSuperAdmin } = useAuth();

  const [tab, setTab] = useState('requests');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [exitType, setExitType] = useState('');
  const [department, setDepartment] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [includeClosed, setIncludeClosed] = useState(false);
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [downloading, setDownloading] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [openId, setOpenId] = useState(null);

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
    setPage(1);
  }, [tab]);

  const params = useMemo(
    () => ({
      tab,
      page,
      limit: PAGE_SIZE,
      ...(search ? { search } : {}),
      ...(status ? { status } : {}),
      ...(exitType ? { exitType } : {}),
      ...(department ? { department } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(includeClosed ? { includeClosed: true } : {}),
    }),
    [tab, page, search, status, exitType, department, from, to, includeClosed]
  );

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    Promise.all([offboardingApi.list(params), offboardingApi.stats()])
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
  }, [params, reloadKey]);

  const filtersActive = Boolean(
    search || status || exitType || department || from || to || includeClosed
  );

  const reset = () => {
    setSearchText('');
    setSearch('');
    setStatus('');
    setExitType('');
    setDepartment('');
    setFrom('');
    setTo('');
    setIncludeClosed(false);
    setPage(1);
  };

  const exportCsv = async () => {
    setDownloading(true);
    try {
      const blob = await offboardingApi.exportCsv(params);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `offboarding-${tab}-${new Date().toISOString().slice(0, 10)}.csv`;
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
    count: stats?.tabs?.[t.value] || 0,
  }));

  const empty = EMPTY_COPY[tab];

  return (
    <>
      <PageHeader
        title="Exit Management"
        subtitle="Manage employee resignations, clearance, letters and full & final settlement."
        actions={
          <>
            <Button
              variant="secondary"
              icon={Download}
              loading={downloading}
              onClick={exportCsv}
              disabled={rows.length === 0}
            >
              Export
            </Button>
            <Button
              icon={Plus}
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              New Request
            </Button>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total exit requests"
          value={stats?.total ?? '—'}
          sublabel={`${stats?.completed ?? 0} completed`}
          icon={UserMinus}
          tone="navy"
          loading={!stats && loading}
        />
        <StatCard
          label="Pending exit requests"
          value={stats?.pending ?? '—'}
          sublabel="Awaiting a decision"
          icon={Clock}
          tone="warning"
          loading={!stats && loading}
          onClick={() => {
            setTab('requests');
            setStatus('pending');
          }}
        />
        <StatCard
          label="Approved exit requests"
          value={stats?.approved ?? '—'}
          sublabel={`${stats?.tabs?.clearance ?? 0} awaiting clearance`}
          icon={CheckCircle2}
          tone="success"
          loading={!stats && loading}
        />
        <StatCard
          label="Rejected exit requests"
          value={stats?.rejected ?? '—'}
          sublabel={`${stats?.withdrawn ?? 0} withdrawn`}
          icon={XCircle}
          tone="danger"
          loading={!stats && loading}
        />
      </div>

      <Tabs tabs={tabs} active={tab} onChange={setTab} />

      <Card className="mb-5 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <Field label="Search" className="sm:col-span-2">
            <SearchInput
              value={searchText}
              onChange={setSearchText}
              placeholder="Search by Exit ID or reason"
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
              {Object.entries(STATUS_OPTIONS[tab]).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Exit type">
            <Select
              value={exitType}
              onChange={(e) => {
                setExitType(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All Types</option>
              {Object.entries(EXIT_TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2 sm:col-span-2">
            <Field label="Opened from">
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
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-slateish-600">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slateish-300"
              checked={includeClosed}
              onChange={(e) => {
                setIncludeClosed(e.target.checked);
                setPage(1);
              }}
            />
            Include completed, rejected and withdrawn
          </label>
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
          <EmptyState
            icon={empty.icon}
            title={empty.title}
            message={filtersActive ? 'No exits match these filters.' : empty.message}
            action={
              filtersActive ? (
                <Button variant="secondary" icon={RotateCcw} onClick={reset}>
                  Reset filters
                </Button>
              ) : (
                <Button
                  icon={Plus}
                  onClick={() => {
                    setEditing(null);
                    setFormOpen(true);
                  }}
                >
                  Open the first exit
                </Button>
              )
            }
          />
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Exit ID</th>
                <th>Employee</th>
                <th>Type</th>
                <th>Last working day</th>
                <th>{PHASE_HEADER[tab]}</th>
                <th>Status</th>
                <th>Progress</th>
                <th className="text-right">Opened</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row._id}
                  className="cursor-pointer"
                  onClick={() => setOpenId(row._id)}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setOpenId(row._id);
                  }}
                >
                  <td className="font-mono text-xs font-semibold">{row.exitCode}</td>
                  <td>
                    <p className="font-medium text-slateish-900">
                      {row.employee?.name || 'Unknown'}
                    </p>
                    <p className="text-xs text-slateish-500">
                      {row.employee?.employeeId || '—'}
                      {row.employee?.department ? ` · ${row.employee.department}` : ''}
                    </p>
                  </td>
                  <td className="text-sm">{EXIT_TYPE_LABELS[row.exitType]}</td>
                  <td className="text-sm">
                    {row.lastWorkingDate ? (
                      <>
                        {formatDateKey(row.lastWorkingDate)}
                        {row.daysToLastWorkingDay !== null &&
                          row.status !== 'completed' &&
                          row.daysToLastWorkingDay >= 0 && (
                            <span className="block text-xs text-slateish-500">
                              {row.daysToLastWorkingDay === 0
                                ? 'today'
                                : `in ${row.daysToLastWorkingDay} day(s)`}
                            </span>
                          )}
                      </>
                    ) : (
                      <span className="text-amber-600">Not set</span>
                    )}
                  </td>
                  <td>
                    <PhaseCell tab={tab} row={row} />
                  </td>
                  <td>
                    <StatusPill badgeClass={EXIT_STATUS_BADGE[row.status]}>
                      {EXIT_STATUS_LABELS[row.status]}
                    </StatusPill>
                  </td>
                  <td className="w-32">
                    <ProgressBar
                      value={row.progress}
                      tone={row.progress === 100 ? 'success' : 'accent'}
                    />
                  </td>
                  <td className="text-right text-xs text-slateish-500">{timeAgo(row.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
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

      <ExitRequestForm
        open={formOpen}
        exitRequest={editing}
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          reload();
        }}
      />

      <ExitDrawer
        open={Boolean(openId)}
        exitId={openId}
        canDelete={isSuperAdmin}
        onClose={() => setOpenId(null)}
        onChanged={reload}
      />
    </>
  );
}

const PHASE_HEADER = {
  requests: 'Phase',
  clearance: 'No dues',
  relieving: 'Relieving letter',
  experience: 'Experience letter',
  settlement: 'Net payable',
};

/** The one column that changes with the tab, because each tab is a question. */
function PhaseCell({ tab, row }) {
  if (tab === 'clearance') {
    const c = row.clearance;
    return (
      <div className="text-sm">
        <span className={c.complete ? 'text-emerald-700' : 'text-slateish-700'}>
          {c.settled}/{c.total} cleared
        </span>
        {c.blocked > 0 && (
          <Badge variant="danger" className="ml-1.5">
            {c.blocked} blocked
          </Badge>
        )}
        {c.duesOutstanding > 0 && (
          <p className="text-xs text-rose-600">{formatMoney(c.duesOutstanding)} dues</p>
        )}
      </div>
    );
  }

  if (tab === 'relieving' || tab === 'experience') {
    const type = tab === 'relieving' ? 'relieving_letter' : 'experience_letter';
    const issued = (row.documents.issuedTypes || []).includes(type);
    return (
      <StatusPill badgeClass={issued ? 'badge-success' : 'badge-warning'}>
        {issued ? 'Issued' : 'Not issued'}
      </StatusPill>
    );
  }

  if (tab === 'settlement') {
    const s = row.settlement;
    return (
      <div className="text-sm">
        <span className={s.net < 0 ? 'font-medium text-rose-700' : 'font-medium'}>
          {formatMoney(s.net, s.currency)}
        </span>
        <p className="text-xs text-slateish-500">{SETTLEMENT_STATUS_LABELS[s.status]}</p>
      </div>
    );
  }

  return <span className="text-sm text-slateish-700">{PHASE_LABEL[row.stage] || row.stage}</span>;
}

const PHASE_LABEL = {
  request: 'Exit Request',
  clearance: 'No Dues Clearance',
  documents: 'Letters',
  settlement: 'Full & Final',
  completed: 'Completed',
};
