'use strict';

const EARTH_RADIUS_M = 6371008.8; // IUGG mean earth radius
const toRad = (deg) => (deg * Math.PI) / 180;

/**
 * Great-circle distance in metres between two WGS-84 points.
 * Uses the haversine formula — accurate to well under a metre at the
 * geofence scales we care about (tens to thousands of metres).
 */
function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** True when lat/lng are finite numbers inside valid WGS-84 ranges. */
function isValidCoordinate(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    // Exactly (0,0) is Null Island — almost always a failed GPS read, not a
    // real office. Reject it rather than trust it.
    !(lat === 0 && lng === 0)
  );
}

/**
 * Evaluate a GPS fix against an office geofence.
 *
 * @param {{latitude:number, longitude:number, accuracyMeters?:number|null}} fix
 * @param {{latitude:number, longitude:number, geofenceRadiusMeters:number}} office
 * @param {{maxAccuracyMeters?:number}} [opts]
 * @returns {{ok:boolean, reason:string|null, distanceMeters:number,
 *            withinGeofence:boolean, radiusMeters:number}}
 */
function evaluateGeofence(fix, office, opts = {}) {
  const { maxAccuracyMeters } = opts;
  const lat = Number(fix?.latitude);
  const lng = Number(fix?.longitude);

  if (!isValidCoordinate(lat, lng)) {
    return {
      ok: false,
      reason: 'INVALID_COORDINATES',
      distanceMeters: -1,
      withinGeofence: false,
      radiusMeters: office.geofenceRadiusMeters,
    };
  }

  const accuracy = fix.accuracyMeters == null ? null : Number(fix.accuracyMeters);
  if (
    maxAccuracyMeters &&
    accuracy != null &&
    Number.isFinite(accuracy) &&
    accuracy > maxAccuracyMeters
  ) {
    return {
      ok: false,
      reason: 'LOW_ACCURACY',
      distanceMeters: -1,
      withinGeofence: false,
      radiusMeters: office.geofenceRadiusMeters,
    };
  }

  const distance = haversineMeters(lat, lng, office.latitude, office.longitude);
  const radius = Number(office.geofenceRadiusMeters);
  // Give the employee the benefit of their own GPS error margin, but never
  // more than the radius itself — otherwise a deliberately bad fix would
  // widen the fence without limit.
  const tolerance = Math.min(accuracy || 0, radius);
  const within = distance <= radius + tolerance;

  return {
    ok: within,
    reason: within ? null : 'OUTSIDE_GEOFENCE',
    distanceMeters: Math.round(distance * 10) / 10,
    withinGeofence: within,
    radiusMeters: radius,
  };
}

module.exports = { haversineMeters, isValidCoordinate, evaluateGeofence, EARTH_RADIUS_M };
