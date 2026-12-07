import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlarmClock,
  CalendarCheck,
  CalendarDays,
  CalendarX,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  MapPin,
  Percent,
  PlaneTakeoff,
  Timer,
} from 'lucide-react';
import { attendanceApi } from '../../services/api';
import AuthImage from '../../components/ui/AuthImage';
import {
  Button,
  Card,
  DetailRow,
  EmptyState,
  ErrorState,
  LoadingBlock,
  Modal,
  PageHeader,
  Pagination,
  SkeletonRows,
  StatCard,
  StatusPill,
  Tabs,
} from '../../components/ui';
import {
  DAY_SHORT,
  STATUS_BADGE,
  STATUS_LABELS,
  VERIFICATION_BADGE,
  VERIFICATION_LABELS,
  formatDateKey,
  formatDistance,
  formatMinutes,
  formatPercent,
  formatScore,
  formatTime,
  monthKeyBounds,
  monthLabel,
} from '../../utils/format';

const PAGE_LIMIT = 25;

/**
 * One loader with a cancelled flag, reused by the three independent requests
 * this page makes. `fetcher` must be a `useCallback` so it changes exactly when
 * the query does.
 */
function useResource(fetcher, { enabled = true } = {}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const signal = { cancelled: false };
    setLoading(true);
    setError('');
    (async () => {
      try {
        const result = await fetcher();
        if (signal.cancelled) return;
        setData(result);
      } catch (err) {
        if (signal.cancelled) return;
        setError(err.message);
      } finally {
        if (!signal.cancelled) setLoading(false);
      }
    })();
    return () => {
      signal.cancelled = true;
    };
  }, [fetcher, enabled, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { data, loading, error, reload };
}

/* ── Calendar cell styling ────────────────────────────────────────────── */

const DISPLAY_STYLE = {
  present: 'border-success/30 bg-success-soft text-success-dark',
  late: 'border-warning/40 bg-warning-soft text-warning-dark',
  half_day: 'border-warning/30 bg-warning-soft/60 text-warning-dark',
  absent: 'border-danger/30 bg-danger-soft text-danger-dark',
  on_leave: 'border-accent/30 bg-accent-soft text-accent-dark',
  weekly_off: 'border-slateish-200 bg-slateish-100 text-slateish-400',
  upcoming: 'border-dashed border-slateish-200 bg-white text-slateish-300',
};

const LEGEND = ['present', 'late', 'half_day', 'absent', 'on_leave', 'weekly_off', 'upcoming'];

export default function MyAttendance() {
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [tab, setTab] = useState('calendar');
  const [page, setPage] = useState(1);
  const [openRecord, setOpenRecord] = useState(null); // a full record from history
  const [openRecordId, setOpenRecordId] = useState(null); // an id to fetch

  const { start, end } = monthKeyBounds(cursor);
  const monthKey = start.slice(0, 7);
  const thisMonthKey = monthKeyBounds(new Date()).start.slice(0, 7);
  const isCurrentMonth = monthKey === thisMonthKey;

  const shiftMonth = (delta) => {
    setPage(1);
    setCursor((c) => new Date(c.getFullYear(), c.getMonth() + delta, 1));
  };

  const fetchSummary = useCallback(
    () => attendanceApi.summary({ from: start, to: end }).then((r) => r.data),
    [start, end]
  );
  const fetchHistory = useCallback(
    () => attendanceApi.history({ from: start, to: end }).then((r) => r.data),
    [start, end]
  );
  const fetchList = useCallback(
    () =>
      attendanceApi
        .list({ from: start, to: end, page, limit: PAGE_LIMIT })
        .then((r) => ({ rows: r.data, meta: r.meta })),
    [start, end, page]
  );

  const summary = useResource(fetchSummary);
  const history = useResource(fetchHistory, { enabled: tab === 'calendar' });
  const list = useResource(fetchList, { enabled: tab === 'list' });

  const closeDetail = () => {
    setOpenRecord(null);
    setOpenRecordId(null);
  };

  return (
    <>
      <PageHeader
        title="My Attendance"
        subtitle="Every day recorded for you, as a calendar or a list. Open a day to see the photos and location checks behind it."
        actions={
          <div className="flex items-center gap-1 rounded-xl border border-slateish-300 bg-white p-1">
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronLeft}
              onClick={() => shiftMonth(-1)}
              aria-label="Previous month"
            />
            <span className="min-w-[8.5rem] px-1 text-center text-[0.82rem] font-semibold text-navy-900">
              {monthLabel(start)}
            </span>
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronRight}
              onClick={() => shiftMonth(1)}
              disabled={isCurrentMonth}
              aria-label="Next month"
            />
            {!isCurrentMonth && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPage(1);
                  const now = new Date();
                  setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
                }}
              >
                This month
              </Button>
            )}
          </div>
        }
      />

      <MonthSummary state={summary} />

      <div className="mt-6">
        <Tabs
          tabs={[
            { value: 'calendar', label: 'Calendar' },
            { value: 'list', label: 'List' },
          ]}
          active={tab}
          onChange={setTab}
        />

        {tab === 'calendar' ? (
          <CalendarView
            state={history}
            monthStart={start}
            onOpen={(record) => setOpenRecord(record)}
          />
        ) : (
          <ListView
            state={list}
            page={page}
            onPage={setPage}
            onOpen={(id) => setOpenRecordId(id)}
          />
        )}
      </div>

      <DetailModal
        open={Boolean(openRecord || openRecordId)}
        record={openRecord}
        recordId={openRecordId}
        onClose={closeDetail}
      />
    </>
  );
}

