import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BadgeCheck,
  CalendarClock,
  Download,
  FileText,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserRoundSearch,
  Users,
} from 'lucide-react';
import { locationApi, onboardingApi, shiftApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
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
import CandidateForm from '../../components/onboarding/CandidateForm';
import CandidateDrawer from '../../components/onboarding/CandidateDrawer';
import {
  CHECK_STATUS_LABELS,
  CHECK_VERDICT_BADGE,
  CHECK_VERDICT_LABELS,
  DOC_STATUS_LABELS,
  DOC_TYPE_LABELS,
  ONBOARDING_STAGE_LABELS,
  ONBOARDING_STATUS_BADGE,
  ONBOARDING_STATUS_LABELS,
  TASK_STATUS_LABELS,
  formatDateKey,
  timeAgo,
} from '../../utils/format';

const PAGE_SIZE = 25;

/**
 * The onboarding console.
 *
 * Three tabs, one per phase of the pipeline, each listing the candidates
 * currently in that phase. The status filter deliberately applies to the
 * phase's own records rather than to the candidate: on Document Verification,
 * "Awaiting review" means "has paperwork a human still has to look at", which
 * is the question that screen exists to answer. Picking a different tab
 * therefore changes what the status options mean, so the filter resets with
 * the tab rather than carrying a meaningless value across.
 */

const TABS = [
  { value: 'documents', label: 'Document Verification' },
  { value: 'background', label: 'Background Check' },
  { value: 'orientation', label: 'Orientation' },
];

/** Status options per tab, since each filters a different child record. */
const STATUS_OPTIONS = {
  documents: DOC_STATUS_LABELS,
  background: CHECK_STATUS_LABELS,
  orientation: TASK_STATUS_LABELS,
};

const EMPTY_COPY = {
  documents: {
    icon: ShieldCheck,
    title: 'No candidates found',
    message: 'No candidates have uploaded documents for verification yet.',
  },
  background: {
    icon: ShieldCheck,
    title: 'No candidates found',
    message: 'No candidates are currently in the background check phase.',
  },
  orientation: {
    icon: CalendarClock,
    title: 'No candidates found',
    message: 'No candidates are scheduled for orientation yet.',
  },
};

export default function Onboarding() {
  const toast = useToast();
  const { isSuperAdmin } = useAuth();

  const [tab, setTab] = useState('documents');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [docType, setDocType] = useState('');
  const [officeLocation, setOfficeLocation] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [downloading, setDownloading] = useState(false);

  const [offices, setOffices] = useState([]);
  const [shifts, setShifts] = useState([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [removing, setRemoving] = useState(false);

  // Debounced so typing a name does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    setPage(1);
  }, [search, status, docType, officeLocation, from, to, tab]);

  // A status that means something on one tab means nothing on the next.
  useEffect(() => {
    setStatus('');
    if (tab !== 'documents') setDocType('');
  }, [tab]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [locs, shf] = await Promise.all([
        locationApi.list().catch(() => null),
        shiftApi.list().catch(() => null),
      ]);
      if (cancelled) return;
      if (locs) setOffices(locs.data);
      if (shf) setShifts(shf.data);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const params = useMemo(() => {
    const p = { tab, page, limit: PAGE_SIZE };
    if (search) p.search = search;
    if (status) p.status = status;
    if (docType) p.docType = docType;
    if (officeLocation) p.officeLocation = officeLocation;
    if (from) p.from = from;
    if (to) p.to = to;
    return p;
  }, [tab, page, search, status, docType, officeLocation, from, to]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const [list, counts] = await Promise.all([
          onboardingApi.list(params),
          onboardingApi.stats().catch(() => null),
        ]);
        if (cancelled) return;
        setRows(list.data);
        setMeta(list.meta);
        if (counts) setStats(counts.data);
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
  }, [params, reloadKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  const reset = useCallback(() => {
    setSearchText('');
    setSearch('');
    setStatus('');
    setDocType('');
    setOfficeLocation('');
    setFrom('');
    setTo('');
  }, []);

  const filtersActive = Boolean(search || status || docType || officeLocation || from || to);

  /** The CSV endpoint needs the bearer token, so it goes through the client
   *  and is handed to the browser as an object URL. */
  const exportCsv = useCallback(async () => {
    setDownloading(true);
    try {
      const blob = await onboardingApi.exportCsv(params);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `onboarding-${tab}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success('Export downloaded.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDownloading(false);
    }
  }, [params, tab, toast]);

  const removeCandidate = async () => {
    setRemoving(true);
    try {
      await onboardingApi.remove(deleting.id);
      toast.success(`${deleting.name} removed from onboarding.`);
      setDeleting(null);
      reload();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRemoving(false);
    }
  };

  const tabs = TABS.map((t) => ({ ...t, count: stats?.tabs?.[t.value] ?? undefined }));
  const empty = EMPTY_COPY[tab];

  return (
    <>
      <PageHeader
        breadcrumb="People"
        title="Onboarding"
        subtitle="Streamline candidate verification, orientation and staff integration."
        actions={
          <>
            <Button
              variant="secondary"
              icon={Download}
              loading={downloading}
              disabled={!rows.length}
              onClick={exportCsv}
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
              Add candidate
            </Button>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Document verification"
          value={stats?.pipeline?.documents ?? '—'}
          sublabel={`${stats?.pendingDocuments ?? 0} file(s) awaiting review`}
          icon={FileText}
          tone="warning"
          loading={!stats && loading}
          onClick={() => setTab('documents')}
        />
        <StatCard
          label="Background check"
          value={stats?.pipeline?.background ?? '—'}
          sublabel={`${stats?.openChecks ?? 0} check(s) still open`}
          icon={ShieldCheck}
          tone="accent"
          loading={!stats && loading}
          onClick={() => setTab('background')}
        />
        <StatCard
          label="Orientation"
          value={stats?.pipeline?.orientation ?? '—'}
          sublabel={`${stats?.openTasks ?? 0} task(s) outstanding`}
          icon={CalendarClock}
          tone="navy"
          loading={!stats && loading}
          onClick={() => setTab('orientation')}
        />
        <StatCard
          label="Integrated as staff"
          value={stats?.hired ?? '—'}
          sublabel={`${stats?.pipeline?.onHold ?? 0} on hold`}
          icon={BadgeCheck}
          tone="success"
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
              placeholder="Search candidates by name, email or mobile"
            />
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All Status</option>
              {Object.entries(STATUS_OPTIONS[tab]).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          {tab === 'documents' ? (
            <Field label="Document type">
              <Select value={docType} onChange={(e) => setDocType(e.target.value)}>
                <option value="">All Document Types</option>
                {Object.entries(DOC_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Office">
              <Select
                value={officeLocation}
                onChange={(e) => setOfficeLocation(e.target.value)}
              >
                <option value="">All offices</option>
                {offices.map((o) => (
                  <option key={o._id || o.id} value={o._id || o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-2 sm:col-span-2">
            <Field label="Added from">
              <Input
                type="date"
                value={from}
                max={to || undefined}
                onChange={(e) => setFrom(e.target.value)}
              />
            </Field>
            <Field label="To">
              <Input
                type="date"
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
              />
            </Field>
          </div>
        </div>
        {filtersActive && (
          <div className="mt-3 flex justify-end">
            <Button variant="ghost" size="sm" icon={RotateCcw} onClick={reset}>
              Reset filters
            </Button>
          </div>
        )}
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
            message={filtersActive ? 'No candidates match these filters.' : empty.message}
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
                  Add the first candidate
                </Button>
              )
            }
          />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Candidate</th>
                  <th>Role</th>
                  <th>Office</th>
                  <th>{tab === 'documents' ? 'Documents' : tab === 'background' ? 'Checks' : 'Checklist'}</th>
                  <th>Stage</th>
                  <th>Status</th>
                  <th>Joining</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    className="cursor-pointer"
                    onClick={() => setOpenId(row.id)}
                  >
                    <td>
                      <p className="text-[0.85rem] font-semibold text-navy-900">{row.name}</p>
                      <p className="text-[0.74rem] text-slateish-500">{row.email}</p>
                    </td>
                    <td className="whitespace-nowrap">
                      <p className="text-[0.82rem] text-slateish-700">
                        {row.designation || '—'}
                      </p>
                      <p className="text-[0.72rem] text-slateish-400">{row.department}</p>
                    </td>
                    <td className="whitespace-nowrap text-[0.8rem] text-slateish-600">
                      {row.officeLocation?.name || '—'}
                    </td>
                    <td className="min-w-[11rem]">
                      <PhaseCell tab={tab} row={row} />
                    </td>
                    <td className="whitespace-nowrap">
                      <Badge variant="neutral">{ONBOARDING_STAGE_LABELS[row.stage]}</Badge>
                    </td>
                    <td className="whitespace-nowrap">
                      <StatusPill badgeClass={ONBOARDING_STATUS_BADGE[row.status]}>
                        {ONBOARDING_STATUS_LABELS[row.status]}
                      </StatusPill>
                    </td>
                    <td className="whitespace-nowrap">
                      <p className="text-[0.8rem] tnum text-slateish-700">
                        {row.joiningDate ? formatDateKey(row.joiningDate) : '—'}
                      </p>
                      <p className="text-[0.72rem] text-slateish-400">
                        added {timeAgo(row.createdAt)}
                      </p>
                    </td>
                    <td className="text-right">
                      <div
                        className="flex justify-end gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={UserRoundSearch}
                          onClick={() => setOpenId(row.id)}
                        >
                          Review
                        </Button>
                        {!row.employee && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setEditing(row);
                              setFormOpen(true);
                            }}
                          >
                            Edit
                          </Button>
                        )}
                        {isSuperAdmin && !row.employee && (
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={Trash2}
                            onClick={() => setDeleting(row)}
                            aria-label={`Remove ${row.name}`}
                          />
                        )}
                      </div>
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

      <CandidateForm
        open={formOpen}
        candidate={editing}
        offices={offices}
        onClose={() => setFormOpen(false)}
        onSaved={reload}
      />

      {openId && (
        <CandidateDrawer
          candidateId={openId}
          offices={offices}
          shifts={shifts}
          onClose={() => setOpenId(null)}
          onChanged={reload}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={removeCandidate}
        loading={removing}
        title={`Remove ${deleting?.name || 'this candidate'}?`}
        confirmLabel="Remove"
        message={
          'Their uploaded identity documents will be deleted from storage along with the ' +
          'record. This cannot be undone — a snapshot is kept in the audit log.'
        }
      />
    </>
  );
}

/**
 * The one column that changes with the tab: each phase has a different idea
 * of what "progress" means, and a single generic progress bar would hide the
 * thing the reviewer actually came to see.
 */
function PhaseCell({ tab, row }) {
  if (tab === 'documents') {
    const { total, verified, pending, rejected, resubmit, missingRequired } = row.documents;
    if (!total) {
      return <span className="text-[0.78rem] text-slateish-400">Nothing uploaded</span>;
    }
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap gap-1">
          {verified > 0 && <Badge variant="success">{verified} verified</Badge>}
          {pending > 0 && <Badge variant="warning">{pending} to review</Badge>}
          {resubmit > 0 && <Badge variant="info">{resubmit} resubmit</Badge>}
          {rejected > 0 && <Badge variant="danger">{rejected} rejected</Badge>}
        </div>
        {missingRequired.length > 0 && (
          <p className="text-[0.72rem] text-slateish-500">
            {missingRequired.length} required document
            {missingRequired.length === 1 ? '' : 's'} missing
          </p>
        )}
      </div>
    );
  }

  if (tab === 'background') {
    const { verdict, outstanding, total, flagged, failed } = row.background;
    return (
      <div className="space-y-1">
        <StatusPill badgeClass={CHECK_VERDICT_BADGE[verdict]}>
          {CHECK_VERDICT_LABELS[verdict] || verdict}
        </StatusPill>
        <p className="text-[0.72rem] text-slateish-500">
          {outstanding} of {total} open
          {flagged > 0 && ` · ${flagged} flagged`}
          {failed > 0 && ` · ${failed} failed`}
        </p>
      </div>
    );
  }

  const { progress, settled, total, complete } = row.orientation;
  return (
    <div className="space-y-1.5">
      <ProgressBar value={progress} tone={complete ? 'success' : 'accent'} />
      <p className="text-[0.72rem] tnum text-slateish-500">
        {settled} of {total} tasks done
      </p>
    </div>
  );
}
