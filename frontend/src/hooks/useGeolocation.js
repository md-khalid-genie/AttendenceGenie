import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * GPS fix for the geofence check.
 *
 * Deliberately NOT automatic and never silently optional: if the employee
 * denies location, or the fix is too imprecise, we surface that and the
 * attendance submission is blocked. The server re-checks the coordinates
 * anyway, so a hand-crafted request gains nothing — but the UI must be honest
 * about why it cannot proceed rather than appearing to work.
 */

export const GEO_STATUS = {
  IDLE: 'idle',
  REQUESTING: 'requesting',
  READY: 'ready',
  DENIED: 'denied',
  UNAVAILABLE: 'unavailable',
  TIMEOUT: 'timeout',
  IMPRECISE: 'imprecise',
};

const MESSAGES = {
  [GEO_STATUS.DENIED]:
    'Your browser refused to share your location with this page.',
  [GEO_STATUS.UNAVAILABLE]:
    'Your device could not determine a position. Turn on location services (GPS) and try again.',
  [GEO_STATUS.TIMEOUT]:
    'Getting your location took too long. Move near a window or step outside, then try again.',
};

/**
 * Work out *why* location was refused, so the screen can give advice that
 * actually applies.
 *
 * The case that matters most here: a browser showing a certificate warning
 * blocks geolocation outright, and no amount of tapping "Allow" in site
 * settings changes that. Telling someone to check the padlock when there is
 * no padlock — only a red warning — sends them in circles. A bare IP over
 * HTTPS is the signature of a self-signed development certificate, which is
 * exactly when this happens.
 */
export async function diagnoseLocationDenial() {
  let permissionState = 'unknown';
  try {
    if (navigator.permissions?.query) {
      const s = await navigator.permissions.query({ name: 'geolocation' });
      permissionState = s.state;
    }
  } catch {
    // Not every browser exposes geolocation through the Permissions API.
  }

  const host = typeof location !== 'undefined' ? location.hostname : '';
  const isBareIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isHttps = typeof location !== 'undefined' && location.protocol === 'https:';
  const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(host);

  // HTTPS straight to an IP address is almost always a self-signed cert.
  const certificateLikely = isHttps && isBareIp;
  // Plain HTTP anywhere but localhost has no geolocation API at all.
  const insecureOrigin = !isHttps && !isLocalhost;

  return {
    permissionState,
    certificateLikely,
    insecureOrigin,
    host,
    caUrl: certificateLikely ? `${location.origin}/rootCA.crt` : null,
  };
}

