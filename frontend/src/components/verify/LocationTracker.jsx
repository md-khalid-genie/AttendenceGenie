import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Crosshair,
  Navigation,
  Radio,
  Target,
  XCircle,
} from 'lucide-react';
import { formatDistance } from '../../utils/format';

/**
 * Live GPS readout for the location step.
 *
 * Shows the distance to the office updating in real time rather than a single
 * pass/fail verdict, so an employee who is nearly in range can walk the last
 * few metres and watch it resolve instead of guessing and re-tapping.
 *
 * Everything here is presentation. The server re-checks the coordinates on
 * submit, so a value shown as "inside" is a hint, not an authorisation.
 */

/** Initial bearing from one point to another, in degrees from north. */
function bearingDegrees(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compassPoint = (deg) => COMPASS[Math.round(deg / 45) % 8];

export default function LocationTracker({
  position,
  office,
  distance,
  withinFence,
  tracking,
  updatedAt,
  readingCount,
  accuracyLimit,
}) {
  const [secondsAgo, setSecondsAgo] = useState(0);

  // A "live" readout that silently froze would be worse than no readout, so
  // show how stale the last fix is.
  useEffect(() => {
    if (!updatedAt) return undefined;
    const tick = () => setSecondsAgo(Math.floor((Date.now() - updatedAt) / 1000));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [updatedAt]);

  if (!position) {
    return (
      <div className="mt-5 flex flex-col items-center rounded-2xl bg-slateish-50 px-6 py-10 text-center">
        <span className="relative flex h-16 w-16 items-center justify-center rounded-full bg-accent-soft text-accent">
          <Crosshair size={26} />
          <span className="absolute inset-0 animate-pulse-ring rounded-full border-2 border-accent" />
        </span>
        <p className="mt-4 text-[0.85rem] font-semibold text-slateish-700">
          Acquiring your position…
        </p>
        <p className="mt-1 text-[0.78rem] text-slateish-500">
          This can take a few seconds indoors while the GPS sharpens.
        </p>
      </div>
    );
  }

  const radius = office.geofenceRadiusMeters;
  const accurate = position.accuracyMeters <= accuracyLimit;
  // How close they are, as a fraction of a 10x-radius approach corridor —
  // gives a usable bar whether they are 20 m or 2 km away.
  const corridor = Math.max(radius * 10, 500);
  const progress = Math.max(0, Math.min(100, (1 - distance / corridor) * 100));

  const bearing = bearingDegrees(
    position.latitude,
    position.longitude,
    office.latitude,
    office.longitude
  );

  return (
    <div className="mt-5 space-y-3">
      {/* Headline verdict */}
      <div
        className={`rounded-2xl border p-4 transition-colors ${
          withinFence
            ? 'border-success/25 bg-success-soft'
            : 'border-danger/25 bg-danger-soft'
        }`}
      >
        <div className="flex items-start gap-3">
          <span
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white ${
              withinFence ? 'bg-success' : 'bg-danger'
            }`}
          >
            {withinFence ? <CheckCircle2 size={19} /> : <XCircle size={19} />}
          </span>
          <div className="min-w-0 flex-1">
            <p
              className={`text-sm font-bold ${
                withinFence ? 'text-success-dark' : 'text-danger-dark'
              }`}
            >
              {withinFence ? 'You are at your workplace' : 'You are outside the permitted area'}
            </p>
            <p
              className={`mt-0.5 text-[0.82rem] ${
                withinFence ? 'text-success-dark/90' : 'text-danger-dark/90'
              }`}
            >
              <span className="text-base font-bold tnum">{formatDistance(distance)}</span>{' '}
              from {office.name}, which allows {formatDistance(radius)}.
            </p>
          </div>
        </div>

        {/* Approach bar — only meaningful while outside. */}
        {!withinFence && (
          <div className="mt-3">
            <div className="h-2 overflow-hidden rounded-full bg-white/70">
              <div
                className="h-full rounded-full bg-danger transition-all duration-700 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[0.68rem] font-medium text-danger-dark/80">
              <span className="inline-flex items-center gap-1">
                <Navigation
                  size={11}
                  style={{ transform: `rotate(${bearing}deg)` }}
                  className="transition-transform duration-700"
                />
                Office is {compassPoint(bearing)} of you
              </span>
              <span className="tnum">{formatDistance(radius)} to go</span>
            </div>
          </div>
        )}
      </div>

      {/* Live telemetry */}
      <div className="rounded-2xl border border-slateish-200 bg-white p-4">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            <Radio
              size={12}
              className={tracking ? 'text-success' : 'text-slateish-400'}
            />
            {tracking ? 'Tracking live' : 'Tracking stopped'}
          </span>
          {tracking && (
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-success" />
            </span>
          )}
        </div>

        <dl className="mt-3 space-y-2">
          <Telemetry
            label="Distance to office"
            value={formatDistance(distance)}
            tone={withinFence ? 'good' : 'bad'}
          />
          <Telemetry
            label="GPS accuracy"
            value={`±${Math.round(position.accuracyMeters)} m`}
            tone={accurate ? 'good' : 'warn'}
            hint={accurate ? null : `needs ±${accuracyLimit} m or better`}
          />
          <Telemetry
            label="Coordinates"
            value={`${position.latitude.toFixed(5)}, ${position.longitude.toFixed(5)}`}
            mono
          />
          <Telemetry
            label="Last update"
            value={secondsAgo < 2 ? 'just now' : `${secondsAgo}s ago`}
            tone={secondsAgo > 30 ? 'warn' : 'neutral'}
            hint={readingCount > 1 ? `${readingCount} readings` : null}
          />
        </dl>

        {!accurate && (
          <p className="mt-3 flex gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[0.75rem] text-warning-dark">
            <Target size={13} className="mt-0.5 shrink-0" />
            Your signal is still sharpening. Move near a window or step outside — the
            reading updates automatically.
          </p>
        )}
      </div>
    </div>
  );
}

function Telemetry({ label, value, tone = 'neutral', hint, mono = false }) {
  const tones = {
    good: 'text-success-dark',
    bad: 'text-danger-dark',
    warn: 'text-warning-dark',
    neutral: 'text-navy-900',
  };
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-[0.78rem] text-slateish-500">{label}</dt>
      <dd className="min-w-0 text-right">
        <span
          className={`text-[0.85rem] font-semibold tnum ${tones[tone]} ${
            mono ? 'font-mono text-[0.75rem]' : ''
          }`}
        >
          {value}
        </span>
        {hint && (
          <span className="ml-1.5 text-[0.7rem] text-slateish-400">({hint})</span>
        )}
      </dd>
    </div>
  );
}
