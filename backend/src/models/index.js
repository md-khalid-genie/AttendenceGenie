'use strict';

/**
 * The sixteen models, backed by Supabase PostgreSQL.
 *
 * Every `require('../models')` in the codebase is unchanged from the
 * MongoDB version — that was the point of the migration: it replaced the
 * data layer, not the call sites that use it.
 *
 * The Mongoose schemas that used to live beside this file were removed once
 * the e2e suite passed against Supabase. supabase/migrations/001_schema.sql
 * is now the definition of the data model, and scripts/finish-migration.js
 * records what it removed under .migration-backup/.
 */
const { makeModel } = require('../db/supabase/model');

const MODELS = [
  'User',
  'Employee',
  'Attendance',
  'QrCode',
  'OtpVerification',
  'OfficeLocation',
  'BackgroundReference',
  'LeaveRequest',
  'Shift',
  'AttendanceCorrection',
  'AuditLog',
  'Holiday',
  // Onboarding runs before an employee record exists; see
  // supabase/migrations/007_onboarding.sql.
  'OnboardingCandidate',
  'OnboardingDocument',
  'BackgroundCheck',
  'OrientationTask',
];

for (const name of MODELS) module.exports[name] = makeModel(name);