/* ── Summary strip ────────────────────────────────────────────────────── */

function MonthSummary({ state }) {
  if (state.loading && !state.data) {
    return (
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <StatCard key={i} label="Loading" value="" loading />
        ))}
      </div>
    );
  }

  if (state.error) {
    return (
      <Card>
        <ErrorState message={state.error} onRetry={state.reload} />
      </Card>
    );
  }

  const s = state.data;
  if (!s) return null;

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
      <StatCard
        label="Present"
        value={s.presentDays}
        sublabel={`of ${s.scheduledDays} scheduled`}
        icon={CalendarCheck}
        tone="success"
      />
      <StatCard label="Absent" value={s.absentDays} icon={CalendarX} tone="danger" />
      <StatCard label="Late" value={s.lateArrivals} icon={AlarmClock} tone="warning" />
      <StatCard label="On leave" value={s.leaveDays} icon={PlaneTakeoff} tone="accent" />
      <StatCard
        label="Hours worked"
        value={`${s.totalWorkingHours}h`}
        sublabel={`${formatMinutes(s.averageWorkingMinutes)} average`}
        icon={Timer}
        tone="navy"
      />
      <StatCard
        label="Attendance"
        value={formatPercent(s.attendancePercentage)}
        sublabel={`${s.halfDays} half day${s.halfDays === 1 ? '' : 's'}`}
        icon={Percent}
        tone="neutral"
      />
    </div>
  );
}

/* ── Calendar ─────────────────────────────────────────────────────────── */

function CalendarView({ state, monthStart, onOpen }) {
  const cells = useMemo(() => {
    const days = state.data?.days || [];
    if (!days.length) return [];
    const [y, m] = monthStart.split('-').map(Number);
    const leading = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return [...Array.from({ length: leading }, () => null), ...days];
  }, [state.data, monthStart]);

  if (state.loading && !state.data) {
    return (
      <Card>
        <LoadingBlock label="Loading your calendar…" />
      </Card>
    );
  }

  if (state.error) {
    return (
      <Card>
        <ErrorState message={state.error} onRetry={state.reload} />
      </Card>
    );
  }

  if (!cells.length) {
    return (
      <Card>
        <EmptyState
          icon={CalendarDays}
          title="Nothing to show for this month"
          message="Pick another month, or scan the QR code at your workplace to start recording days."
        />
      </Card>
    );
  }

  return (
    <>
      <Card className="p-3 sm:p-5">
        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {DAY_SHORT.map((d) => (
            <div
              key={d}
              className="pb-1 text-center text-[0.65rem] font-bold uppercase tracking-wider text-slateish-400"
            >
              <span className="hidden sm:inline">{d}</span>
              <span className="sm:hidden">{d[0]}</span>
            </div>
          ))}

          {cells.map((day, index) => {
            if (!day) return <div key={`pad-${index}`} aria-hidden="true" />;
            const record = day.attendance;
            const style = DISPLAY_STYLE[day.display] || DISPLAY_STYLE.upcoming;
            const dayNumber = Number(day.date.slice(8, 10));
            const label = `${formatDateKey(day.date)} — ${
              STATUS_LABELS[day.display] || day.display
            }`;

            const content = (
              <>
                <span className="text-[0.85rem] font-bold tnum sm:text-base">{dayNumber}</span>
                {record ? (
                  <span className="mt-0.5 hidden text-[0.62rem] font-semibold tnum sm:block">
                    {record.clockIn?.time ? formatTime(record.clockIn.time) : '—'}
                  </span>
                ) : (
                  <span className="mt-0.5 hidden truncate text-[0.6rem] font-semibold sm:block">
                    {day.display === 'weekly_off' ? 'Off' : ''}
                  </span>
                )}
              </>
            );

            return record ? (
              <button
                key={day.date}
                type="button"
                onClick={() => onOpen(record)}
                title={label}
                aria-label={label}
                className={`flex aspect-square flex-col items-center justify-center rounded-xl border
                            transition hover:shadow-card-hover focus-visible:ring-2 ${style}`}
              >
                {content}
              </button>
            ) : (
              <div
                key={day.date}
                title={label}
                className={`flex aspect-square flex-col items-center justify-center rounded-xl border ${style}`}
              >
                {content}
              </div>
            );
          })}
        </div>
      </Card>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        {LEGEND.map((key) => (
          <span key={key} className="flex items-center gap-1.5 text-[0.75rem] text-slateish-500">
            <span
              className={`h-3 w-3 rounded border ${DISPLAY_STYLE[key]}`}
              aria-hidden="true"
            />
            {STATUS_LABELS[key] || key}
          </span>
        ))}
        <span className="text-[0.75rem] text-slateish-400">
          Days with a record are clickable.
        </span>
      </div>
    </>
  );
}

