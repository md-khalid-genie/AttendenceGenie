import { useCallback, useEffect, useState } from 'react';
import { Building2, CalendarDays, Clock, Info, Lock, MapPin, Users } from 'lucide-react';
import { dashboardApi, shiftApi } from '../../services/api';
import {
  Alert,
  Card,
  CardHeader,
  DetailRow,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  StatusPill,
} from '../../components/ui';
import { DAY_NAMES, DAY_SHORT, formatDistance, formatWorkingDays } from '../../utils/format';

/** 'HH:mm' plus a number of minutes, back as 'HH:mm'. */
function addMinutes(hhmm, minutes) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!match) return null;
  const total = (Number(match[1]) * 60 + Number(match[2]) + (Number(minutes) || 0) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export default function MyShift() {
  const [overview, setOverview] = useState(null);
  const [shifts, setShifts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const [dash, roster] = await Promise.all([dashboardApi.employee(), shiftApi.list()]);
      if (signal?.cancelled) return;
      setOverview(dash.data);
      setShifts(Array.isArray(roster.data) ? roster.data : []);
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

  if (loading && !overview) {
    return (
      <>
        <PageHeader title="My Shift & Roster" />
        <Card>
          <LoadingBlock label="Loading your shift…" />
        </Card>
      </>
    );
  }

  if (error) {
    return (
      <>
        <PageHeader title="My Shift & Roster" />
        <Card>
          <ErrorState message={error} onRetry={() => load()} />
        </Card>
      </>
    );
  }

  if (!overview) return null;

  const { shift, office } = overview.employee;
  // Match the roster row by id. Names are not unique, so falling back to a
  // name comparison is only for payloads that predate the id being included.
  const isMyShift = (s) =>
    Boolean(shift) &&
    (shift.id ? String(s._id || s.id) === String(shift.id) : s.name === shift.name);
  const mineInRoster = shifts.find(isMyShift) || null;

  return (
    <>
      <PageHeader
        title="My Shift & Roster"
        subtitle="The hours you are expected to work, and every shift the company runs."
      />

      {shift ? (
        <MyShiftCard shift={shift} rosterRow={mineInRoster} />
      ) : (
        <Card>
          <EmptyState
            icon={Clock}
            title="No shift assigned"
            message="You have no shift of your own and no company default is set, so arrivals are not graded against a start time. Ask your administrator to assign you a shift."
          />
        </Card>
      )}

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <OfficeCard office={office} />
        <Card className="overflow-hidden">
          <CardHeader title="Changing your shift" icon={Lock} />
          <div className="p-5">
            <Alert variant="info" icon={Info}>
              Only an administrator can move you onto a different shift. If your hours have
              changed, or the shift shown here is not the one you work, speak to your HR
              administrator — nothing on this page can be edited from the employee portal.
            </Alert>
          </div>
        </Card>
      </div>

      <Card className="mt-5 overflow-hidden">
        <CardHeader
          title="All shifts in the company"
          subtitle="For reference, so you know which roster you are on"
          icon={Users}
        />
        {!shifts.length ? (
          <EmptyState
            icon={Clock}
            title="No shifts have been set up"
            message="Once your administrator defines the company's shifts they will be listed here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Shift</th>
                  <th>Hours</th>
                  <th>Grace</th>
                  <th>Working days</th>
                  <th>On this shift</th>
                </tr>
              </thead>
              <tbody>
                {shifts.map((s) => {
                  const isMine = isMyShift(s);
                  return (
                    <tr key={s._id} className={isMine ? 'bg-navy-50/60' : undefined}>
                      <td>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-navy-900">{s.name}</span>
                          {isMine && <StatusPill badgeClass="badge-info">Yours</StatusPill>}
                          {s.isDefault && (
                            <StatusPill badgeClass="badge-neutral">Default</StatusPill>
                          )}
                          {!s.isActive && (
                            <StatusPill badgeClass="badge-neutral">Not in use</StatusPill>
                          )}
                        </div>
                      </td>
                      <td className="tnum whitespace-nowrap">
                        {s.startTime} – {s.endTime}
                      </td>
                      <td className="tnum whitespace-nowrap">{s.graceMinutes} min</td>
                      <td className="whitespace-nowrap">{formatWorkingDays(s.workingDays)}</td>
                      <td className="tnum">{s.employeeCount}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function MyShiftCard({ shift, rosterRow }) {
  const lateAfter = addMinutes(shift.startTime, shift.graceMinutes);
  const workingDays = shift.workingDays?.length ? shift.workingDays : [];

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-4 bg-navy-900 px-5 py-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-[0.7rem] font-bold uppercase tracking-wider text-navy-300">
            Your assigned shift
          </p>
          <h2 className="mt-1 text-2xl font-bold text-white">{shift.name}</h2>
          {rosterRow?.employeeCount > 0 && (
            <p className="mt-1 text-[0.8rem] text-navy-200">
              {rosterRow.employeeCount} employee{rosterRow.employeeCount === 1 ? '' : 's'} work this
              shift
            </p>
          )}
        </div>
        <div className="shrink-0 rounded-2xl bg-white/10 px-5 py-3 text-center">
          <p className="text-[0.7rem] font-bold uppercase tracking-wider text-navy-300">Hours</p>
          <p className="mt-0.5 text-xl font-bold tnum text-white">
            {shift.startTime} – {shift.endTime}
          </p>
        </div>
      </div>

      <div className="grid gap-5 p-5 lg:grid-cols-2">
        <div>
          <p className="flex items-center gap-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <Clock size={13} />
            Lateness
          </p>
          {lateAfter ? (
            <p className="mt-2 text-[0.9rem] leading-relaxed text-slateish-700">
              Your shift starts at{' '}
              <span className="font-bold tnum text-navy-900">{shift.startTime}</span>. You have a{' '}
              <span className="font-bold tnum text-navy-900">{shift.graceMinutes} minute</span>{' '}
              grace period, so you are marked late only if you clock in after{' '}
              <span className="font-bold tnum text-navy-900">{lateAfter}</span>.
            </p>
          ) : (
            <p className="mt-2 text-[0.9rem] text-slateish-700">
              Your shift starts at{' '}
              <span className="font-bold tnum text-navy-900">{shift.startTime}</span>.
            </p>
          )}
        </div>

        <div>
          <p className="flex items-center gap-2 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <CalendarDays size={13} />
            Working days
          </p>
          <div className="mt-2 flex gap-1.5">
            {DAY_SHORT.map((label, index) => {
              const works = workingDays.includes(index);
              return (
                <span
                  key={label}
                  title={`${DAY_NAMES[index]} — ${works ? 'working day' : 'weekly off'}`}
                  className={`flex h-9 flex-1 items-center justify-center rounded-xl border text-[0.72rem] font-bold uppercase ${
                    works
                      ? 'border-navy-900 bg-navy-900 text-white'
                      : 'border-slateish-200 bg-slateish-50 text-slateish-400'
                  }`}
                >
                  {label[0]}
                </span>
              );
            })}
          </div>
          <p className="mt-2 text-[0.82rem] text-slateish-500">
            {workingDays.length
              ? `${formatWorkingDays(workingDays)} — the other days are your weekly off.`
              : 'No working days are set on this shift.'}
          </p>
        </div>
      </div>
    </Card>
  );
}

function OfficeCard({ office }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader title="Your office" icon={Building2} />
      {!office ? (
        <EmptyState
          icon={Building2}
          title="No office assigned"
          message="Attendance cannot be verified without an office to measure your location against. Ask your administrator to assign you one."
        />
      ) : (
        <div className="p-5">
          <h3 className="text-base font-bold text-navy-900">{office.name}</h3>
          {office.address && (
            <p className="mt-1 flex gap-2 text-[0.85rem] leading-relaxed text-slateish-600">
              <MapPin size={15} className="mt-0.5 shrink-0 text-slateish-400" />
              {office.address}
            </p>
          )}

          <div className="mt-4">
            {office.geofenceRadiusMeters != null && (
              <DetailRow label="Geofence">
                <span className="tnum">{formatDistance(office.geofenceRadiusMeters)}</span>
              </DetailRow>
            )}
            {office.timezone && <DetailRow label="Timezone">{office.timezone}</DetailRow>}
          </div>

          {office.geofenceRadiusMeters != null && (
            <p className="mt-3 rounded-xl bg-slateish-50 px-3.5 py-3 text-[0.82rem] leading-relaxed text-slateish-600">
              When you scan the QR code, your phone&apos;s location must be within{' '}
              <span className="font-semibold text-navy-900">
                {formatDistance(office.geofenceRadiusMeters)}
              </span>{' '}
              of this office. Scan from further away and the attendance is refused, so make sure
              you are on site and that location access is allowed.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
