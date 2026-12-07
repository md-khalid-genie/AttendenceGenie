import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarCheck, CalendarDays, Globe2, MapPin, Sparkles } from 'lucide-react';
import { holidayApi } from '../../services/api';
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  Select,
  StatusPill,
} from '../../components/ui';
import { formatDateKey, monthLabel, todayKey } from '../../utils/format';

const TYPE_BADGE = { public: 'badge-info', optional: 'badge-neutral', company: 'badge-success' };
const TYPE_LABEL = { public: 'Public holiday', optional: 'Optional', company: 'Company holiday' };

const CURRENT_YEAR = new Date().getFullYear();
const YEARS = [CURRENT_YEAR - 2, CURRENT_YEAR - 1, CURRENT_YEAR, CURRENT_YEAR + 1];

export default function Holidays() {
  const [year, setYear] = useState(CURRENT_YEAR);
  const [holidays, setHolidays] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const res = await holidayApi.list({ year });
        if (signal?.cancelled) return;
        setHolidays(Array.isArray(res.data) ? res.data : []);
      } catch (err) {
        if (signal?.cancelled) return;
        setError(err.message);
      } finally {
        if (!signal?.cancelled) setLoading(false);
      }
    },
    [year]
  );

  useEffect(() => {
    const signal = { cancelled: false };
    load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  const today = todayKey();

  const { months, nextKey, upcomingCount } = useMemo(() => {
    const sorted = [...holidays].sort((a, b) => a.date.localeCompare(b.date));
    const grouped = [];
    for (const holiday of sorted) {
      const key = holiday.date.slice(0, 7);
      const last = grouped[grouped.length - 1];
      if (last && last.key === key) last.items.push(holiday);
      else grouped.push({ key, items: [holiday] });
    }
    const upcoming = sorted.filter((h) => h.date >= today);
    return {
      months: grouped,
      nextKey: upcoming[0]?.date || null,
      upcomingCount: upcoming.length,
    };
  }, [holidays, today]);

  return (
    <>
      <PageHeader
        title="Holiday Calendar"
        subtitle={
          loading
            ? 'Loading the calendar…'
            : holidays.length
            ? `${holidays.length} holiday${holidays.length === 1 ? '' : 's'} in ${year}${
                upcomingCount ? ` · ${upcomingCount} still ahead` : ''
              }`
            : `No holidays recorded for ${year}.`
        }
        actions={
          <Select
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            aria-label="Choose a year"
            className="w-32"
          >
            {YEARS.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        }
      />

      {loading && !holidays.length ? (
        <Card>
          <LoadingBlock label="Loading holidays…" />
        </Card>
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => load()} />
        </Card>
      ) : !holidays.length ? (
        <Card>
          <EmptyState
            icon={CalendarDays}
            title={`No holidays recorded for ${year}`}
            message="Your administrator publishes the holiday calendar. Try another year, or check back once it has been set up."
          />
        </Card>
      ) : (
        <div className="space-y-6">
          {months.map((month) => (
            <section key={month.key}>
              <h2 className="mb-2.5 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-slateish-400">
                <CalendarDays size={14} />
                {monthLabel(`${month.key}-01`)}
              </h2>
              <div className="space-y-3">
                {month.items.map((holiday) => (
                  <HolidayRow
                    key={holiday.id}
                    holiday={holiday}
                    past={holiday.date < today}
                    isNext={holiday.date === nextKey}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

function HolidayRow({ holiday, past, isNext }) {
  const [, , day] = holiday.date.split('-');

  return (
    <Card
      className={`flex items-start gap-4 p-4 sm:p-5 ${
        past ? 'opacity-60' : ''
      } ${isNext ? 'border-accent/40 ring-1 ring-accent/30' : ''}`}
    >
      <div
        className={`flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl ${
          past ? 'bg-slateish-100 text-slateish-500' : 'bg-navy-50 text-navy-800'
        }`}
      >
        <span className="text-lg font-bold tnum leading-none">{day}</span>
        <span className="mt-0.5 text-[0.6rem] font-bold uppercase tracking-wider">
          {formatDateKey(holiday.date, { withDay: true, withYear: false }).split(' ')[0].replace(',', '')}
        </span>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[0.95rem] font-bold text-navy-900">{holiday.name}</h3>
          <StatusPill badgeClass={TYPE_BADGE[holiday.type] || 'badge-neutral'}>
            {TYPE_LABEL[holiday.type] || holiday.type}
          </StatusPill>
          {isNext && (
            <StatusPill badgeClass="badge-info" icon={Sparkles}>
              Next up
            </StatusPill>
          )}
          {past && <StatusPill badgeClass="badge-neutral">Passed</StatusPill>}
        </div>

        <p className="mt-1 text-[0.82rem] font-medium tnum text-slateish-500">
          {formatDateKey(holiday.date, { withDay: true })}
        </p>

        {holiday.description && (
          <p className="mt-1.5 text-[0.85rem] leading-relaxed text-slateish-600">
            {holiday.description}
          </p>
        )}

        <p className="mt-2 flex items-center gap-1.5 text-[0.75rem] text-slateish-400">
          {holiday.officeLocation ? (
            <>
              <MapPin size={13} />
              {holiday.officeLocation.name} only
            </>
          ) : (
            <>
              <Globe2 size={13} />
              All offices
            </>
          )}
        </p>
      </div>

      {!past && (
        <CalendarCheck
          size={18}
          className="hidden shrink-0 text-slateish-300 sm:block"
          aria-hidden="true"
        />
      )}
    </Card>
  );
}