/* ── List ─────────────────────────────────────────────────────────────── */

function ListView({ state, page, onPage, onOpen }) {
  if (state.loading && !state.data) {
    return (
      <Card>
        <SkeletonRows rows={6} cols={6} />
      </Card>
    );
  }

  if (state.error) {
    return (
      <Card>
        <ErrorState message={state.error} onRetry={state.reload} />
      </Card>
    );
  }

  const rows = state.data?.rows || [];
  const meta = state.data?.meta;

  if (!rows.length) {
    return (
      <Card>
        <EmptyState
          icon={CalendarDays}
          title="No records in this month"
          message="Try a different month. Days are added when you scan the QR code at your workplace."
        />
      </Card>
    );
  }

  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Clock in</th>
            <th>Clock out</th>
            <th>Working hours</th>
            <th>Status</th>
            <th>Verification</th>
            <th className="text-right">Detail</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap font-semibold text-navy-900">
                {formatDateKey(r.date, { withDay: true })}
              </td>
              <td className="tnum whitespace-nowrap">
                {r.clockIn?.time ? formatTime(r.clockIn.time) : '—'}
              </td>
              <td className="tnum whitespace-nowrap">
                {r.clockOut?.time ? formatTime(r.clockOut.time) : '—'}
              </td>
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
              <td className="text-right">
                <Button variant="ghost" size="sm" icon={Eye} onClick={() => onOpen(r.id)}>
                  View
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {meta && (
        <Pagination
          page={page}
          pages={meta.pages}
          total={meta.total}
          limit={meta.limit}
          onPage={onPage}
        />
      )}
    </div>
  );
}

/* ── Detail ───────────────────────────────────────────────────────────── */

/**
 * The calendar already holds the full record, but the paginated list is served
 * without the workplace photo, so a row opened from there is re-fetched.
 */