export function useGeolocation({ requiredAccuracyMeters = 100 } = {}) {
  const [status, setStatus] = useState(GEO_STATUS.IDLE);
  const [position, setPosition] = useState(null);
  const [error, setError] = useState('');
  const [attempts, setAttempts] = useState(0);
  // Continuous tracking state, separate from the one-shot `request()` flow.
  const [tracking, setTracking] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [readingCount, setReadingCount] = useState(0);
  const watchRef = useRef(null);
  const trackRef = useRef(null);

  const clearWatch = useCallback(() => {
    if (watchRef.current != null) {
      navigator.geolocation.clearWatch(watchRef.current);
      watchRef.current = null;
    }
  }, []);

  const stopTracking = useCallback(() => {
    if (trackRef.current != null) {
      navigator.geolocation.clearWatch(trackRef.current);
      trackRef.current = null;
    }
    setTracking(false);
  }, []);

  /**
   * Keep the position updating for as long as the step is on screen, so the
   * employee can walk towards the office and watch the distance fall rather
   * than re-tapping a button and guessing.
   *
   * Unlike `request()` this never resolves or auto-stops — it reports every
   * reading the device produces, including ones less precise than the
   * requirement, because a coarse fix that is clearly 1 km away is still
   * useful information to show.
   */
  const startTracking = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setStatus(GEO_STATUS.UNAVAILABLE);
      setError('This browser does not support location access.');
      return false;
    }
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setStatus(GEO_STATUS.UNAVAILABLE);
      setError(
        'Your browser blocks location access on insecure pages. This page must be opened over HTTPS before attendance can be marked.'
      );
      return false;
    }
    if (trackRef.current != null) return true; // already tracking

    setTracking(true);
    setError('');

    trackRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const fix = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyMeters: pos.coords.accuracy,
          altitude: pos.coords.altitude,
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          timestamp: pos.timestamp,
        };
        setPosition(fix);
        setUpdatedAt(Date.now());
        setReadingCount((n) => n + 1);
        setStatus(
          fix.accuracyMeters <= requiredAccuracyMeters
            ? GEO_STATUS.READY
            : GEO_STATUS.IMPRECISE
        );
        setError(
          fix.accuracyMeters <= requiredAccuracyMeters
            ? ''
            : `GPS accuracy is ±${Math.round(
                fix.accuracyMeters
              )} m; ${requiredAccuracyMeters} m or better is needed to submit.`
        );
      },
      (err) => {
        const map = {
          1: GEO_STATUS.DENIED,
          2: GEO_STATUS.UNAVAILABLE,
          3: GEO_STATUS.TIMEOUT,
        };
        const s = map[err.code] || GEO_STATUS.UNAVAILABLE;
        setStatus(s);
        setError(MESSAGES[s] || err.message);
        stopTracking();
      },
      {
        enableHighAccuracy: true,
        timeout: 30000,
        /**
         * A fix from the last few seconds is accepted so the first reading
         * paints almost immediately instead of waiting out a cold GPS lock.
         * Nobody covers a meaningful fraction of a geofence in 8 seconds, and
         * `watchPosition` keeps refining afterwards — so this buys speed
         * without accepting a stale position.
         */
        maximumAge: 8000,
      }
    );

    return true;
  }, [requiredAccuracyMeters, stopTracking]);

  // Never leave a watch running after the step unmounts — it keeps the GPS
  // radio active and drains the battery.
  useEffect(() => () => {
    if (trackRef.current != null) navigator.geolocation.clearWatch(trackRef.current);
    if (watchRef.current != null) navigator.geolocation.clearWatch(watchRef.current);
  }, []);

  /**
   * Request a fix.
   *
   * The first reading a phone returns is often a coarse network-derived
   * position (accuracy in the hundreds of metres). We use watchPosition and
   * keep the best reading until it is precise enough or we run out of time,
   * which is the difference between "works outdoors only" and "works".
   */
  const request = useCallback(
    ({ timeoutMs = 20000 } = {}) =>
      new Promise((resolve) => {
        setAttempts((n) => n + 1);
        setError('');

        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          setStatus(GEO_STATUS.UNAVAILABLE);
          setError('This browser does not support location access.');
          return resolve(null);
        }
        if (typeof window !== 'undefined' && !window.isSecureContext) {
          setStatus(GEO_STATUS.UNAVAILABLE);
          setError(
            'Your browser blocks location access on insecure pages. This page must be opened over HTTPS before attendance can be marked.'
          );
          return resolve(null);
        }

        setStatus(GEO_STATUS.REQUESTING);
        clearWatch();

        let best = null;
        let settled = false;

        const finish = (outcome) => {
          if (settled) return;
          settled = true;
          clearWatch();
          clearTimeout(deadline);
          resolve(outcome);
        };

        const deadline = setTimeout(() => {
          if (best) {
            // We have *something*, just not precise enough.
            setPosition(best);
            setStatus(GEO_STATUS.IMPRECISE);
            setError(
              `Your GPS signal is only accurate to about ${Math.round(
                best.accuracyMeters
              )} m, but ${requiredAccuracyMeters} m or better is needed. Move near a window or step outside and try again.`
            );
            finish(null);
          } else {
            setStatus(GEO_STATUS.TIMEOUT);
            setError(MESSAGES[GEO_STATUS.TIMEOUT]);
            finish(null);
          }
        }, timeoutMs);

        watchRef.current = navigator.geolocation.watchPosition(
          (pos) => {
            const fix = {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracyMeters: pos.coords.accuracy,
              altitude: pos.coords.altitude,
              heading: pos.coords.heading,
              speed: pos.coords.speed,
              timestamp: pos.timestamp,
            };

            if (!best || fix.accuracyMeters < best.accuracyMeters) best = fix;
            setPosition(best);

            if (best.accuracyMeters <= requiredAccuracyMeters) {
              setStatus(GEO_STATUS.READY);
              setError('');
              finish(best);
            }
          },
          (err) => {
            const map = {
              1: GEO_STATUS.DENIED,
              2: GEO_STATUS.UNAVAILABLE,
              3: GEO_STATUS.TIMEOUT,
            };
            const s = map[err.code] || GEO_STATUS.UNAVAILABLE;
            setStatus(s);
            setError(MESSAGES[s] || err.message);
            finish(null);
          },
          {
            enableHighAccuracy: true,
            timeout: timeoutMs,
            // Never accept a cached fix — the whole point is where the
            // employee is standing right now.
            maximumAge: 0,
          }
        );
      }),
    [clearWatch, requiredAccuracyMeters]
  );

  const reset = useCallback(() => {
    clearWatch();
    stopTracking();
    setStatus(GEO_STATUS.IDLE);
    setPosition(null);
    setError('');
    setUpdatedAt(null);
    setReadingCount(0);
  }, [clearWatch, stopTracking]);

  return {
    status,
    position,
    error,
    attempts,
    tracking,
    updatedAt,
    readingCount,
    isReady: status === GEO_STATUS.READY,
    isRequesting: status === GEO_STATUS.REQUESTING,
    isDenied: status === GEO_STATUS.DENIED,
    isImprecise: status === GEO_STATUS.IMPRECISE,
    request,
    startTracking,
    stopTracking,
    reset,
    clearWatch,
  };
}

/** Haversine distance in metres — mirrors the server's geofence maths so the
 *  UI can show a live "x m from the office" readout before submitting. */
export function distanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371008.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
