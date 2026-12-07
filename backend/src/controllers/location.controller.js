'use strict';

const { z } = require('zod');
const config = require('../config/env');
const { OfficeLocation, Employee, QrCode } = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/audit.service');
const aggregates = require('../db/aggregates');

const latitude = z.coerce
  .number({ invalid_type_error: 'Enter the latitude from the map, for example 19.0760' })
  .min(-90, 'Latitude must be between -90 and 90')
  .max(90, 'Latitude must be between -90 and 90');

const longitude = z.coerce
  .number({ invalid_type_error: 'Enter the longitude from the map, for example 72.8777' })
  .min(-180, 'Longitude must be between -180 and 180')
  .max(180, 'Longitude must be between -180 and 180');

const geofenceRadiusMeters = z.coerce
  .number({ invalid_type_error: 'Enter the geofence radius in metres' })
  .int('The geofence radius must be a whole number of metres')
  .min(10, 'The geofence radius must be at least 10 metres')
  .max(20000, 'The geofence radius must be 20,000 metres or less');

const createSchema = z.object({
  name: z.string().trim().min(2, 'Enter a name for this office, for example Head Office').max(120),
  address: z.string().trim().max(400).default(''),
  latitude,
  longitude,
  geofenceRadiusMeters: geofenceRadiusMeters.default(
    config.attendance.defaultGeofenceRadius
  ),
  timezone: z.string().trim().min(1).max(64).default('Asia/Kolkata'),
});

const updateSchema = z.object({
  name: z.string().trim().min(2, 'Enter a name for this office').max(120).optional(),
  address: z.string().trim().max(400).optional(),
  latitude: latitude.optional(),
  longitude: longitude.optional(),
  geofenceRadiusMeters: geofenceRadiusMeters.optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
});

const geofenceSchema = z.object({ geofenceRadiusMeters });

const list = asyncHandler(async (req, res) => {
  const [locations, counts] = await Promise.all([
    OfficeLocation.find().sort({ name: 1 }).lean(),
    aggregates.employeeCounts('office'),
  ]);

  const byLocation = counts;

  res.json({
    success: true,
    data: locations.map((loc) => ({
      ...loc,
      employeeCount: byLocation.get(String(loc._id)) || 0,
    })),
  });
});

const getOne = asyncHandler(async (req, res) => {
  const location = await OfficeLocation.findById(req.params.id)
    .populate('createdBy', 'name email')
    .lean();
  if (!location) throw ApiError.notFound('That office location does not exist.');

  const employeeCount = await Employee.countDocuments({
    officeLocation: location._id,
    isActive: true,
  });

  res.json({ success: true, data: { ...location, employeeCount } });
});

const create = asyncHandler(async (req, res) => {
  const location = await OfficeLocation.create({ ...req.body, createdBy: req.user._id });

  await audit.record({
    req,
    action: 'location.create',
    entity: 'OfficeLocation',
    entityId: location._id,
    message: `Added office location ${location.name}`,
    meta: {
      latitude: location.latitude,
      longitude: location.longitude,
      geofenceRadiusMeters: location.geofenceRadiusMeters,
    },
  });

  res.status(201).json({ success: true, data: location });
});

/**
 * A permanent QR's session label embeds the office name, and it is what the
 * employee reads at the top of the attendance screen. Renaming the office
 * without this would leave the old name showing on every scan.
 */
async function syncPermanentQrLabel(office) {
  await QrCode.updateMany(
    { officeLocation: office._id, isPermanent: true, revokedAt: null },
    { $set: { sessionLabel: `${office.name} — Attendance` } }
  );
}

const update = asyncHandler(async (req, res) => {
  const location = await OfficeLocation.findById(req.params.id);
  if (!location) throw ApiError.notFound('That office location does not exist.');

  Object.assign(location, req.body);
  await location.save();
  await syncPermanentQrLabel(location);

  await audit.record({
    req,
    action: 'location.update',
    entity: 'OfficeLocation',
    entityId: location._id,
    message: `Updated office location ${location.name}`,
    meta: { changed: Object.keys(req.body) },
  });

  res.json({ success: true, data: location });
});

const setActive = asyncHandler(async (req, res) => {
  const location = await OfficeLocation.findById(req.params.id);
  if (!location) throw ApiError.notFound('That office location does not exist.');

  const isActive = Boolean(req.body.isActive);

  // An employee whose office is switched off can no longer mark attendance
  // anywhere, so refuse until someone has been moved to another office.
  if (!isActive) {
    const assigned = await Employee.countDocuments({
      officeLocation: location._id,
      isActive: true,
    });
    if (assigned > 0) {
      throw ApiError.conflict(
        `${assigned} active employee${assigned === 1 ? ' is' : 's are'} still assigned to ${
          location.name
        }. Move them to another office location first, then switch this one off.`,
        { code: 'LOCATION_HAS_EMPLOYEES' }
      );
    }
  }

  location.isActive = isActive;
  await location.save();

  await audit.record({
    req,
    action: 'location.set_active',
    entity: 'OfficeLocation',
    entityId: location._id,
    message: `${location.isActive ? 'Activated' : 'Deactivated'} ${location.name}`,
  });

  res.json({ success: true, data: location });
});

const remove = asyncHandler(async (req, res) => {
  const location = await OfficeLocation.findById(req.params.id);
  if (!location) throw ApiError.notFound('That office location does not exist.');

  const [employeeCount, qrCount] = await Promise.all([
    Employee.countDocuments({ officeLocation: location._id }),
    QrCode.countDocuments({ officeLocation: location._id }),
  ]);

  // Deleting the office would orphan the employee and QR records that point at
  // it, and past attendance would no longer say where it happened.
  if (employeeCount > 0 || qrCount > 0) {
    const parts = [];
    if (employeeCount > 0) {
      parts.push(`${employeeCount} employee${employeeCount === 1 ? '' : 's'}`);
    }
    if (qrCount > 0) parts.push(`${qrCount} QR code${qrCount === 1 ? '' : 's'}`);
    throw ApiError.conflict(
      `${location.name} is still used by ${parts.join(' and ')}. Switch this office off instead of deleting it, so your existing records stay intact.`,
      { code: 'LOCATION_IN_USE' }
    );
  }

  await OfficeLocation.deleteOne({ _id: location._id });

  await audit.record({
    req,
    action: 'location.delete',
    entity: 'OfficeLocation',
    entityId: location._id,
    message: `Deleted office location ${location.name} — nothing referenced it`,
  });

  res.json({ success: true, data: { message: `${location.name} has been removed.` } });
});

/** Single-purpose endpoint behind the admin "Geofence Configuration" screen. */
const updateGeofence = asyncHandler(async (req, res) => {
  const location = await OfficeLocation.findById(req.params.id);
  if (!location) throw ApiError.notFound('That office location does not exist.');

  const previous = location.geofenceRadiusMeters;
  location.geofenceRadiusMeters = req.body.geofenceRadiusMeters;
  await location.save();

  await audit.record({
    req,
    action: 'location.update_geofence',
    entity: 'OfficeLocation',
    entityId: location._id,
    message: `Changed the ${location.name} geofence from ${previous} m to ${location.geofenceRadiusMeters} m`,
    meta: { previous, current: location.geofenceRadiusMeters },
  });

  res.json({ success: true, data: location });
});

module.exports = {
  schemas: { createSchema, updateSchema, geofenceSchema },
  list,
  getOne,
  create,
  update,
  setActive,
  remove,
  updateGeofence,
};