function DetailModal({ open, record, recordId, onClose }) {
  const [fetched, setFetched] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    async (signal) => {
      if (!recordId) return;
      setLoading(true);
      setError('');
      try {
        const res = await attendanceApi.get(recordId);
        if (signal?.cancelled) return;
        setFetched(res.data);
      } catch (err) {
        if (signal?.cancelled) return;
        setError(err.message);
      } finally {
        if (!signal?.cancelled) setLoading(false);
      }
    },
    [recordId]
  );

  useEffect(() => {
    if (!recordId) {
      setFetched(null);
      setError('');
      return undefined;
    }
    const signal = { cancelled: false };
    load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [recordId, load]);

  const data = record || fetched;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={data ? formatDateKey(data.date, { withDay: true }) : 'Attendance detail'}
      subtitle={data ? STATUS_LABELS[data.status] || data.status : undefined}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {loading && !data && <LoadingBlock label="Loading the detail…" />}
      {error && !data && <ErrorState message={error} onRetry={() => load()} />}

      {data && (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <StatusPill badgeClass={STATUS_BADGE[data.status]}>
              {STATUS_LABELS[data.status] || data.status}
            </StatusPill>
            <StatusPill badgeClass={VERIFICATION_BADGE[data.verificationStatus]}>
              {VERIFICATION_LABELS[data.verificationStatus] || data.verificationStatus}
            </StatusPill>
            {data.isManual && <StatusPill badgeClass="badge-neutral">Entered manually</StatusPill>}
          </div>

          <div>
            <DetailRow label="Clock in">
              <span className="tnum">
                {data.clockIn?.time ? formatTime(data.clockIn.time) : '—'}
              </span>
            </DetailRow>
            <DetailRow label="Clock out">
              <span className="tnum">
                {data.clockOut?.time ? formatTime(data.clockOut.time) : '—'}
              </span>
            </DetailRow>
            <DetailRow label="Working hours">
              <span className="tnum">
                {data.workingHoursLabel || formatMinutes(data.workingMinutes)}
              </span>
            </DetailRow>
            {data.lateByMinutes > 0 && (
              <DetailRow label="Late by">
                <span className="tnum">{formatMinutes(data.lateByMinutes)}</span>
              </DetailRow>
            )}
            {data.notes && <DetailRow label="Notes">{data.notes}</DetailRow>}
            {data.reviewNote && <DetailRow label="Reviewer note">{data.reviewNote}</DetailRow>}
          </div>

          <PunchDetail title="Clock in" punch={data.clockIn} />
          <PunchDetail title="Clock out" punch={data.clockOut} />
        </div>
      )}
    </Modal>
  );
}

function PunchDetail({ title, punch }) {
  if (!punch) return null;

  const photos = [
    { label: 'Live selfie', src: punch.selfieUrl },
    { label: 'Workplace photo', src: punch.background?.imageUrl },
  ].filter((p) => p.src);

  return (
    <div className="rounded-2xl border border-slateish-200 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-[0.85rem] font-bold text-navy-900">
          <Clock size={14} className="text-slateish-400" />
          {title}
          <span className="font-semibold tnum text-slateish-600">{formatTime(punch.time)}</span>
        </p>
        {punch.source && (
          <StatusPill badgeClass={punch.source === 'manual' ? 'badge-neutral' : 'badge-info'}>
            {punch.source === 'manual' ? 'Manual' : 'QR scan'}
          </StatusPill>
        )}
      </div>

      {photos.length > 0 && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {photos.map((p) => (
            <figure key={p.label}>
              <AuthImage
                src={p.src}
                alt={`${title} — ${p.label.toLowerCase()}`}
                className="aspect-[3/4] w-full rounded-xl object-cover"
              />
              <figcaption className="mt-1.5 text-[0.72rem] font-semibold uppercase tracking-wider text-slateish-400">
                {p.label}
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      <div className="mt-3">
        {punch.location?.distanceMeters != null && (
          <DetailRow label="Distance from the office">
            <span className="inline-flex items-center gap-1.5 tnum">
              <MapPin size={13} className="text-slateish-400" />
              {formatDistance(punch.location.distanceMeters)}
              {punch.location.geofenceRadiusMeters != null && (
                <span className="font-medium text-slateish-500">
                  (allowed {formatDistance(punch.location.geofenceRadiusMeters)})
                </span>
              )}
            </span>
          </DetailRow>
        )}
        {punch.location?.withinGeofence != null && (
          <DetailRow label="Inside the geofence">
            <span className={punch.location.withinGeofence ? 'text-success-dark' : 'text-danger'}>
              {punch.location.withinGeofence ? 'Yes' : 'No'}
            </span>
          </DetailRow>
        )}
        {punch.background?.score != null && (
          <DetailRow label="Background similarity">
            <span className="tnum">
              {formatScore(punch.background.score)}
              {punch.background.threshold != null && (
                <span className="font-medium text-slateish-500">
                  {' '}
                  (needs {formatScore(punch.background.threshold)})
                </span>
              )}
            </span>
          </DetailRow>
        )}
        {punch.background?.status && (
          <DetailRow label="Background check">
            <StatusPill badgeClass={VERIFICATION_BADGE[punch.background.status]}>
              {VERIFICATION_LABELS[punch.background.status] || punch.background.status}
            </StatusPill>
          </DetailRow>
        )}
        {punch.background?.detail && (
          <DetailRow label="Check detail">{punch.background.detail}</DetailRow>
        )}
      </div>
    </div>
  );
}
