'use strict';

const DEFAULT_TZ = 'Asia/Kolkata';

/**
 * All attendance day boundaries are computed in the *office* timezone, not the
 * server's. A 00:30 clock-in in Mumbai must land on the Mumbai calendar day
 * even when the API runs on a UTC host.
 */

const partsCache = new Map();
function formatter(timezone) {
  if (!partsCache.has(timezone)) {
    partsCache.set(
      timezone,
      new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    );
  }
  return partsCache.get(timezone);
}

function zonedParts(date = new Date(), timezone = DEFAULT_TZ) {
  const parts = formatter(timezone)
    .formatToParts(date)
    .reduce((acc, p) => {
      if (p.type !== 'literal') acc[p.type] = p.value;
      return acc;
    }, {});
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    // Intl renders midnight as "24" in some ICU versions.
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** Calendar day key 'YYYY-MM-DD' for `date` as seen in `timezone`. */
function dateKey(date = new Date(), timezone = DEFAULT_TZ) {
  const p = zonedParts(date, timezone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Minutes since midnight of `date` in `timezone`. */
function minutesSinceMidnight(date = new Date(), timezone = DEFAULT_TZ) {
  const p = zonedParts(date, timezone);
  return p.hour * 60 + p.minute;
}

/** UTC Date pinned to midnight of a 'YYYY-MM-DD' key. Used for range queries. */
function dateKeyToUtcMidnight(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
}

/** Day of week (0=Sun) for a 'YYYY-MM-DD' key. */
function dayOfWeek(key) {
  return dateKeyToUtcMidnight(key).getUTCDay();
}

/** 'HH:mm' -> minutes since midnight. */
function parseHHmm(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Inclusive list of day keys between two keys. Capped to avoid runaway loops. */
function dateKeyRange(fromKey, toKey, maxDays = 400) {
  const out = [];
  let cur = dateKeyToUtcMidnight(fromKey);
  const end = dateKeyToUtcMidnight(toKey);
  while (cur <= end && out.length < maxDays) {
    out.push(dateKey(cur, 'UTC'));
    cur = new Date(cur.getTime() + 86400000);
  }
  return out;
}

/** First and last day key of the month containing `date`. */
function monthBounds(date = new Date(), timezone = DEFAULT_TZ) {
  const p = zonedParts(date, timezone);
  const mm = String(p.month).padStart(2, '0');
  const lastDay = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  return {
    start: `${p.year}-${mm}-01`,
    end: `${p.year}-${mm}-${String(lastDay).padStart(2, '0')}`,
    year: p.year,
    month: p.month,
  };
}

/** Human 'HH:mm' in the office timezone. */
function formatTime(date, timezone = DEFAULT_TZ) {
  if (!date) return null;
  const p = zonedParts(date, timezone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** '7h 42m' from a minute count. */
function formatDuration(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** True when `key` matches 'YYYY-MM-DD' and is a real calendar date. */
function isValidDateKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key || ''))) return false;
  const d = dateKeyToUtcMidnight(key);
  return !Number.isNaN(d.getTime()) && dateKey(d, 'UTC') === key;
}

module.exports = {
  DEFAULT_TZ,
  zonedParts,
  dateKey,
  minutesSinceMidnight,
  dateKeyToUtcMidnight,
  dayOfWeek,
  parseHHmm,
  dateKeyRange,
  monthBounds,
  formatTime,
  formatDuration,
  isValidDateKey,
};
